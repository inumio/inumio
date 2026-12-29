import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  waitForEvent,
} from './helpers.js';
import { getEmojiDisplaySize, saveEmojiDisplaySize } from '../src/server/emoji-display.js';
import { EMOJI_SIZE_PRESETS } from '../src/shared/emoji.js';
import type { EmojiDisplaySize } from '../src/shared/emoji.js';

interface DisplayPayload {
  display: EmojiDisplaySize;
  presets: typeof EMOJI_SIZE_PRESETS;
  limits: { min: number; max: number };
}

function display(
  width: number,
  height: number,
  preset: EmojiDisplaySize['preset'],
  customWidth = 22,
  customHeight = 22,
  pickerCustomWidth = 28,
  pickerCustomHeight = 28,
): EmojiDisplaySize {
  return {
    width,
    height,
    preset,
    customWidth,
    customHeight,
    pickerCustomWidth,
    pickerCustomHeight,
  };
}

test('emoji display size defaults to the default 22 px medium preset', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'admin', { role: 'admin' });
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const anonymous = await request(context, '/api/chat/emoji');
  assert.equal(anonymous.status, 401);

  const response = await request(context, '/api/chat/emoji', { cookie: session.cookie });
  assert.equal(response.status, 200);
  const payload = response.body as DisplayPayload;
  assert.deepEqual(payload.display, display(22, 22, 'medium'));
  assert.deepEqual(
    payload.presets.map((preset) => [preset.key, preset.width, preset.height]),
    [
      ['small', 16, 16],
      ['medium', 22, 22],
      ['large', 44, 44],
    ],
  );
  assert.deepEqual(payload.limits, { min: 8, max: 128 });
  assert.deepEqual(getEmojiDisplaySize(context.app.db), display(22, 22, 'medium'));
});

test('standard presets and the custom row are independent, and every socket hears it', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  await makeUser(context, 'bob');
  const adminSession = await login(context, 'admin');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const memberPatch = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { width: 16, height: 16 },
  });
  assert.equal(memberPatch.status, 403);

  const smallEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'emoji_display_changed' && event.emojiDisplay?.preset === 'small',
  );
  const small = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { width: 16, height: 16 },
  });
  assert.equal(small.status, 200);
  assert.deepEqual((small.body as DisplayPayload).display, display(16, 16, 'small'));
  const event = await smallEvent;
  assert.deepEqual(event.emojiDisplay, display(16, 16, 'small'));

  // A standard preset leaves the custom row where it was.
  const large = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { width: 44, height: 44 },
  });
  assert.equal(large.status, 200);
  assert.deepEqual((large.body as DisplayPayload).display, display(44, 44, 'large'));

  // The custom row changes only the uploaded-image box.
  const customEvent = waitForEvent(
    bobSocket,
    (socketEvent) =>
      socketEvent.type === 'emoji_display_changed' &&
      socketEvent.emojiDisplay?.customWidth === 52 &&
      socketEvent.emojiDisplay?.customHeight === 40,
  );
  const custom = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { customWidth: 52, customHeight: 40 },
  });
  assert.equal(custom.status, 200);
  assert.deepEqual((custom.body as DisplayPayload).display, display(44, 44, 'large', 52, 40));
  assert.deepEqual((await customEvent).emojiDisplay, display(44, 44, 'large', 52, 40));

  // A custom standard size also leaves the custom row alone.
  const standardCustom = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { width: 30, height: 24 },
  });
  assert.equal(standardCustom.status, 200);
  assert.deepEqual((standardCustom.body as DisplayPayload).display, display(30, 24, 'custom', 52, 40));
  assert.deepEqual(getEmojiDisplaySize(context.app.db), display(30, 24, 'custom', 52, 40));

  const readBack = await request(context, '/api/chat/emoji', { cookie: bobSession.cookie });
  assert.equal(readBack.status, 200);
  assert.deepEqual((readBack.body as DisplayPayload).display, display(30, 24, 'custom', 52, 40));
  const adminRead = await request(context, '/api/admin/chat/emoji', {
    cookie: adminSession.cookie,
  });
  assert.equal(adminRead.status, 200);
  assert.equal((adminRead.body as DisplayPayload).display.customWidth, 52);
  assert.equal(admin.id.length > 0, true);

  // The picker's custom emoji are a third independent box.
  const pickerEvent = waitForEvent(
    bobSocket,
    (socketEvent) =>
      socketEvent.type === 'emoji_display_changed' &&
      socketEvent.emojiDisplay?.pickerCustomWidth === 40 &&
      socketEvent.emojiDisplay?.pickerCustomHeight === 32,
  );
  const picker = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { pickerCustomWidth: 40, pickerCustomHeight: 32 },
  });
  assert.equal(picker.status, 200);
  assert.deepEqual(
    (picker.body as DisplayPayload).display,
    display(30, 24, 'custom', 52, 40, 40, 32),
  );
  assert.deepEqual(
    (await pickerEvent).emojiDisplay,
    display(30, 24, 'custom', 52, 40, 40, 32),
  );

  // Changing a message box leaves the picker custom size alone.
  const messageOnly = await request(context, '/api/admin/chat/emoji', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { customWidth: 26, customHeight: 26 },
  });
  assert.equal(messageOnly.status, 200);
  assert.deepEqual(
    (messageOnly.body as DisplayPayload).display,
    display(30, 24, 'custom', 26, 26, 40, 32),
  );

  // An old row has one box for both message sets; the missing custom fields fall back to
  // it. A still older row predates this lever, so the picker keeps its fixed 28 px preview.
  context.app.db
    .prepare('UPDATE app_settings SET value = ? WHERE key = ?')
    .run(JSON.stringify({ width: 36, height: 28 }), 'emoji_display');
  assert.deepEqual(
    getEmojiDisplaySize(context.app.db),
    display(36, 28, 'custom', 36, 28),
  );
});

