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
import type { Message, Room, SearchHit } from '../src/shared/types.js';

test('R10: search only sees joined rooms and excludes deleted messages', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const shared = makeRoom(context, 'garden', 'Garden', [alice, bob]);
  const privateRoom = makeRoom(context, 'private', 'Private', [carol]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  t.after(() => destroyTestApp(context));

  const post = (cookie: string, room: Room, body: string) =>
    request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie,
      body: { body },
    });

  await post(aliceSession.cookie, shared, 'The Acme harvest starts in autumn');
  await post(carolSession.cookie, privateRoom, 'acme secret in the private room');
  const deleted = await post(aliceSession.cookie, shared, 'acme temporary note');

  const found = await request(context, '/api/search?q=acme', { cookie: bobSession.cookie });
  assert.equal(found.status, 200);
  const hits = (found.body as { hits: SearchHit[] }).hits;
  assert.equal(hits.length, 2);
  assert.equal(hits.every((hit) => hit.room.id === shared.id), true);
  assert.equal(hits.some((hit) => hit.message.body.includes('secret')), false);

  const carolFound = await request(context, '/api/search?q=acme', {
    cookie: carolSession.cookie,
  });
  assert.equal(
    (carolFound.body as { hits: SearchHit[] }).hits.every((hit) => hit.room.id === privateRoom.id),
    true,
  );

  await request(context, `/api/messages/${(deleted.body as { message: Message }).message.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  const afterDelete = await request(context, '/api/search?q=acme', {
    cookie: bobSession.cookie,
  });
  assert.equal((afterDelete.body as { hits: SearchHit[] }).hits.length, 1);

  const short = await request(context, '/api/search?q=w', { cookie: bobSession.cookie });
  assert.equal(short.status, 400);
  const missing = await request(context, '/api/search', { cookie: bobSession.cookie });
  assert.equal(missing.status, 400);
});
