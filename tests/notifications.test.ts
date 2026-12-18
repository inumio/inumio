import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  setViewing,
  subscribe,
  waitForEvent,
} from './helpers.js';
import { SOUND_CATALOG, SOUND_NONE, isSoundChoice, isSoundId } from '../src/shared/sounds.js';
import { loadMigrations, openDatabase } from '../src/server/db.js';
import { repoRoot } from '../src/server/config.js';
import type { NotificationRecord, NotificationSettings, SocketEvent } from '../src/shared/types.js';

interface NotificationsBody {
  settings: NotificationSettings;
  sounds: Array<{ id: string; file: string; bytes: number }>;
  rooms: Array<{ roomId: string; level: string; effective: string }>;
  unreadCount: number;
  recent: NotificationRecord[];
}

async function notificationsOf(context: Awaited<ReturnType<typeof createTestApp>>, cookie: string): Promise<NotificationsBody> {
  const response = await request(context, '/api/notifications', { cookie });
  assert.equal(response.status, 200);
  return response.body as NotificationsBody;
}

async function postMessage(
  context: Awaited<ReturnType<typeof createTestApp>>,
  roomId: string,
  cookie: string,
  body: string,
): Promise<void> {
  const response = await request(context, `/api/rooms/${roomId}/messages`, {
    method: 'POST',
    cookie,
    body: { body },
  });
  assert.equal(response.status, 201, `posting "${body}" failed: ${JSON.stringify(response.body)}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('A6: the notification catalog is five sounds and every file is served as audio/mpeg', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  assert.equal(SOUND_CATALOG.length, 5, 'the operator limited the picker to five choices');
  assert.deepEqual(
    SOUND_CATALOG.map((sound) => sound.id),
    ['blip', 'toast', 'chime', 'kalimba', 'service-bell'],
  );
  for (const retired of ['beep', 'ding', 'droplet', 'highbell']) {
    assert.equal(isSoundId(retired), false, `${retired} should no longer be a catalogued id`);
  }
  const payload = await notificationsOf(context, session.cookie);
  assert.deepEqual(payload.sounds.map((sound) => sound.id), SOUND_CATALOG.map((sound) => sound.id));

  for (const sound of SOUND_CATALOG) {
    const response = await fetch(`${context.baseUrl}${sound.file}`);
    assert.equal(response.status, 200, `${sound.file} must be served`);
    assert.equal(response.headers.get('content-type'), 'audio/mpeg', `${sound.file} content type`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, sound.bytes, `${sound.file} length must match the catalog`);
  }

  // A sound the catalog does not name is not served from the sounds directory, and the
  // retired borrowed files are gone rather than still downloadable under their old names.
  const missing = await fetch(`${context.baseUrl}/sounds/nope.mp3`);
  assert.equal(missing.status, 404);
  for (const retired of ['beep', 'ding', 'droplet', 'highbell']) {
    const old = await fetch(`${context.baseUrl}/sounds/${retired}.mp3`);
    assert.equal(old.status, 404, `retired ${retired}.mp3 must not be served`);
  }
  assert.equal(alice.username, 'alice');
});

test('A6: settings default, validate, and stay per user', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  // Nothing saved yet: the documented defaults, not an empty row.
  const fresh = await notificationsOf(context, aliceSession.cookie);
  assert.deepEqual(fresh.settings, { desktopEnabled: true, alertLevel: 'all', sound: 'blip', volume: 80 });
  assert.equal(fresh.unreadCount, 0);
  assert.deepEqual(fresh.recent, []);

  const saved = await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { desktopEnabled: false, alertLevel: 'mentions', sound: 'chime', volume: 35 },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((saved.body as { settings: NotificationSettings }).settings, {
    desktopEnabled: false,
    alertLevel: 'mentions',
    sound: 'chime',
    volume: 35,
  });

  const reloaded = await notificationsOf(context, aliceSession.cookie);
  assert.deepEqual(reloaded.settings, {
    desktopEnabled: false,
    alertLevel: 'mentions',
    sound: 'chime',
    volume: 35,
  });

  // Bob is untouched: settings are per account.
  const bobsSettings = await notificationsOf(context, bobSession.cookie);
  assert.deepEqual(bobsSettings.settings, {
    desktopEnabled: true,
    alertLevel: 'all',
    sound: 'blip',
    volume: 80,
  });

  // A partial patch keeps the fields it does not name.
  const partial = await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { volume: 10 },
  });
  assert.equal(partial.status, 200);
  assert.deepEqual((partial.body as { settings: NotificationSettings }).settings, {
    desktopEnabled: false,
    alertLevel: 'mentions',
    sound: 'chime',
    volume: 10,
  });

  const bad: Array<[string, unknown, string]> = [
    ['alertLevel', 'loud', 'alertLevel must be one of all, mentions, none'],
    ['sound', 'triangle', 'sound must be one of the catalogued sounds'],
    ['volume', 101, 'volume must be a whole number between 0 and 100'],
    ['volume', -1, 'volume must be a whole number between 0 and 100'],
    ['volume', 12.5, 'volume must be a whole number between 0 and 100'],
    ['desktopEnabled', 'yes', 'desktopEnabled must be a boolean'],
  ];
  for (const [field, value, message] of bad) {
    const response = await request(context, '/api/notifications', {
      method: 'PATCH',
      cookie: aliceSession.cookie,
      body: { [field]: value },
    });
    assert.equal(response.status, 400, `${field}=${String(value)} must be refused`);
    assert.match(String((response.body as { error?: string }).error), new RegExp(message, 'i'));
  }

  // The rejected writes did not land.
  const unchanged = await notificationsOf(context, aliceSession.cookie);
  assert.deepEqual(unchanged.settings, {
    desktopEnabled: false,
    alertLevel: 'mentions',
    sound: 'chime',
    volume: 10,
  });
});

test('A6: the picker can be set to no sound', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'alice', { displayName: 'Alice' });
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  // `none` is a valid choice for the sound setting.
  const saved = await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { sound: SOUND_NONE },
  });
  assert.equal(saved.status, 200);
  assert.equal((saved.body as { settings: NotificationSettings }).settings.sound, 'none');

  // It survives a reload instead of falling back to the default as an unknown id would.
  const reloaded = await notificationsOf(context, session.cookie);
  assert.equal(reloaded.settings.sound, SOUND_NONE);

  // It is a choice, not a catalogued sound: no file is served for it.
  assert.equal(isSoundId(SOUND_NONE), false);
  assert.equal(isSoundChoice(SOUND_NONE), true);
  assert.ok(!SOUND_CATALOG.some((sound) => (sound.id as string) === SOUND_NONE));
  const missing = await fetch(`${context.baseUrl}/sounds/${SOUND_NONE}.mp3`);
  assert.equal(missing.status, 404);
});

test('A6: the firing predicate follows the notification rules across channels, mentions and mute', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const ops = makeRoom(context, 'ops', 'Ops', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  // Default level is `all`: everyone but the author is told, and a non-member is not told.
  await postMessage(context, ops.id, aliceSession.cookie, 'standup in five');
  let aliceState = await notificationsOf(context, aliceSession.cookie);
  let bobState = await notificationsOf(context, bobSession.cookie);
  assert.equal(bobState.recent.length, 1);
  assert.equal(bobState.recent[0]?.reason, 'all');
  assert.equal(bobState.recent[0]?.authorName, 'Alice');
  assert.equal(bobState.recent[0]?.excerpt, 'standup in five');
  assert.equal(aliceState.recent.length, 0, 'the author is never told about their own message');

  const carolSession = await login(context, 'carol');
  const carolState = await notificationsOf(context, carolSession.cookie);
  assert.equal(carolState.recent.length, 0, 'a non-member is never told');

  // `mentions` silences everything that does not name the person.
  await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { alertLevel: 'mentions' },
  });
  await postMessage(context, ops.id, bobSession.cookie, 'just noise');
  aliceState = await notificationsOf(context, aliceSession.cookie);
  assert.equal(aliceState.recent.length, 0, 'a plain message must not notify at `mentions`');

  await postMessage(context, ops.id, bobSession.cookie, '@alice your turn');
  aliceState = await notificationsOf(context, aliceSession.cookie);
  assert.equal(aliceState.recent.length, 1);
  assert.equal(aliceState.recent[0]?.reason, 'mention');

  // `none` silences the account, mentions included.
  await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { alertLevel: 'none' },
  });
  await postMessage(context, ops.id, bobSession.cookie, '@alice still nothing');
  aliceState = await notificationsOf(context, aliceSession.cookie);
  assert.equal(aliceState.recent.length, 1, '`none` must not add a second row');

  // A per-room `all` overrides an account level of `none`.
  await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { alertLevel: 'none' },
  });
  const roomOverride = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { level: 'all' },
  });
  assert.equal(roomOverride.status, 200);
  await postMessage(context, ops.id, bobSession.cookie, 'room says otherwise');
  aliceState = await notificationsOf(context, aliceSession.cookie);
  assert.equal(aliceState.recent.length, 2);
  assert.equal(aliceState.recent[0]?.reason, 'all');

  // A per-room mute beats the account level and beats a direct message.
  const mute = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { level: 'mute' },
  });
  assert.equal(mute.status, 200);
  await postMessage(context, ops.id, bobSession.cookie, 'silenced');
  aliceState = await notificationsOf(context, aliceSession.cookie);
  assert.equal(aliceState.recent.length, 2, 'a muted room must not notify');

  const listed = (await notificationsOf(context, aliceSession.cookie)).rooms.find(
    (room) => room.roomId === ops.id,
  );
  assert.equal(listed?.level, 'mute');
  assert.equal(listed?.effective, 'none');
});

test('A6: direct messages always notify, and an explicit mute is the only exception', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const created = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: bob.id },
  });
  assert.equal(created.status, 201);
  const dm = (created.body as { room: { id: string } }).room;

  // Direct messages short-circuit the account-level setting, so `none` still notifies
  // for a direct message.
  await request(context, '/api/notifications', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { alertLevel: 'none' },
  });
  await postMessage(context, dm.id, bobSession.cookie, 'hey, a question');
  const notified = await notificationsOf(context, aliceSession.cookie);
  assert.equal(notified.recent.length, 1);
  assert.equal(notified.recent[0]?.reason, 'dm');
  assert.equal(notified.recent[0]?.roomKind, 'dm');

  // Inumio's documented deviation: an explicit per-room mute wins over the DM rule.
  await request(context, `/api/rooms/${dm.id}/notifications`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { level: 'mute' },
  });
  await postMessage(context, dm.id, bobSession.cookie, 'still here?');
  const muted = await notificationsOf(context, aliceSession.cookie);
  assert.equal(muted.recent.length, 1, 'a muted direct message must not notify');

  // The author is still excluded from their own direct message.
  const bobsState = await notificationsOf(context, bobSession.cookie);
  assert.equal(bobsState.recent.length, 0);
});

test('A6: delivery is per recipient, so a sender never receives their own frame', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const ops = makeRoom(context, 'ops', 'Ops', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(() => {
    void aliceSocket.close();
    void bobSocket.close();
  });
  await subscribe(aliceSocket, ops.id);
  await subscribe(bobSocket, ops.id);

  const bobFrame = waitForEvent(bobSocket, (event) => event.type === 'notification');
  const aliceEvents: SocketEvent[] = [];
  const onAlice = (data: unknown): void => {
    aliceEvents.push(JSON.parse(String(data)) as SocketEvent);
  };
  aliceSocket.on('message', onAlice);

  await postMessage(context, ops.id, aliceSession.cookie, 'delivery check');
  const event = await bobFrame;
  assert.equal(event.type, 'notification');
  const payload = event.notification;
  assert.ok(payload);
  assert.equal(payload.authorName, 'Alice');
  assert.equal(payload.excerpt, 'delivery check');
  assert.equal(payload.reason, 'all');
  assert.equal(payload.messageId, (event.notification as { messageId: string }).messageId);

  await sleep(250);
  aliceSocket.off('message', onAlice);
  assert.ok(
    aliceEvents.some((entry) => entry.type === 'message'),
    'the sender does receive the message broadcast',
  );
  assert.equal(
    aliceEvents.filter((entry) => entry.type === 'notification').length,
    0,
    'the sender must not receive a notification for their own message',
  );
});

test('A6: a room focused in any tab silences delivery for the whole account', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const ops = makeRoom(context, 'ops', 'Ops', [alice, bob]);
  const other = makeRoom(context, 'other', 'Other', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const focusedSocket = await connectSocket(context, bobSession.cookie);
  const backgroundSocket = await connectSocket(context, bobSession.cookie);
  t.after(() => {
    void focusedSocket.close();
    void backgroundSocket.close();
  });
  await subscribe(focusedSocket, ops.id);
  await subscribe(backgroundSocket, ops.id);

  const focusedEvents: SocketEvent[] = [];
  const backgroundEvents: SocketEvent[] = [];
  focusedSocket.on('message', (data) => {
    focusedEvents.push(JSON.parse(String(data)) as SocketEvent);
  });
  backgroundSocket.on('message', (data) => {
    backgroundEvents.push(JSON.parse(String(data)) as SocketEvent);
  });

  // One tab is focused on Ops. Every other socket of Bob — a background tab, a second
  // window, another session — must not turn the same message into a desktop notification.
  await setViewing(focusedSocket, ops.id);
  const firstMessage = waitForEvent(
    backgroundSocket,
    (event) => event.type === 'message' && event.message?.body === 'focused room',
  );
  await postMessage(context, ops.id, aliceSession.cookie, 'focused room');
  await firstMessage;
  await sleep(200);

  assert.equal(
    focusedEvents.filter((event) => event.type === 'notification').length,
    0,
    'the focused socket must not receive a notification',
  );
  assert.equal(
    backgroundEvents.filter((event) => event.type === 'notification').length,
    0,
    'a background tab of the same account must not receive a notification',
  );
  const focusedState = await notificationsOf(context, bobSession.cookie);
  assert.equal(focusedState.recent.length, 0, 'an actively viewing recipient is not eligible');

  // Focusing a different room is not attention on Ops; the notification is delivered.
  await setViewing(focusedSocket, other.id);
  const delivered = waitForEvent(
    backgroundSocket,
    (event) => event.type === 'notification' && event.notification?.excerpt === 'different room',
  );
  await postMessage(context, ops.id, aliceSession.cookie, 'different room');
  await delivered;

  // Clearing the focused view (blur, hidden tab, room switch) restores delivery.
  await setViewing(focusedSocket, null);
  const deliveredAfterClear = waitForEvent(
    backgroundSocket,
    (event) => event.type === 'notification' && event.notification?.excerpt === 'no viewer',
  );
  await postMessage(context, ops.id, aliceSession.cookie, 'no viewer');
  await deliveredAfterClear;

  const deliveredState = await notificationsOf(context, bobSession.cookie);
  assert.equal(deliveredState.recent.length, 2, 'only the two unfocused messages notify');
});

test('A6: the delivery log is bounded to 200 rows per person and can be marked read', async (t) => {
  const context = await createTestApp({
    messageRateLimit: { limit: 1000, windowMs: 10_000 },
  });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const ops = makeRoom(context, 'ops', 'Ops', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const total = 205;
  for (let index = 0; index < total; index += 1) {
    await postMessage(context, ops.id, aliceSession.cookie, `message ${index}`);
  }

  const count = (userId: string): number => {
    const row = context.app.db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?')
      .get(userId) as { n: number };
    return row.n;
  };
  assert.equal(count(bob.id), 200, 'the log is pruned to the newest 200 rows');
  assert.equal(count(alice.id), 0, 'the author keeps no rows');

  const state = await notificationsOf(context, bobSession.cookie);
  assert.equal(state.unreadCount, 200);
  assert.equal(state.recent.length, 50, 'the recent list is capped at 50');
  assert.equal(state.recent[0]?.excerpt, `message ${total - 1}`, 'the newest row survives pruning');

  // Marking one read clears exactly that row.
  const firstId = state.recent[0]?.id;
  assert.ok(firstId);
  const one = await request(context, '/api/notifications/read', {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { ids: [firstId] },
  });
  assert.equal(one.status, 200);
  assert.equal((one.body as { unreadCount: number }).unreadCount, 199);

  // Opening the room clears the rest of that room, exactly like the unread badge.
  await request(context, `/api/rooms/${ops.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  const afterRoom = await notificationsOf(context, bobSession.cookie);
  assert.equal(afterRoom.unreadCount, 0);

  // Marking everything read is idempotent.
  const all = await request(context, '/api/notifications/read', {
    method: 'POST',
    cookie: bobSession.cookie,
    body: {},
  });
  assert.equal(all.status, 200);
  assert.equal((all.body as { unreadCount: number }).unreadCount, 0);
});

test('A6: notification routes refuse anonymous, foreign, and malformed requests', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const ops = makeRoom(context, 'ops', 'Ops', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const anonymous = await request(context, '/api/notifications');
  assert.equal(anonymous.status, 401);
  const anonymousRead = await request(context, '/api/notifications/read', {
    method: 'POST',
    body: {},
  });
  assert.equal(anonymousRead.status, 401);
  const anonymousRoom = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    body: { level: 'mute' },
  });
  assert.equal(anonymousRoom.status, 401);

  // Carol is not a member, so the room is simply not hers.
  const carolSession = await login(context, 'carol');
  const foreign = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    cookie: carolSession.cookie,
    body: { level: 'mute' },
  });
  assert.equal(foreign.status, 404);

  const badLevel = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { level: 'shout' },
  });
  assert.equal(badLevel.status, 400);

  const missingLevel = await request(context, `/api/rooms/${ops.id}/notifications`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: {},
  });
  assert.equal(missingLevel.status, 400);

  const badIds = await request(context, '/api/notifications/read', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { ids: 'nope' },
  });
  assert.equal(badIds.status, 400);

  const mixedIds = await request(context, '/api/notifications/read', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { ids: ['a', 3] },
  });
  assert.equal(mixedIds.status, 400);

  // Marking a row that belongs to someone else changes nothing for the caller.
  await postMessage(context, ops.id, aliceSession.cookie, 'who owns this');
  const bobsState = await notificationsOf(context, bobSession.cookie);
  const bobsId = bobsState.recent[0]?.id;
  assert.ok(bobsId);
  const stolen = await request(context, '/api/notifications/read', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { ids: [bobsId] },
  });
  assert.equal(stolen.status, 200);
  const bobsAfter = await notificationsOf(context, bobSession.cookie);
  assert.equal(bobsAfter.unreadCount, 1, "alice cannot mark bob's rows read");

  const wrongMethod = await request(context, '/api/notifications', {
    method: 'PUT',
    cookie: aliceSession.cookie,
    body: {},
  });
  assert.equal(wrongMethod.status, 405);
});