test('the picker emoji size applies to every emoji in the picker', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
  const rule = (selector: string): string => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} exists`);
    return css.slice(start, css.indexOf('}', start) + 1);
  };

  // Standard sprites and uploaded images share the picker box instead of standard
  // emoji staying at the old fixed 28 px preview.
  for (const selector of ['.emoji-picker-item .emoji', '.emoji-picker-item img.emoji-custom']) {
    const block = rule(selector);
    assert.match(block, /width:\s*var\(--picker-emoji-width, 28px\)/);
    assert.match(block, /height:\s*var\(--picker-emoji-height, 28px\)/);
  }
  assert.match(rule('.emoji-picker-grid'), /var\(--picker-emoji-width, 28px\)/);
  assert.match(rule('.emoji-picker-grid'), /var\(--picker-emoji-height, 28px\)/);
  // A larger preview needs the gutter too: at 28 px the 32 px minimum cell leaves 4 px
  // around the emoji, and a 44 px custom emoji must keep that same breathing room instead
  // of filling its cell and crowding or overlapping its neighbours.
  assert.match(
    rule('.emoji-picker-grid'),
    /calc\(var\(--picker-emoji-width, 28px\) \+ 4px\)/,
  );
  assert.match(
    rule('.emoji-picker-grid'),
    /calc\(var\(--picker-emoji-height, 28px\) \+ 4px\)/,
  );
  // Rows must grow with the emoji too. Relying on the button's aspect-ratio leaves a
  // 44 px emoji in a 44 px row on iOS Safari, so the picker sets the row and item height
  // explicitly instead of crowding vertically when the picker is narrow.
  assert.match(rule('.emoji-picker-grid'), /grid-auto-rows:\s*max\(/);
  assert.match(rule('.emoji-picker-grid'), /grid-auto-rows:[^;]*--picker-emoji-height/);
  const item = rule('.emoji-picker-item');
  assert.doesNotMatch(item, /aspect-ratio/);
  assert.match(item, /height:\s*max\(32px/);
  assert.match(item, /height:[^;]*calc\(var\(--picker-emoji-height, 28px\) \+ 4px\)/);
});

test('invalid emoji display dimensions are refused', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  for (const body of [
    { width: 0, height: 22 },
    { width: 22, height: 129 },
    { width: 12.5, height: 22 },
    { width: 'abc', height: 22 },
    { width: 22, height: -1 },
    { customWidth: 0, customHeight: 22 },
    { customWidth: 22, customHeight: 129 },
    { customWidth: 3.5, customHeight: 22 },
    { pickerCustomWidth: 0, pickerCustomHeight: 28 },
    { pickerCustomWidth: 28, pickerCustomHeight: 129 },
    { pickerCustomWidth: 4.5, pickerCustomHeight: 28 },
  ]) {
    const response = await request(context, '/api/admin/chat/emoji', {
      method: 'PATCH',
      cookie: session.cookie,
      body,
    });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(getEmojiDisplaySize(context.app.db), display(22, 22, 'medium'));

  // The store clamps nothing: it refuses a bad row into the defaults rather than saving it.
  const saved = saveEmojiDisplaySize(
    context.app.db,
    {
      width: 40,
      height: 40,
      customWidth: 48,
      customHeight: 32,
      pickerCustomWidth: 36,
      pickerCustomHeight: 30,
    },
    admin.id,
  );
  assert.equal(saved.errors.length, 0);
  assert.deepEqual(saved.display, display(40, 40, 'custom', 48, 32, 36, 30));
});
