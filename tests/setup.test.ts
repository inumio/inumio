import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  request,
  type TestContext,
} from './helpers.js';
import {
  armInstanceSetup,
  instanceSetupState,
  rotateSetupLink,
  setupRequired,
  SetupError,
} from '../src/server/setup.js';
import { openDatabase, type DB } from '../src/server/db.js';
import { repoRoot } from '../src/server/config.js';
import { findRoomByName, findUserForLogin, isRoomMember } from '../src/server/store.js';
import { getChatMediaSettings } from '../src/server/chat-media.js';
import { getAppTimezone } from '../src/server/app-timezone.js';
import { detailedReadReceiptsEnabled } from '../src/server/read-receipts.js';
import { seedDatabase } from '../src/server/seed.js';
import { hashPassword } from '../src/server/auth.js';
import { validateSetupCompletion } from '../src/shared/setup.js';

const ADMIN_PASSWORD = 'a-long-first-run-passphrase';

function setCookies(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof extended.getSetCookie === 'function') return extended.getSetCookie();
  const one = headers.get('set-cookie');
  return one ? [one] : [];
}

function cookieValue(setCookie: string): string {
  return setCookie.split(';')[0] ?? '';
}

function credentialFor(headers: Headers, name: string): string | undefined {
  return setCookies(headers)
    .find((value) => value.startsWith(`${name}=`))
    ?.split(';')[0];
}

async function arm(context: TestContext): Promise<{ token: string; expiresAt: string }> {
  return armInstanceSetup(context.app.db);
}

async function exchange(
  context: TestContext,
  token: string,
  headers: Record<string, string> = {},
) {
  return request(context, '/api/setup/session', {
    method: 'POST',
    headers: { 'X-Setup-Token': token, ...headers },
  });
}

async function setupCookie(context: TestContext, token: string): Promise<string> {
  const response = await exchange(context, token);
  assert.equal(response.status, 200);
  const set = credentialFor(response.headers, 'inumio_setup');
  assert.ok(set, 'the session exchange must set a setup cookie');
  return set;
}

function completion(overrides: {
  username?: string;
  title?: string;
  files?: boolean;
  receipts?: boolean;
  timezone?: string;
  privateChannel?: boolean;
} = {}): Record<string, unknown> {
  return {
    admin: {
      displayName: 'Ada Lovelace',
      username: overrides.username ?? 'ada',
      password: ADMIN_PASSWORD,
    },
    channel: {
      title: overrides.title ?? 'General',
      topic: 'The first conversation.',
      isPrivate: overrides.privateChannel ?? false,
    },
    options: {
      fileSharing: overrides.files ?? true,
      detailedReadReceipts: overrides.receipts ?? true,
      timezone: overrides.timezone ?? 'America/Los_Angeles',
    },
  };
}

test('an unarmed database is untouched and ordinary APIs keep their old behaviour', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  assert.equal(instanceSetupState(context.app.db), 'unmanaged');
  assert.equal(setupRequired(context.app.db), false);

  const loginPage = await fetch(`${context.baseUrl}/`);
  assert.equal(loginPage.status, 200);
  const loginHtml = await loginPage.text();
  assert.match(loginHtml, /<title>Inumio<\/title>/);
  assert.match(loginHtml, /class="login-brand-mark"[^>]*src="\/brand\/inumio-mark-512\.png"/);
  assert.match(loginHtml, /class="login-brand-name">Inumio</);

  const status = await request(context, '/api/setup/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { required: false });

  // Existing installs, the demo and every pre-existing test never receive a setup row.
  const refused = await request(context, '/api/setup/session', { method: 'POST' });
  assert.equal(refused.status, 410);
  assert.equal((await request(context, '/api/rooms')).status, 401);
});

test('arming is only possible on a truly empty database and is single-use', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token, expiresAt } = await arm(context);
  assert.ok(token.length >= 32);
  assert.ok(Date.parse(expiresAt) > Date.now());
  assert.equal(setupRequired(context.app.db), true);
  assert.equal(instanceSetupState(context.app.db), 'pending');

  assert.throws(() => armInstanceSetup(context.app.db), (error: unknown) => {
    return error instanceof SetupError && error.code === 'setup_not_fresh';
  });

  // Seeding is an explicit bypass if it were allowed while setup is pending.
  await assert.rejects(() => seedDatabase(context.app.db), /waiting for setup/);
});

