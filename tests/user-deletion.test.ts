import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  TEST_PASSWORD,
  waitForEvent,
} from './helpers.js';
import { insertMessage, setUserAvatar } from '../src/server/store.js';
import { markAiBot } from '../src/server/bot-identity.js';
import type { Message, PublicUser, Room, UserState } from '../src/shared/types.js';

interface DeleteBody {
  ok?: boolean;
  userId?: string;
  username?: string;
  sessionsRemoved?: number;
  recoveryCodesRemoved?: number;
  channelMembershipsRemoved?: number;
  dmMembershipsKept?: number;
  avatarRemoved?: boolean;
  error?: string;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: string;
  avatar_file: string | null;
  avatar_mime: string | null;
  avatar_version: string | null;
  status_text: string | null;
  manual_status: string;
  last_active_at: string | null;
  deleted_at: string | null;
}

function pngBytes(width = 240, height = 240, seed = 1): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = (index * seed) % 256;
    png.data[index + 1] = (index * 3 + 40) % 256;
    png.data[index + 2] = (index * 7 + 90) % 256;
    png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

function installAvatar(context: Awaited<ReturnType<typeof createTestApp>>, userId: string): string {
  const dir = path.join(context.app.config.uploadsDir, 'avatars');
  fs.mkdirSync(dir, { recursive: true });
  const file = `${userId}-${Date.now()}.png`;
  fs.writeFileSync(path.join(dir, file), pngBytes(), { mode: 0o600 });
  setUserAvatar(context.app.db, userId, { file, mime: 'image/png', version: 'v-test' });
  return path.join(dir, file);
}

function rawUser(
  context: Awaited<ReturnType<typeof createTestApp>>,
  userId: string,
): UserRow | undefined {
  return context.app.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | UserRow
    | undefined;
}