test('A6: migration 021 maps saved sound ids to the new catalog', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-sound-migration-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Build the database at schema 20, before the sound rename existed.
  const legacyMigrations = path.join(dir, 'migrations');
  fs.mkdirSync(legacyMigrations);
  for (const migration of loadMigrations(path.join(repoRoot, 'migrations')).filter((item) => item.version < 21)) {
    fs.copyFileSync(
      path.join(repoRoot, 'migrations', migration.file),
      path.join(legacyMigrations, migration.file),
    );
  }
  const dbPath = path.join(dir, 'inumio.sqlite');
  const legacy = openDatabase(dbPath, legacyMigrations);
  try {
    const addUser = legacy.db.prepare(
      'INSERT INTO users (id, username, username_lower, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const addSetting = legacy.db.prepare(
      `INSERT INTO user_notification_settings
         (user_id, desktop_enabled, alert_level, sound, volume, updated_at)
       VALUES (?, 1, 'all', ?, 80, '2026-12-15T00:00:00.000Z')`,
    );
    const mapping = {
      beep: 'blip',
      chime: 'chime',
      ding: 'toast',
      droplet: 'kalimba',
      highbell: 'service-bell',
      none: 'none',
      triangle: 'triangle',
    };
    for (const oldSound of Object.keys(mapping)) {
      const id = `user-${oldSound}`;
      addUser.run(id, id, id, id, 'hash', '2026-12-15T00:00:00.000Z');
      addSetting.run(id, oldSound);
    }
  } finally {
    legacy.db.close();
  }

  const wired = openDatabase(dbPath, path.join(repoRoot, 'migrations'));
  t.after(() => wired.db.close());
  assert.ok(wired.applied.some((migration) => migration.version === 21));
  const rows = wired.db
    .prepare('SELECT user_id, sound FROM user_notification_settings ORDER BY user_id')
    .all() as Array<{ user_id: string; sound: string }>;
  assert.deepEqual(
    Object.fromEntries(rows.map((row) => [row.user_id, row.sound])),
    {
      'user-beep': 'blip',
      'user-chime': 'chime',
      'user-ding': 'toast',
      'user-droplet': 'kalimba',
      'user-highbell': 'service-bell',
      'user-none': 'none',
      'user-triangle': 'triangle',
    },
  );
});