test('a pending instance is locked to setup: pages redirect, APIs refuse, sockets reject', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);

  const root = await fetch(`${context.baseUrl}/`, { redirect: 'manual' });
  assert.equal(root.status, 303);
  assert.equal(root.headers.get('location'), '/setup');

  const setupPage = await fetch(`${context.baseUrl}/setup`, { redirect: 'manual' });
  assert.equal(setupPage.status, 200);
  const setupHtml = await setupPage.text();
  assert.match(setupHtml, /<title>Set up Inumio<\/title>/);
  assert.match(setupHtml, /class="setup-brand-mark"[^>]*src="\/brand\/inumio-mark-512\.png"/);
  assert.match(setupHtml, /class="setup-brand-name">Inumio</);
  assert.match(setupHtml, /Create your administrator/);
  // Without JavaScript, neither form may fall back to a GET that puts a password or
  // setup credential into a query string.
  assert.match(setupHtml, /<form[^>]*id="setup-link-form"[^>]*method="post"/);
  assert.match(setupHtml, /<form[^>]*id="setup-form"[^>]*method="post"/);
  assert.equal(setupPage.headers.get('cache-control'), 'no-store');
  assert.equal(setupPage.headers.get('referrer-policy'), 'no-referrer');
  const mark = await fetch(`${context.baseUrl}/brand/inumio-mark-512.png`);
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/png');
  assert.ok((await mark.arrayBuffer()).byteLength > 10_000, 'the product mark must be served before login');

  assert.deepEqual((await request(context, '/api/setup/status')).body, { required: true });
  for (const [route, method] of [
    ['/api/auth/login', 'POST'],
    ['/api/rooms', 'GET'],
    ['/api/me', 'GET'],
    ['/api/health', 'GET'],
  ] as const) {
    const response = await request(context, route, { method });
    if (route === '/api/health') {
      assert.equal(response.status, 200);
    } else {
      assert.equal(response.status, 409);
      assert.equal((response.body as { code?: string }).code, 'setup_required');
    }
  }

  const status = await request(context, '/api/setup/status');
  assert.deepEqual(status.body, { required: true });
  assert.equal((await request(context, '/api/setup/session', { method: 'POST' })).status, 401);
  assert.equal((await exchange(context, `${token}-wrong`)).status, 401);

  await assert.rejects(connectSocket(context, `inumio_session=${encodeURIComponent('x')}`));
});

test('the setup credential is exchanged for a scoped HttpOnly cookie, never returned', async (t) => {
  const context = await createTestApp({ cookieSecure: true });
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);

  const exchanged = await exchange(context, token);
  assert.equal(exchanged.status, 200);
  const body = exchanged.body as {
    valid?: boolean;
    expiresAt?: string;
    defaults?: { fileSharing?: boolean; detailedReadReceipts?: boolean; timezone?: string };
    token?: unknown;
  };
  assert.equal(body.valid, true);
  assert.equal(body.defaults?.fileSharing, true);
  assert.equal(body.defaults?.detailedReadReceipts, true);
  assert.equal(body.defaults?.timezone, 'UTC');
  assert.equal('token' in body, false);
  assert.equal(JSON.stringify(exchanged.body).includes(token), false);

  const setCookie = setCookies(exchanged.headers).find((value) =>
    value.startsWith('inumio_setup='),
  );
  assert.ok(setCookie);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Path=\/api\/setup/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /Max-Age=\d+/);

  // The cookie alone resumes the setup session (a browser refresh without the fragment).
  const resumed = await request(context, '/api/setup/session', {
    method: 'POST',
    cookie: cookieValue(setCookie),
  });
  assert.equal(resumed.status, 200);

  // The setup cookie is not a login session and cannot reach ordinary APIs.
  const me = await request(context, '/api/me', { cookie: cookieValue(setCookie) });
  assert.equal(me.status, 409);

  // A new link invalidates the old credential and its cookie.
  const rotated = rotateSetupLink(context.app.db);
  assert.equal((await exchange(context, token)).status, 401);
  assert.equal(
    (
      await request(context, '/api/setup/session', {
        method: 'POST',
        cookie: cookieValue(setCookie),
      })
    ).status,
    401,
  );
  assert.equal((await exchange(context, rotated.token)).status, 200);
});

