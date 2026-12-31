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
} from './helpers.js';
import type { PublicUser, Room } from '../src/shared/types.js';

test('R6: direct messages are one room per pair and appear for both users', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  makeRoom(context, 'general', 'General', [alice, bob, carol]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const created = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: bob.id },
  });
  assert.equal(created.status, 201);
  const room = (created.body as { room: Room }).room;
  assert.equal(room.kind, 'dm');
  assert.equal(room.displayName, 'Bob');
  assert.equal(room.otherUser?.username, 'bob');

  const again = await request(context, '/api/dms', {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { userId: alice.id },
  });
  assert.equal(again.status, 201);
  assert.equal((again.body as { room: Room }).room.id, room.id);
  assert.equal((again.body as { room: Room }).room.displayName, 'Alice');

  const aliceRooms = await request(context, '/api/rooms', { cookie: aliceSession.cookie });
  const aliceDm = (aliceRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id);
  assert.ok(aliceDm);
  assert.equal(aliceDm.displayName, 'Bob');

  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  const bobDm = (bobRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id);
  assert.ok(bobDm);
  assert.equal(bobDm.displayName, 'Alice');

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'dm hello' },
  });
  assert.equal(posted.status, 201);
  const bobAfter = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(
    (bobAfter.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id)?.unreadCount,
    1,
  );

  const directory = await request(context, '/api/users', { cookie: aliceSession.cookie });
  const names = (directory.body as { users: PublicUser[] }).users.map((user) => user.username);
  assert.deepEqual(names.sort(), ['bob', 'carol']);

  const self = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: alice.id },
  });
  assert.equal(self.status, 400);
});

test('a new direct message announces the sidebar to both people in real time', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const bobSocket = await connectSocket(context, bobSession.cookie);
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(bobSocket));
  t.after(() => closeSocket(aliceSocket));

  const bobChanged = waitForEvent(bobSocket, (event) => event.type === 'rooms_changed');
  const aliceChanged = waitForEvent(aliceSocket, (event) => event.type === 'rooms_changed');
  const created = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: bob.id },
  });
  assert.equal(created.status, 201);
  const room = (created.body as { room: Room }).room;
  await Promise.all([bobChanged, aliceChanged]);

  // Bob's open window refreshes its room list and subscribes, so the first message
  // reaches it live instead of waiting for a later reconnect or tab switch.
  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.ok(
    (bobRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
    'the new direct message is in the recipient sidebar',
  );
  await subscribe(bobSocket, room.id);
  const liveMessage = waitForEvent(bobSocket, (event) => event.type === 'message');
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'first direct message' },
  });
  assert.equal(posted.status, 201);
  await liveMessage;
});
