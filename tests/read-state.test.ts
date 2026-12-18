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
import type { Room } from '../src/shared/types.js';

async function roomFrom(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
): Promise<Room | undefined> {
  const response = await request(context, '/api/rooms', { cookie });
  assert.equal(response.status, 200);
  return (response.body as { rooms: Room[] }).rooms.find((room) => room.id === roomId);
}

test('R8: unread counts are per user and clear on read', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const send = (cookie: string, body: string) =>
    request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie,
      body: { body },
    });

  assert.equal((await send(aliceSession.cookie, 'one')).status, 201);
  assert.equal((await send(aliceSession.cookie, 'two')).status, 201);
  assert.equal((await roomFrom(context, bobSession.cookie, room.id))?.unreadCount, 2);
  assert.equal((await roomFrom(context, aliceSession.cookie, room.id))?.unreadCount, 0);

  const read = await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(read.status, 200);
  assert.equal((await roomFrom(context, bobSession.cookie, room.id))?.unreadCount, 0);

  assert.equal((await send(aliceSession.cookie, 'three')).status, 201);
  assert.equal((await roomFrom(context, bobSession.cookie, room.id))?.unreadCount, 1);
  assert.equal((await send(bobSession.cookie, 'four')).status, 201);
  // Sending advances the sender's own read marker (the read-receipt sender rule), so
  // Bob's older unread from Alice clears; Alice still has Bob's new message unread.
  assert.equal((await roomFrom(context, bobSession.cookie, room.id))?.unreadCount, 0);
  assert.equal((await roomFrom(context, aliceSession.cookie, room.id))?.unreadCount, 1);
});