test('missing credentials do not consume the setup attempt budget; guesses do', async (t) => {
  const context = await createTestApp({}, {
    setupLimit: { limit: 2, windowMs: 60_000 },
  });
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);

  for (let index = 0; index < 5; index += 1) {
    assert.equal((await request(context, '/api/setup/session', { method: 'POST' })).status, 401);
  }
  assert.equal((await exchange(context, token)).status, 200);

  assert.equal((await exchange(context, `${token}-wrong-1`)).status, 401);
  assert.equal((await exchange(context, `${token}-wrong-2`)).status, 401);
  const limited = await exchange(context, `${token}-wrong-3`);
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('retry-after') ?? '', /^\d+$/);
  assert.equal((limited.body as { code?: string }).code, 'rate_limited');
});

test('expired credentials fail, and cross-origin setup posts are refused', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const expired = armInstanceSetup(context.app.db, {
    now: '2000-01-01T00:00:00.000Z',
    ttlMs: 1000,
  });
  assert.equal((await exchange(context, expired.token)).status, 401);

  const context2 = await createTestApp();
  t.after(() => destroyTestApp(context2));
  const { token: fresh } = await arm(context2);
  const crossed = await exchange(context2, fresh, { Origin: 'https://evil.example' });
  assert.equal(crossed.status, 403);
});

test('invalid completion is refused without changes and leaves the credential usable', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);
  const cookie = await setupCookie(context, token);
  const before = context.app.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };

  const weak = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: {
      ...completion(),
      admin: { displayName: 'Ada', username: 'ada', password: 'short' },
    },
  });
  assert.equal(weak.status, 400);
  assert.equal((weak.body as { code?: string }).code, 'setup_invalid');
  const fields = (weak.body as { fields?: Record<string, string> }).fields ?? {};
  assert.ok(fields['admin.password']);
  assert.equal(setupRequired(context.app.db), true);
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n,
    before.n,
  );

  const unknown = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: {
      ...completion(),
      options: { fileSharing: true, detailedReadReceipts: true, extra: true },
    },
  });
  assert.equal(unknown.status, 400);

  const good = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: completion(),
  });
  assert.equal(good.status, 201);
});

test('completion creates one complete workspace, signs in, and closes setup for good', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);
  const cookie = await setupCookie(context, token);

  const response = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: completion({ title: 'Team Café', files: false, receipts: false, privateChannel: true }),
  });
  assert.equal(response.status, 201);
  const body = response.body as {
    admin: { id: string; username: string; role: string };
    room: { id: string; name: string; displayName: string; isPrivate: boolean; createdBy: string };
    signedIn: boolean;
  };
  assert.equal(body.admin.username, 'ada');
  assert.equal(body.admin.role, 'admin');
  assert.equal(body.room.name, 'team-cafe');
  assert.equal(body.room.displayName, 'Team Café');
  assert.equal(body.room.isPrivate, true);
  assert.equal(body.room.createdBy, body.admin.id);
  assert.equal(body.signedIn, true);
  assert.equal('password' in body.admin, false);

  assert.equal(instanceSetupState(context.app.db), 'complete');
  assert.equal(setupRequired(context.app.db), false);
  const row = context.app.db
    .prepare('SELECT state, token_hash, token_expires_at, completed_by FROM instance_setup WHERE id = 1')
    .get() as {
    state: string;
    token_hash: string | null;
    token_expires_at: string | null;
    completed_by: string;
  };
  assert.equal(row.state, 'complete');
  assert.equal(row.token_hash, null);
  assert.equal(row.token_expires_at, null);
  assert.equal(row.completed_by, body.admin.id);

  const admin = findUserForLogin(context.app.db, 'ada');
  assert.ok(admin);
  assert.equal(admin.role, 'admin');
  assert.equal(admin.must_change_password, 0);
  const room = findRoomByName(context.app.db, 'team-cafe');
  assert.ok(room);
  assert.equal(isRoomMember(context.app.db, body.admin.id, room.id), true);
  assert.equal(getChatMediaSettings(context.app.db).allowImages, false);
  assert.equal(getChatMediaSettings(context.app.db).allowVideo, false);
  assert.equal(getChatMediaSettings(context.app.db).allowText, false);
  assert.equal(detailedReadReceiptsEnabled(context.app.db), false);
  assert.equal(getAppTimezone(context.app.db), 'America/Los_Angeles');
  await assert.rejects(
    () => seedDatabase(context.app.db),
    /was configured through setup/,
  );

  const cookies = setCookies(response.headers);
  assert.ok(cookies.some((value) => value.startsWith('inumio_session=')));
  const cleared = cookies.find((value) => value.startsWith('inumio_setup='));
  assert.ok(cleared);
  assert.match(cleared, /Max-Age=0/);
  const sessionCookie = credentialFor(response.headers, 'inumio_session');
  assert.ok(sessionCookie);
  const me = await request(context, '/api/me', { cookie: sessionCookie });
  assert.equal(me.status, 200);

  const loginAgain = await login(context, 'ada', ADMIN_PASSWORD);
  assert.equal(loginAgain.user.role, 'admin');

  assert.equal((await request(context, '/api/setup/session', { method: 'POST', cookie })).status, 410);
  assert.equal(
    (
      await request(context, '/api/setup/complete', {
        method: 'POST',
        cookie,
        body: completion(),
      })
    ).status,
    410,
  );
  assert.deepEqual((await request(context, '/api/setup/status')).body, { required: false });
  const setupAfter = await fetch(`${context.baseUrl}/setup`, { redirect: 'manual' });
  assert.equal(setupAfter.status, 303);
  assert.equal(setupAfter.headers.get('location'), '/');
});

