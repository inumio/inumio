import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  TEST_PASSWORD,
  type TestContext,
} from './helpers.js';
import { findOrCreateDm } from '../src/server/store.js';
import { repoRoot } from '../src/server/config.js';
import { REGISTRATION_RESUME_KEY } from '../src/shared/registration.js';
import {
  parseRegistrationResume,
  serializeRegistrationResume,
} from '../src/shared/registration-resume.js';
import type { AdminRoomSummary, AdminUser, DirectorySnapshot } from '../src/shared/types.js';

async function directoryOf(context: TestContext, cookie: string): Promise<DirectorySnapshot> {
  const response = await request(context, '/api/directory', { cookie });
  assert.equal(response.status, 200);
  return response.body as DirectorySnapshot;
}

test('F-01 CSP allows blob image previews without loosening script sources', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const response = await fetch(`${context.baseUrl}/`);
  const csp = response.headers.get('content-security-policy') ?? '';
  assert.match(csp, /img-src 'self' data: blob: https:/);
  assert.match(csp, /script-src 'self'(?:;|$)/);
  assert.doesNotMatch(csp, /script-src[^;]*(?:unsafe-inline|unsafe-eval)/);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('F-02 admin room creation defaults to public and accepts an explicit private choice', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const admin = await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const member = await makeUser(context, 'member', { displayName: 'Member' });
  const adminSession = await login(context, admin.username);
  const memberSession = await login(context, member.username);

  const created = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { name: 'open-room', displayName: 'Open room' },
  });
  assert.equal(created.status, 201);
  const openRoom = (created.body as { room: { id: string; isPrivate: boolean } }).room;
  assert.equal(openRoom.isPrivate, false, 'omitted privacy matches the form default');

  const memberDirectory = await directoryOf(context, memberSession.cookie);
  assert.ok(
    memberDirectory.channels.some((room) => room.id === openRoom.id),
    'a non-member sees the new public channel in Directory',
  );
  const joined = await request(context, `/api/rooms/${openRoom.id}/join`, {
    method: 'POST',
    cookie: memberSession.cookie,
  });
  assert.equal(joined.status, 200);

  const invalid = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { name: 'bad-room', displayName: 'Bad room', isPrivate: 'yes' },
  });
  assert.equal(invalid.status, 400);

  const secret = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { name: 'secret-room', displayName: 'Secret room', isPrivate: true },
  });
  assert.equal(secret.status, 201);
  const secretRoom = (secret.body as { room: { id: string; isPrivate: boolean } }).room;
  assert.equal(secretRoom.isPrivate, true);
  const afterSecret = await directoryOf(context, memberSession.cookie);
  assert.equal(
    afterSecret.channels.some((room) => room.id === secretRoom.id),
    false,
    'a non-member does not see the explicit private channel',
  );
  const info = await request(context, `/api/rooms/${secretRoom.id}/info`, {
    cookie: memberSession.cookie,
  });
  assert.equal(info.status, 404);

  const toggled = await request(context, `/api/rooms/${secretRoom.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { isPrivate: false },
  });
  assert.equal(toggled.status, 200);
  assert.equal((toggled.body as { room: { isPrivate: boolean } }).room.isPrivate, false);
});

test('F-03 a registration resume keeps the codes for one tab without the password', () => {
  const now = 1_700_000_000_000;
  const resumed = serializeRegistrationResume({
    username: 'new.person',
    displayName: 'New Person',
    email: 'new@example.com',
    recoveryCodes: ['code-one', 'code-two'],
    savedAt: now,
  });
  assert.equal(resumed.includes('password'), false);
  assert.deepEqual(parseRegistrationResume(resumed, now + 1_000), {
    username: 'new.person',
    displayName: 'New Person',
    email: 'new@example.com',
    recoveryCodes: ['code-one', 'code-two'],
    savedAt: now,
  });
  const hour = 60 * 60 * 1000;
  assert.equal(parseRegistrationResume(resumed, now + hour + 1), undefined, 'expiry is one hour');
  assert.equal(parseRegistrationResume('{not json', now), undefined);
  assert.equal(
    parseRegistrationResume(JSON.stringify({ savedAt: now, recoveryCodes: [] }), now),
    undefined,
  );
  assert.equal(parseRegistrationResume(resumed, now - 1), undefined, 'future stamps are rejected');
  assert.equal(REGISTRATION_RESUME_KEY, 'inumio.registration.resume');
});

test('F-04/channel Room info offers a Members entry that is available on mobile', () => {
  const markup = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
  const roomInfoStart = markup.indexOf('id="room-info-modal"');
  const roomInfoEnd = markup.indexOf('id="members-modal"');
  assert.ok(roomInfoStart > 0 && roomInfoEnd > roomInfoStart);
  const modal = markup.slice(roomInfoStart, roomInfoEnd);
  assert.match(modal, /id="room-info-members"/);
  assert.match(modal, />\s*<span>Members<\/span>/);
  // The mobile header still hides the icon button; the modal entry is the replacement.
  const css = fs.readFileSync(path.join(repoRoot, 'public/styles.css'), 'utf8');
  assert.match(css, /\.header-actions \.icon-button:nth-child\(n \+ 5\):not\(\.leave-room-button\)/);
});

test('F-13 admin reset and explicit unlock clear a username login lockout', async (t) => {
  let clock = 1_000_000;
  const context = await createTestApp(
    {},
    { loginLimit: { limit: 2, windowMs: 60_000 }, attemptNow: () => clock },
  );
  t.after(() => destroyTestApp(context));
  const admin = await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const target = await makeUser(context, 'locked', { displayName: 'Locked User' });
  const adminSession = await login(context, admin.username);
  const targetSession = await login(context, target.username);

  async function lockTarget(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const failed = await request(context, '/api/auth/login', {
        method: 'POST',
        body: { username: target.username, password: 'wrong-password' },
      });
      assert.equal(failed.status, 401);
    }
    const blocked = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { username: target.username, password: TEST_PASSWORD },
    });
    assert.equal(blocked.status, 429);
    assert.match(blocked.headers.get('retry-after') ?? '', /^\d+$/);
  }

  await lockTarget();
  const listed = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(listed.status, 200);
  const users = (listed.body as { users: AdminUser[] }).users;
  const lockedRow = users.find((user) => user.id === target.id);
  assert.ok(lockedRow?.loginLockedUntil, 'the admin list exposes the lockout deadline');
  assert.equal(new Date(lockedRow.loginLockedUntil).getTime(), clock + 60_000);

  const denied = await request(context, `/api/admin/users/${target.id}/unlock-login`, {
    method: 'POST',
    cookie: targetSession.cookie,
  });
  assert.equal(denied.status, 403, 'only an admin may unlock');

  const unlocked = await request(context, `/api/admin/users/${target.id}/unlock-login`, {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(unlocked.status, 200);
  assert.equal((unlocked.body as { wasLocked: boolean }).wasLocked, true);
  const afterUnlock = await login(context, target.username);
  assert.equal(afterUnlock.user.username, target.username);

  await lockTarget();
  const reset = await request(context, `/api/admin/users/${target.id}/reset-password`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { password: 'reset-password-456', requirePasswordChange: false },
  });
  assert.equal(reset.status, 200);
  assert.equal((reset.body as { loginLockoutCleared: boolean }).loginLockoutCleared, true);
  const newPasswordLogin = await login(context, target.username, 'reset-password-456');
  assert.equal(newPasswordLogin.user.username, target.username, 'reset releases the lockout at once');

  await lockTarget();
  clock += 61_000;
  const afterWindow = await login(context, target.username, 'reset-password-456');
  assert.equal(afterWindow.user.username, target.username);
});

test('F-18 the admin room list names DM participants and keeps channels unchanged', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const lobby = makeRoom(context, 'lobby', 'Lobby', [alice, bob], { isPrivate: false });
  const firstDm = findOrCreateDm(context.app.db, alice.id, bob.id);
  const secondDm = findOrCreateDm(context.app.db, alice.id, carol.id);
  const adminSession = await login(context, 'root');
  const memberSession = await login(context, 'alice');

  const memberView = await request(context, '/api/admin/rooms', { cookie: memberSession.cookie });
  assert.equal(memberView.status, 403);

  const listed = await request(context, '/api/admin/rooms', { cookie: adminSession.cookie });
  assert.equal(listed.status, 200);
  const rooms = (listed.body as { rooms: AdminRoomSummary[] }).rooms;
  const dmOne = rooms.find((room) => room.id === firstDm.id);
  const dmTwo = rooms.find((room) => room.id === secondDm.id);
  const channel = rooms.find((room) => room.id === lobby.id);
  assert.deepEqual(
    dmOne?.participants?.map((user) => user.username).sort(),
    ['alice', 'bob'],
  );
  assert.deepEqual(
    dmTwo?.participants?.map((user) => user.username).sort(),
    ['alice', 'carol'],
  );
  assert.equal(channel?.participants, undefined, 'channels do not gain participant payloads');

  const memberRooms = await request(context, '/api/rooms', { cookie: memberSession.cookie });
  assert.equal(memberRooms.status, 200);
  const visible = (memberRooms.body as { rooms: Array<Record<string, unknown>> }).rooms;
  assert.equal(
    visible.some((room) => 'participants' in room),
    false,
    'non-admin room responses do not expose the admin participant field',
  );
});
