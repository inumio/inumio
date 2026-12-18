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
} from './helpers.js';
import type { Room } from '../src/shared/types.js';

test('favorites are per-user, move between sections, and announce a refresh', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const socket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(socket));

  const changed = waitForEvent(socket, (event) => event.type === 'rooms_changed');
  const favorited = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { favorite: true },
  });
  assert.equal(favorited.status, 200);
  assert.equal((favorited.body as { room: Room }).room.isFavorite, true);
  await changed;

  const aliceRooms = await request(context, '/api/rooms', { cookie: aliceSession.cookie });
  const aliceRoom = (aliceRooms.body as { rooms: Room[] }).rooms.find(
    (entry) => entry.id === room.id,
  );
  assert.equal(aliceRoom?.isFavorite, true);
  assert.equal((aliceRooms.body as { rooms: Room[] }).rooms[0]?.id, room.id);

  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(
    (bobRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id)?.isFavorite,
    false,
    'a favorite belongs to the person who set it',
  );

  const unfavorited = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { favorite: false },
  });
  assert.equal(unfavorited.status, 200);
  assert.equal((unfavorited.body as { room: Room }).room.isFavorite, false);

  const invalid = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { favorite: 'yes' },
  });
  assert.equal(invalid.status, 400);

  const anonymous = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    body: { favorite: true },
  });
  assert.equal(anonymous.status, 401);

  const stranger = await makeUser(context, 'carol');
  const strangerSession = await login(context, 'carol');
  assert.equal(stranger.username, 'carol');
  const denied = await request(context, `/api/rooms/${room.id}/favorite`, {
    method: 'POST',
    cookie: strangerSession.cookie,
    body: { favorite: true },
  });
  assert.equal(denied.status, 404);
});
