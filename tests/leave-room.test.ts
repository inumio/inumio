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
  subscribe,
  waitForEvent,
  type TestContext,
} from './helpers.js';
import { addRoomMember, createRoom, findOrCreateDm } from '../src/server/store.js';
import type { Message, Room, RoomMembersSurface, SocketEvent } from '../src/shared/types.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function roomsOf(context: TestContext, cookie: string): Promise<Room[]> {
  const response = await request(context, '/api/rooms', { cookie });
  assert.equal(response.status, 200);
  return (response.body as { rooms: Room[] }).rooms;
}

async function messagesOf(
  context: TestContext,
  cookie: string,
  roomId: string,
): Promise<Message[]> {
  const response = await request(context, `/api/rooms/${roomId}/messages?limit=200`, { cookie });
  assert.equal(response.status, 200);
  return (response.body as { messages: Message[] }).messages;
}

test('leaving a public channel: the join badge returns and the history stays', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const room = makeRoom(context, 'lobby', 'Lobby', [alice, bob], { isPrivate: false });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: 'bob history marker' },
  });
  assert.equal(posted.status, 201);
  const before = await messagesOf(context, aliceSession.cookie, room.id);
  assert.equal(before.length, 1);
  assert.equal(before[0]?.body, 'bob history marker');

  // A favorite lives on the membership row, so it goes away with the membership.
  const favorite = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { favorite: true },
  });
  assert.equal(favorite.status, 200);

  const socket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(socket));
  await subscribe(socket, room.id);

  const changed = waitForEvent(socket, (event) => event.type === 'rooms_changed');
  const left = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(left.status, 200);
  assert.deepEqual(left.body, { ok: true, ownerTransferredTo: null });
  await changed;

  const bobRooms = await roomsOf(context, bobSession.cookie);
  const bobLobby = bobRooms.find((entry) => entry.id === room.id);
  assert.ok(bobLobby, 'a public channel stays in the listing for a non-member');
  assert.equal(bobLobby?.joined, false, 'the sidebar row has the Join state again');
  assert.equal(bobLobby?.isFavorite, false);
  assert.equal(bobLobby?.unreadCount, 0);
  assert.equal(bobLobby?.mentionCount, 0);

  // The membership is gone immediately: messages, posts and the roster are closed.
  const bobMessages = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobMessages.status, 404);
  const bobPost = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: 'should not land' },
  });
  assert.equal(bobPost.status, 404);
  const bobRoster = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobRoster.status, 404);

  // Nothing was pruned: Alice still sees Bob's message, and only Bob left the roster.
  const aliceMessages = await messagesOf(context, aliceSession.cookie, room.id);
  assert.equal(aliceMessages.length, 1);
  assert.equal(aliceMessages[0]?.body, 'bob history marker');
  const aliceRoster = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(aliceRoster.status, 200);
  assert.equal((aliceRoster.body as RoomMembersSurface).total, 1);

  const again = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(again.status, 404, 'a second leave has no membership left to remove');

  // Guards: login, method and existence are all enforced before any change.
  const anonymous = await request(context, `/api/rooms/${room.id}/leave`, { method: 'POST' });
  assert.equal(anonymous.status, 401);
  const wrongMethod = await request(context, `/api/rooms/${room.id}/leave`, {
    cookie: bobSession.cookie,
  });
  assert.equal(wrongMethod.status, 405);
  const missing = await request(context, '/api/rooms/not-a-room/leave', {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(missing.status, 404);
  const nonMember = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(nonMember.status, 404, 'a public channel cannot be left without joining it');

  // Rejoining through the sidebar's Join action restores access to the same history.
  const rejoin = await request(context, `/api/rooms/${room.id}/join`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(rejoin.status, 200);
  assert.equal((rejoin.body as { room: Room }).room.joined, true);
  const afterRejoin = await messagesOf(context, bobSession.cookie, room.id);
  assert.equal(afterRejoin.length, 1);
  assert.equal(afterRejoin[0]?.body, 'bob history marker');
});

test('leaving ends room events and notifications for every socket of the leaver', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'events', 'Events', [alice, bob], { isPrivate: false });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const socket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(socket));
  await subscribe(socket, room.id);

  // Before leaving, Bob is an ordinary recipient: a plain message notifies him.
  const beforeFrame = waitForEvent(
    socket,
    (event) => event.type === 'notification' && event.notification?.roomId === room.id,
  );
  const before = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'before leaving' },
  });
  assert.equal(before.status, 201);
  const delivered = await beforeFrame;
  assert.equal(delivered.type, 'notification');
  assert.equal(delivered.notification?.reason, 'all');

  const countNotifications = (): number =>
    Number(
      (
        context.app.db
          .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND room_id = ?')
          .get(bob.id, room.id) as { n: number | bigint }
      ).n,
    );
  assert.equal(countNotifications(), 1);

  const changed = waitForEvent(socket, (event) => event.type === 'rooms_changed');
  const left = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(left.status, 200);
  await changed;

  // The socket stays connected for other rooms, but the room's broadcasts stop reaching it.
  const events: SocketEvent[] = [];
  const collect = (data: unknown): void => {
    events.push(JSON.parse(String(data)) as SocketEvent);
  };
  socket.on('message', collect);

  const after = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '@bob after leaving' },
  });
  assert.equal(after.status, 201);
  const afterMessage = (after.body as { message: Message }).message;
  await sleep(250);
  socket.off('message', collect);

  assert.equal(
    events.some(
      (event) =>
        (event.type === 'message' ||
          event.type === 'notification' ||
          event.type === 'read_point') &&
        (event.roomId === room.id ||
          event.message?.roomId === room.id ||
          event.notification?.roomId === room.id),
    ),
    false,
    'a non-member socket must not hear the room again',
  );
  assert.equal(countNotifications(), 1, 'the server must not write a new delivery row');
  const notified = await request(context, '/api/notifications', { cookie: bobSession.cookie });
  assert.equal(notified.status, 200);
  const recent = (notified.body as { recent: Array<{ messageId: string }> }).recent;
  assert.equal(
    recent.some((entry) => entry.messageId === afterMessage.id),
    false,
  );
});

