import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestApp, destroyTestApp, login, makeUser, request } from './helpers.js';
import { getAppTimezone, saveAppTimezone } from '../src/server/app-timezone.js';
import { armInstanceSetup } from '../src/server/setup.js';
import { completeSetup } from '../src/server/setup.js';
import { hashPassword } from '../src/server/auth.js';
import { aiSetupSnapshot } from '../src/ai/wizard.js';
import { effectiveAiSettings, getAiSettingOverrides, saveAiSettings } from '../src/ai/store.js';
import { validateSetupCompletion } from '../src/shared/setup.js';
import { IANA_TIMEZONES, isValidTimezone, timezoneProblem } from '../src/shared/timezone.js';

function setupPayload(timezone: string): Record<string, unknown> {
  return {
    admin: { displayName: 'Ada Lovelace', username: 'ada', password: 'a-long-first-run-passphrase' },
    channel: { title: 'General', topic: 'The first conversation.', isPrivate: false },
    options: { fileSharing: true, detailedReadReceipts: true, timezone },
  };
}

test('the workspace timezone is a validated IANA setting and legacy AI timezone is the fallback', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const admin = await makeUser(context, 'admin', { role: 'admin' });

  assert.equal(isValidTimezone('America/Los_Angeles'), true);
  assert.equal(isValidTimezone('Not/AZone'), false);
  assert.ok(IANA_TIMEZONES.includes('UTC'));
  assert.ok(IANA_TIMEZONES.includes('America/Los_Angeles'));
  assert.equal(timezoneProblem(''), 'Choose a timezone.');
  assert.equal(timezoneProblem('Not/AZone'), 'Choose a valid IANA timezone name.');

  assert.equal(getAppTimezone(context.app.db), 'UTC');
  const refused = saveAppTimezone(context.app.db, 'Not/AZone', admin.id);
  assert.ok(refused.errors.length > 0);
  assert.equal(getAppTimezone(context.app.db), 'UTC');

  const saved = saveAppTimezone(context.app.db, 'America/Chicago', admin.id);
  assert.equal(saved.timezone, 'America/Chicago');
  assert.equal(getAppTimezone(context.app.db), 'America/Chicago');
  assert.equal(getAiSettingOverrides(context.app.db).AI_Timezone, 'America/Chicago');
  assert.equal(effectiveAiSettings(context.app.db).AI_Timezone, 'America/Chicago');

  // An AI_Timezone write is accepted for compatibility, but the workspace row is the source.
  const aiWrite = saveAiSettings(context.app.db, { AI_Timezone: 'US/Pacific' }, admin.id);
  assert.deepEqual(aiWrite.errors, []);
  assert.equal(getAppTimezone(context.app.db), 'US/Pacific');
  assert.equal(getAiSettingOverrides(context.app.db).AI_Timezone, 'US/Pacific');
  const stored = JSON.parse(
    (context.app.db.prepare("SELECT value FROM app_settings WHERE key = 'ai'").get() as { value: string }).value,
  ) as Record<string, unknown>;
  assert.equal('AI_Timezone' in stored, false);

  // A database that predates the workspace field keeps using its saved AI timezone.
  const legacy = await createTestApp();
  t.after(() => destroyTestApp(legacy));
  const legacyAdmin = await makeUser(legacy, 'admin', { role: 'admin' });
  legacy.app.db
    .prepare(
      "INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('ai', ?, ?, ?)",
    )
    .run(
      JSON.stringify({ AI_Timezone: 'Europe/Berlin' }),
      new Date().toISOString(),
      legacyAdmin.id,
    );
  assert.equal(getAppTimezone(legacy.app.db), 'Europe/Berlin');
  assert.equal(getAiSettingOverrides(legacy.app.db).AI_Timezone, 'Europe/Berlin');
});

test('the admin timezone API is admin-only and feeds the derived AI timezone', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const member = await makeUser(context, 'member');
  const adminSession = await login(context, admin.username);
  const memberSession = await login(context, member.username);

  assert.equal((await request(context, '/api/admin/timezone', { cookie: memberSession.cookie })).status, 403);

  const read = await request(context, '/api/admin/timezone', { cookie: adminSession.cookie });
  assert.equal(read.status, 200);
  const initial = read.body as { timezone: string; zones: string[] };
  assert.equal(initial.timezone, 'UTC');
  assert.ok(initial.zones.length > 400);
  assert.ok(initial.zones.includes('America/Los_Angeles'));

  const invalid = await request(context, '/api/admin/timezone', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { timezone: 'Not/AZone' },
  });
  assert.equal(invalid.status, 400);
  const extra = await request(context, '/api/admin/timezone', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { timezone: 'America/Los_Angeles', extra: true },
  });
  assert.equal(extra.status, 400);

  const saved = await request(context, '/api/admin/timezone', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { timezone: 'America/Los_Angeles' },
  });
  assert.equal(saved.status, 200);
  assert.equal((saved.body as { timezone: string }).timezone, 'America/Los_Angeles');

  const settings = await request(context, '/api/admin/ai/settings', { cookie: adminSession.cookie });
  assert.equal(settings.status, 200);
  assert.equal(
    (settings.body as { values: Record<string, unknown> }).values.AI_Timezone,
    'America/Los_Angeles',
  );

  const aiSaved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { values: { AI_Timezone: 'Europe/Paris' } },
  });
  assert.equal(aiSaved.status, 200);
  assert.equal(getAppTimezone(context.app.db), 'Europe/Paris');
  const after = await request(context, '/api/admin/timezone', { cookie: adminSession.cookie });
  assert.equal((after.body as { timezone: string }).timezone, 'Europe/Paris');
});

test('first-run setup stores the workspace timezone and the AI wizard starts from it', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = armInstanceSetup(context.app.db);
  const validation = validateSetupCompletion(setupPayload('America/Chicago'));
  assert.equal(validation.ok, true);
  if (!validation.ok) return;
  completeSetup(context.app.db, token, {
    value: validation.value,
    passwordHash: await hashPassword('a-long-first-run-passphrase'),
  });

  assert.equal(getAppTimezone(context.app.db), 'America/Chicago');
  const snapshot = aiSetupSnapshot(context.app.db, context.app.config.ai);
  assert.equal(snapshot.timezone, 'America/Chicago');
  assert.equal(snapshot.engine.visionEnabled, true);

  const missing = validateSetupCompletion({
    ...setupPayload('America/Chicago'),
    options: { fileSharing: true, detailedReadReceipts: true },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.ok(missing.errors['options.timezone']);
  const bad = validateSetupCompletion(setupPayload('Not/AZone'));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.ok(bad.errors['options.timezone']);
});
