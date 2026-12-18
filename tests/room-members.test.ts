import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  waitForEvent,
  type TestContext,
} from './helpers.js';
import { hashToken } from '../src/server/auth.js';
import { findOrCreateDm } from '../src/server/store.js';
import type { InviteContext, Room, RoomInviteLink, RoomMembersSurface } from '../src/shared/types.js';

async function members(
  context: TestContext,
  cookie: string,
  roomId: string,
): Promise<RoomMembersSurface> {
  const response = await request(context, `/api/rooms/${roomId}/members`, { cookie });
  assert.equal(response.status, 200);
  return response.body as RoomMembersSurface;
}

test('members roster: every room member sees it; owner/admin manage; a DM is read-only', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const admin = await makeUser(context, 'admin', { displayName: 'Ada', role: 'admin' });
  const room = makeRoom(context, 'members-room', 'Members Room', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  const adminSession = await login(context, 'admin');

  // Bob's open socket makes his presence online; Alice has no socket and is offline.
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(bobSocket));

  const ownerView = await members(context, aliceSession.cookie, room.id);
  assert.equal(ownerView.room.id, room.id);
  assert.equal(ownerView.canManage, true);
  assert.equal(ownerView.total, 2);
  assert.deepEqual(
    ownerView.members.map((member) => member.username).sort(),
    ['alice', 'bob'],
  );
  assert.equal(ownerView.members.find((member) => member.username === 'alice')?.isOwner, true);
  assert.equal(ownerView.members.find((member) => member.username === 'bob')?.isOwner, false);
  assert.equal(ownerView.members.find((member) => member.username === 'bob')?.status, 'online');
  assert.equal(ownerView.members.find((member) => member.username === 'alice')?.status, 'offline');

  // The roster is for room members. The allowlist *editor* in Room info stays owner/admin-only,
  // but membership itself was already visible through the mention typeahead.
  const memberView = await members(context, bobSession.cookie, room.id);
  assert.equal(memberView.canManage, false);
  assert.equal(memberView.total, 2);

  const outsider = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: carolSession.cookie,
  });
  assert.equal(outsider.status, 404);

  const adminView = await members(context, adminSession.cookie, room.id);
  assert.equal(adminView.canManage, true);
  assert.equal(adminView.total, 2);

  const anonymous = await request(context, `/api/rooms/${room.id}/members`);
  assert.equal(anonymous.status, 401);

  // A plain member cannot add people, but the DM refusal is a 400 before that rule.
  const memberAdd = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { userIds: [carol.id] },
  });
  assert.equal(memberAdd.status, 403);

  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);
  const dmView = await members(context, aliceSession.cookie, dm.id);
  assert.equal(dmView.canManage, false);
  assert.equal(dmView.total, 2);
  assert.deepEqual(
    dmView.members.map((member) => member.username).sort(),
    ['alice', 'bob'],
  );
  const dmAdd = await request(context, `/api/rooms/${dm.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: [carol.id] },
  });
  assert.equal(dmAdd.status, 400);
});

test('adding members: owner/admin adds, idempotent, validated, announced over the socket', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const admin = await makeUser(context, 'admin', { displayName: 'Ada', role: 'admin' });
  const room = makeRoom(context, 'add-room', 'Add Room', [alice]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const adminSession = await login(context, 'admin');

  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(bobSocket));

  const changed = waitForEvent(bobSocket, (event) => event.type === 'rooms_changed');
  const add = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: [bob.id, carol.id] },
  });
  assert.equal(add.status, 200);
  const added = add.body as RoomMembersSurface & { added: number };
  assert.equal(added.added, 2);
  assert.equal(added.total, 3);
  assert.equal(added.canManage, true);
  assert.deepEqual(
    added.members.map((member) => member.username).sort(),
    ['alice', 'bob', 'carol'],
  );
  await changed;

  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(bobRooms.status, 200);
  assert.ok((bobRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id));
  assert.equal((await members(context, bobSession.cookie, room.id)).total, 3);

  const again = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: [bob.id, carol.id] },
  });
  assert.equal(again.status, 200);
  assert.equal((again.body as { added: number }).added, 0);
  assert.equal((again.body as RoomMembersSurface).total, 3);

  // An admin may act without a membership row, and this add makes them a member.
  const adminAdd = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { userIds: [admin.id] },
  });
  assert.equal(adminAdd.status, 200);
  assert.equal((adminAdd.body as { added: number }).added, 1);

  const unknown = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: ['not-a-user'] },
  });
  assert.equal(unknown.status, 400);

  const empty = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: [] },
  });
  assert.equal(empty.status, 400);

  const notArray = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: 'bob' },
  });
  assert.equal(notArray.status, 400);

  const tooMany = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userIds: Array.from({ length: 101 }, (_, index) => `user-${index}`) },
  });
  assert.equal(tooMany.status, 400);

  const carolSession = await login(context, 'carol');
  const memberAdd = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: carolSession.cookie,
    body: { userIds: [alice.id] },
  });
  assert.equal(memberAdd.status, 403);

  const put = await request(context, `/api/rooms/${room.id}/members`, {
    method: 'PUT',
    cookie: aliceSession.cookie,
  });
  assert.equal(put.status, 405);
});

test('invite links: hashed token, signed-in landing, join, expiry and revocation', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const admin = await makeUser(context, 'admin', { displayName: 'Ada', role: 'admin' });
  const room = makeRoom(context, 'invite-room', 'Invite Room', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  const adminSession = await login(context, 'admin');

  const created = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(created.status, 201);
  const link = created.body as RoomInviteLink;
  assert.match(link.path, /^\/join\/[A-Za-z0-9_-]+$/);
  assert.ok(new Date(link.expiresAt).getTime() > Date.now());
  const token = link.path.slice('/join/'.length);

  const stored = context.app.db
    .prepare('SELECT token_hash FROM room_invites WHERE room_id = ?')
    .get(room.id) as { token_hash: string } | undefined;
  assert.ok(stored);
  assert.notEqual(stored.token_hash, token);
  assert.equal(stored.token_hash, hashToken(token));

  const memberCreate = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(memberCreate.status, 403);

  // An admin who is not a member can still mint a link for the channel.
  const adminCreate = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(adminCreate.status, 201);

  const landing = await request(context, `/api/invites/${token}`, {
    cookie: carolSession.cookie,
  });
  assert.equal(landing.status, 200);
  const contextBody = landing.body as InviteContext;
  assert.equal(contextBody.room.id, room.id);
  assert.equal(contextBody.room.displayName, 'Invite Room');
  assert.equal(contextBody.room.isPrivate, true);
  assert.equal(contextBody.room.memberCount, 2);
  assert.equal(contextBody.alreadyMember, false);
  assert.equal(contextBody.expiresAt, link.expiresAt);

  const anonymous = await request(context, `/api/invites/${token}`);
  assert.equal(anonymous.status, 401);

  // A non-member who is not an admin cannot mint a link, even with the room id.
  const outsiderCreate = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(outsiderCreate.status, 404);

  const bogus = await request(context, '/api/invites/not-a-real-token', {
    cookie: carolSession.cookie,
  });
  assert.equal(bogus.status, 404);

  const wrongMethod = await request(context, `/api/invites/${token}/join`, {
    cookie: carolSession.cookie,
  });
  assert.equal(wrongMethod.status, 405);

  const joined = await request(context, `/api/invites/${token}/join`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(joined.status, 200);
  assert.equal((joined.body as { joined: boolean }).joined, true);
  assert.equal((joined.body as { room: Room }).room.id, room.id);

  const after = await request(context, `/api/invites/${token}`, {
    cookie: carolSession.cookie,
  });
  assert.equal((after.body as InviteContext).alreadyMember, true);
  const carolRooms = await request(context, '/api/rooms', { cookie: carolSession.cookie });
  assert.ok(
    (carolRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
  );

  const joinedAgain = await request(context, `/api/invites/${token}/join`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(joinedAgain.status, 200);
  assert.equal((joinedAgain.body as { joined: boolean }).joined, false);

  const carolCreate = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(carolCreate.status, 403);

  context.app.db
    .prepare('UPDATE room_invites SET expires_at = ? WHERE token_hash = ?')
    .run('2000-01-01T00:00:00.000Z', hashToken(token));
  const expired = await request(context, `/api/invites/${token}`, {
    cookie: carolSession.cookie,
  });
  assert.equal(expired.status, 404);
  const expiredJoin = await request(context, `/api/invites/${token}/join`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(expiredJoin.status, 404);

  const second = await request(context, `/api/rooms/${room.id}/invites`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  const secondToken = (second.body as RoomInviteLink).path.slice('/join/'.length);
  context.app.db
    .prepare('UPDATE room_invites SET revoked_at = ? WHERE token_hash = ?')
    .run(new Date().toISOString(), hashToken(secondToken));
  const revoked = await request(context, `/api/invites/${secondToken}`, {
    cookie: carolSession.cookie,
  });
  assert.equal(revoked.status, 404);

  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);
  const dmInvite = await request(context, `/api/rooms/${dm.id}/invites`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(dmInvite.status, 400);
});