test('leaving a channel hands ownership to the longest-standing remaining member', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const room = createRoom(context.app.db, {
    name: 'ownership',
    displayName: 'Ownership',
    createdBy: alice.id,
    isPrivate: false,
  });
  addRoomMember(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    joinedAt: '2026-01-01T00:00:00.000Z',
  });
  addRoomMember(context.app.db, {
    roomId: room.id,
    userId: carol.id,
    joinedAt: '2026-01-03T00:00:00.000Z',
  });
  addRoomMember(context.app.db, {
    roomId: room.id,
    userId: bob.id,
    joinedAt: '2026-01-02T00:00:00.000Z',
  });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');

  const first = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(first.status, 200);
  assert.equal((first.body as { ownerTransferredTo: string | null }).ownerTransferredTo, bob.id);

  const bobRoster = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobRoster.status, 200);
  const bobView = bobRoster.body as RoomMembersSurface;
  assert.equal(bobView.canManage, true, 'the new owner can manage the channel');
  assert.equal(bobView.members.find((member) => member.userId === bob.id)?.isOwner, true);
  assert.equal(bobView.members.some((member) => member.userId === alice.id), false);

  const carolRoster = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: carolSession.cookie,
  });
  assert.equal((carolRoster.body as RoomMembersSurface).canManage, false);

  const second = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(second.status, 200);
  assert.equal((second.body as { ownerTransferredTo: string | null }).ownerTransferredTo, carol.id);
  const carolAfter = await request(context, `/api/rooms/${room.id}/members`, {
    cookie: carolSession.cookie,
  });
  assert.equal((carolAfter.body as RoomMembersSurface).canManage, true);

  // The last member may also leave; the channel and its history remain, managed by admins.
  const last = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(last.status, 200);
  assert.equal((last.body as { ownerTransferredTo: string | null }).ownerTransferredTo, null);
  const carolRoom = (await roomsOf(context, carolSession.cookie)).find(
    (entry) => entry.id === room.id,
  );
  assert.equal(carolRoom?.joined, false, 'the public channel is still discoverable');
  const row = context.app.db.prepare('SELECT id FROM rooms WHERE id = ?').get(room.id);
  assert.ok(row, 'leaving never deletes the channel row');
});

test('leaving a direct message keeps the conversation for the other person', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);

  const first = await request(context, `/api/rooms/${dm.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'direct history marker' },
  });
  assert.equal(first.status, 201);

  const left = await request(context, `/api/rooms/${dm.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(left.status, 200);
  assert.equal((left.body as { ownerTransferredTo: string | null }).ownerTransferredTo, null);

  assert.equal((await roomsOf(context, bobSession.cookie)).some((entry) => entry.id === dm.id), false);
  const aliceRooms = await roomsOf(context, aliceSession.cookie);
  const aliceDm = aliceRooms.find((entry) => entry.id === dm.id);
  assert.ok(aliceDm, 'the other participant keeps the direct message');
  assert.equal(aliceDm?.otherUser?.id, bob.id);

  const aliceMessages = await messagesOf(context, aliceSession.cookie, dm.id);
  assert.equal(aliceMessages.length, 1);
  assert.equal(aliceMessages[0]?.body, 'direct history marker');
  const bobMessages = await request(context, `/api/rooms/${dm.id}/messages`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobMessages.status, 404);

  const second = await request(context, `/api/rooms/${dm.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'still for Alice' },
  });
  assert.equal(second.status, 201);

  // Starting the conversation again brings back the same room and all its history.
  const reopened = await request(context, '/api/dms', {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { userId: alice.id },
  });
  assert.equal(reopened.status, 201);
  assert.equal((reopened.body as { room: Room }).room.id, dm.id);
  assert.equal((await roomsOf(context, bobSession.cookie)).some((entry) => entry.id === dm.id), true);
  const restored = await messagesOf(context, bobSession.cookie, dm.id);
  assert.deepEqual(
    restored.map((message) => message.body),
    ['direct history marker', 'still for Alice'],
  );
});
