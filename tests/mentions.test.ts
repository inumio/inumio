import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import type { Message, Room } from '../src/shared/types.js';

test('R7: mentions are parsed for room members, counted unread, and cleared', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'hello @bob. and @carol, and @nobody' },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.deepEqual(
    message.mentions.map((mention) => mention.username),
    ['bob'],
  );

  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  const bobRoom = (bobRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id);
  assert.equal(bobRoom?.mentionCount, 1);
  assert.equal(bobRoom?.unreadCount, 1);

  const carolRooms = await request(context, '/api/rooms', { cookie: (await login(context, 'carol')).cookie });
  assert.equal(
    (carolRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
    false,
  );
  assert.equal(carol.username, 'carol');

  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  const readRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(
    (readRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id)?.mentionCount,
    0,
  );

  const reply = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: '@alice please check' },
  });
  assert.equal(reply.status, 201);
  const replyMessage = (reply.body as { message: Message }).message;
  assert.deepEqual(
    replyMessage.mentions.map((mention) => mention.username),
    ['alice'],
  );
  const aliceRooms = await request(context, '/api/rooms', { cookie: aliceSession.cookie });
  assert.equal(
    (aliceRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id)?.mentionCount,
    1,
  );

  const edited = await request(context, `/api/messages/${replyMessage.id}`, {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { body: 'edited, no mention now' },
  });
  assert.equal(edited.status, 200);
  assert.deepEqual((edited.body as { message: Message }).message.mentions, []);
  const aliceRoomsAfter = await request(context, '/api/rooms', { cookie: aliceSession.cookie });
  assert.equal(
    (aliceRoomsAfter.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id)
      ?.mentionCount,
    0,
  );
});