test('concurrent completion has one winner and never duplicates the workspace', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);
  const cookie = await setupCookie(context, token);
  const results = await Promise.all([
    fetch(`${context.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(completion()),
    }),
    fetch(`${context.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(completion()),
    }),
  ]);
  const statuses = results.map((result) => result.status).sort();
  assert.equal(statuses[0], 201);
  assert.ok(statuses[1] === 409 || statuses[1] === 410);
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n,
    1,
  );
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM rooms').get() as { n: number }).n,
    1,
  );
  assert.equal(instanceSetupState(context.app.db), 'complete');
});

test('a username conflict rolls the whole completion back', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = await arm(context);
  const cookie = await setupCookie(context, token);
  // This state should not arise through the installer, but the transaction is the last
  // line of defence against a pending database that acquired data another way.
  context.app.db
    .prepare(
      `INSERT INTO users (id, username, username_lower, display_name, password_hash, role,
                          must_change_password, password_changed_at, created_at)
       VALUES ('manual', 'ada', 'ada', 'Ada', ?, 'member', 0, ?, ?)`,
    )
    .run(
      await hashPassword('a-different-passphrase'),
      '2026-12-14T00:00:00.000Z',
      '2026-12-14T00:00:00.000Z',
    );
  const refused = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: completion(),
  });
  assert.equal(refused.status, 400);
  assert.equal((refused.body as { code?: string }).code, 'setup_invalid');
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM rooms').get() as { n: number }).n,
    0,
  );
  assert.equal(setupRequired(context.app.db), true);

  // The same request with a free username still works: the token was not consumed.
  const retried = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    body: completion({ username: 'grace' }),
  });
  assert.equal(retried.status, 201);
});

test('the setup payload validator refuses unknown fields and weak identities', () => {
  const valid = validateSetupCompletion(completion());
  assert.equal(valid.ok, true);
  const wrong = validateSetupCompletion({
    ...completion(),
    admin: { displayName: 'Ada', username: 'inumio', password: 'a-long-enough-passphrase' },
  });
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.ok(wrong.errors['admin.username']);
  const unknown = validateSetupCompletion({
    ...completion(),
    options: { fileSharing: true, detailedReadReceipts: true, surprise: false },
  });
  assert.equal(unknown.ok, false);
  const noTimezone = validateSetupCompletion({
    ...completion(),
    options: { fileSharing: true, detailedReadReceipts: true },
  });
  assert.equal(noTimezone.ok, false);
  if (!noTimezone.ok) assert.ok(noTimezone.errors['options.timezone']);
  const badTimezone = validateSetupCompletion({
    ...completion(),
    options: { fileSharing: true, detailedReadReceipts: true, timezone: 'Not/AZone' },
  });
  assert.equal(badTimezone.ok, false);
  if (!badTimezone.ok) assert.ok(badTimezone.errors['options.timezone']);
});

test('a fresh database can be armed without touching an existing schema', async (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'inumio-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opened = openDatabase(path.join(dir, 'inumio.sqlite'), path.join(repoRoot, 'migrations'));
  t.after(() => opened.db.close());
  const { token } = armInstanceSetup(opened.db);
  assert.equal(token.length > 20, true);
  assert.equal(instanceSetupState(opened.db), 'pending');
  const db: DB = opened.db;
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM instance_setup').get() as { n: number }).n, 1);
});