test('an admin deletes a user, keeps their messages and finishes the housekeeping', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice Cooper' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [admin, alice, bob]);
  const adminSession = await login(context, 'admin');
  const aliceSession = await login(context, 'alice');
  const aliceSecondSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const avatarFile = installAvatar(context, alice.id);
  assert.equal(fs.existsSync(avatarFile), true);

  const generated = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(generated.status, 200);
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').get(
      alice.id,
    ) as { n: number }).n,
    10,
  );

  const sent = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'alice was here before the account was deleted' },
  });
  assert.equal(sent.status, 201);
  const aliceMessage = (sent.body as { message: Message }).message;
  assert.equal(aliceMessage.author.displayName, 'Alice Cooper');
  assert.match(aliceMessage.author.avatarUrl ?? '', /^\/api\/users\/.+\/avatar\?v=/);

  // A plain member cannot delete anyone.
  const memberAttempt = await request(context, `/api/admin/users/${encodeURIComponent(bob.id)}`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
  });
  assert.equal(memberAttempt.status, 403);

  // An admin cannot delete themselves, the last admin, or the AI bot username.
  const selfAttempt = await request(context, `/api/admin/users/${encodeURIComponent(admin.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(selfAttempt.status, 400);
  assert.match((selfAttempt.body as DeleteBody).error ?? '', /your own account/);

  const bot = await makeUser(context, 'inumio', { displayName: 'Inumio' });
  markAiBot(context.app.db, bot.id);
  const botAttempt = await request(context, `/api/admin/users/${encodeURIComponent(bot.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(botAttempt.status, 400);
  assert.match((botAttempt.body as DeleteBody).error ?? '', /AI bot/);

  const missing = await request(context, '/api/admin/users/not-a-user', {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(missing.status, 404);

  const deletedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'user_deleted' && event.userId === alice.id,
  );
  const aliceClosed = new Promise<number>((resolve) => {
    aliceSocket.once('close', (code: number) => resolve(code));
  });

  const deleted = await request(context, `/api/admin/users/${encodeURIComponent(alice.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  const summary = deleted.body as DeleteBody;
  assert.equal(summary.ok, true);
  assert.equal(summary.userId, alice.id);
  assert.equal(summary.username, 'alice');
  assert.equal(summary.sessionsRemoved, 2);
  assert.equal(summary.recoveryCodesRemoved, 10);
  assert.equal(summary.channelMembershipsRemoved, 1);
  assert.equal(summary.avatarRemoved, true);

  const announcement = await deletedEvent;
  assert.equal(announcement.username, 'alice');
  assert.equal(await aliceClosed, 4003, 'the deleted account socket is closed');

  // No live path still knows the account.
  assert.equal(await request(context, '/api/me', { cookie: aliceSession.cookie }).then((r) => r.status), 401);
  assert.equal(
    await request(context, '/api/me', { cookie: aliceSecondSession.cookie }).then((r) => r.status),
    401,
  );
  const loginAgain = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: TEST_PASSWORD },
  });
  assert.equal(loginAgain.status, 401);

  const presence = await request(context, '/api/presence', { cookie: bobSession.cookie });
  assert.equal(
    (presence.body as { states: UserState[] }).states.some((state) => state.userId === alice.id),
    false,
  );
  const directory = await request(context, '/api/users', { cookie: bobSession.cookie });
  assert.equal(
    (directory.body as { users: PublicUser[] }).users.some((user) => user.id === alice.id),
    false,
  );
  const adminList = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(
    (adminList.body as { users: PublicUser[] }).users.some((user) => user.id === alice.id),
    false,
  );

  // The message survives, attributed to the tombstone and with the initial fallback.
  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const kept = (history.body as { messages: Message[] }).messages.find(
    (message) => message.id === aliceMessage.id,
  );
  assert.ok(kept, 'the deleted account message is still in the history');
  assert.equal(kept.author.id, alice.id);
  assert.equal(kept.author.username, 'alice');
  assert.equal(kept.author.displayName, 'alice', 'the display name falls back to the username');
  assert.equal(kept.author.avatarUrl, null, 'the custom avatar is gone');

  const search = await request(context, '/api/search?q=before%20the%20account', {
    cookie: bobSession.cookie,
  });
  const hit = (search.body as { hits: Array<{ message: Message }> }).hits.find(
    (entry) => entry.message.id === aliceMessage.id,
  );
  assert.ok(hit, 'the message remains searchable');
  assert.equal(hit.message.author.displayName, 'alice');
  assert.equal(hit.message.author.avatarUrl, null);

  // The housekeeping is complete in storage.
  const row = rawUser(context, alice.id);
  assert.ok(row);
  assert.ok(row.deleted_at);
  assert.equal(row.display_name, 'alice');
  assert.match(row.password_hash, /^[0-9a-f]{64}$/, 'the credential is replaced with random bytes');
  assert.equal(row.avatar_file, null);
  assert.equal(row.avatar_mime, null);
  assert.equal(row.avatar_version, null);
  assert.equal(row.status_text, null);
  assert.equal(row.manual_status, 'offline');
  assert.equal(row.last_active_at, null);
  assert.equal(fs.existsSync(avatarFile), false, 'the avatar file is unlinked');
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(alice.id) as {
      n: number;
    }).n,
    0,
  );
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').get(
      alice.id,
    ) as { n: number }).n,
    0,
  );
  assert.equal(
    (context.app.db
      .prepare(
        `SELECT COUNT(*) AS n FROM room_members m JOIN rooms r ON r.id = m.room_id
          WHERE m.user_id = ? AND r.kind = 'channel'`,
      )
      .get(alice.id) as { n: number }).n,
    0,
  );

  // Deleted accounts cannot be re-added, but their username is released for a new account.
  const reAdd = await request(context, `/api/admin/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { userId: alice.id },
  });
  assert.equal(reAdd.status, 404);
  const reuse = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'ALICE',
      displayName: 'Another Alice',
      password: 'reused-name-check-987',
      requirePasswordChange: false,
    },
  });
  assert.equal(reuse.status, 201);
  const replacement = (reuse.body as { user: PublicUser }).user;
  assert.notEqual(replacement.id, alice.id);
  assert.equal(replacement.username, 'ALICE');
  assert.equal(replacement.displayName, 'Another Alice');
  const replacementSession = await login(context, 'alice', 'reused-name-check-987');
  assert.equal(replacementSession.user.id, replacement.id);

  // Old history still points at the tombstone, even though the live name is reused.
  const historyAfterReuse = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const stillTombstoned = (historyAfterReuse.body as { messages: Message[] }).messages.find(
    (message) => message.id === aliceMessage.id,
  );
  assert.ok(stillTombstoned);
  assert.equal(stillTombstoned.author.id, alice.id);
  assert.equal(stillTombstoned.author.username, 'alice');
  assert.equal(stillTombstoned.author.displayName, 'alice');
  assert.equal(stillTombstoned.author.avatarUrl, null);

  const joinReplacement = await request(context, `/api/admin/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { userId: replacement.id },
  });
  assert.equal(joinReplacement.status, 200);
  const replacementMessage = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: replacementSession.cookie,
    body: { body: 'the new alice is a different account' },
  });
  assert.equal(replacementMessage.status, 201);
  assert.equal(
    (replacementMessage.body as { message: Message }).message.author.id,
    replacement.id,
  );

  const deletedAgain = await request(context, `/api/admin/users/${encodeURIComponent(alice.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deletedAgain.status, 404);

  // The admin editor and reset routes also treat the tombstone as gone.
  const editDeleted = await request(context, `/api/admin/users/${encodeURIComponent(alice.id)}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { displayName: 'Ghost' },
  });
  assert.equal(editDeleted.status, 404);
  const resetDeleted = await request(
    context,
    `/api/admin/users/${encodeURIComponent(alice.id)}/reset-password`,
    {
      method: 'POST',
      cookie: adminSession.cookie,
      body: { password: 'ghost-password-123' },
    },
  );
  assert.equal(resetDeleted.status, 404);

  // A name can be released more than once; multiple tombstones may share it.
  const deleteReplacement = await request(
    context,
    `/api/admin/users/${encodeURIComponent(replacement.id)}`,
    {
      method: 'DELETE',
      cookie: adminSession.cookie,
    },
  );
  assert.equal(deleteReplacement.status, 200);
  const reuseAgain = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'alice',
      displayName: 'Third Alice',
      password: 'reused-again-check-987',
      requirePasswordChange: false,
    },
  });
  assert.equal(reuseAgain.status, 201);
  assert.notEqual((reuseAgain.body as { user: PublicUser }).user.id, replacement.id);
});

test('deleting one side of a direct message keeps the conversation readable', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice Cooper' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const adminSession = await login(context, 'admin');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const dm = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: bob.id },
  });
  assert.equal(dm.status, 201);
  const dmRoom = (dm.body as { room: Room }).room;
  const message = insertMessage(context.app.db, {
    roomId: dmRoom.id,
    userId: alice.id,
    body: 'a direct message that must stay',
  });

  const deleted = await request(context, `/api/admin/users/${encodeURIComponent(alice.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal((deleted.body as DeleteBody).dmMembershipsKept, 1);

  const rooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  const keptDm = (rooms.body as { rooms: Room[] }).rooms.find((room) => room.id === dmRoom.id);
  assert.ok(keptDm, 'the surviving participant still sees the direct message');
  assert.equal(keptDm.kind, 'dm');
  assert.equal(keptDm.otherUser?.id, alice.id);
  assert.equal(keptDm.otherUser?.username, 'alice');
  assert.equal(keptDm.otherUser?.displayName, 'alice');
  assert.equal(keptDm.otherUser?.avatarUrl, null);

  const history = await request(context, `/api/rooms/${dmRoom.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const kept = (history.body as { messages: Message[] }).messages.find(
    (entry) => entry.id === message.id,
  );
  assert.ok(kept, 'the direct message history survives');
  assert.equal(kept.author.displayName, 'alice');
  assert.equal(kept.author.avatarUrl, null);

  // A new direct message to a deleted account is refused; the existing one is read-only.
  const newDm = await request(context, '/api/dms', {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { userId: alice.id },
  });
  assert.equal(newDm.status, 404);
});

test('a channel owned by a deleted account stays editable by an admin', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'owners-room', 'Owners Room', [alice, bob]);
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const deleted = await request(context, `/api/admin/users/${encodeURIComponent(alice.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);

  const info = await request(context, `/api/rooms/${room.id}/info`, {
    cookie: adminSession.cookie,
  });
  assert.equal(info.status, 200);
  const infoBody = info.body as {
    owner: PublicUser | null;
    members: PublicUser[];
    canEdit: boolean;
  };
  assert.equal(infoBody.owner, null, 'the deleted owner is not painted as a live account');
  assert.equal(infoBody.canEdit, true);
  assert.deepEqual(
    infoBody.members.map((member) => member.id),
    [bob.id],
  );

  // A stale client may still send the deleted owner's id; the server drops it rather than
  // refusing the whole save, and never re-creates the tombstone membership.
  const patched = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { displayName: 'Owned After', memberIds: [alice.id, bob.id] },
  });
  assert.equal(patched.status, 200);
  assert.equal(
    (patched.body as { room: Room }).room.displayName,
    'Owned After',
  );
  const members = await request(context, `/api/admin/rooms/${room.id}/members`, {
    cookie: adminSession.cookie,
  });
  assert.deepEqual(
    (members.body as { members: PublicUser[] }).members.map((member) => member.id),
    [bob.id],
  );
  assert.equal(
    (context.app.db
      .prepare('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ? AND user_id = ?')
      .get(room.id, alice.id) as { n: number }).n,
    0,
    'the tombstone is not restored to the allowlist',
  );
});

test('deleting another admin is allowed while one admin remains', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const second = await makeUser(context, 'second', { role: 'admin', displayName: 'Sec' });
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const deleted = await request(context, `/api/admin/users/${encodeURIComponent(second.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  const admins = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(
    (admins.body as { users: PublicUser[] }).users.filter((user) => user.role === 'admin').length,
    1,
  );
  const self = await request(context, `/api/admin/users/${encodeURIComponent(admin.id)}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(self.status, 400);
});
