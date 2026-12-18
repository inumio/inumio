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
import { insertMessage } from '../src/server/store.js';
import type { Message } from '../src/shared/types.js';

test('R5: history paginates newest-last with a stable older cursor', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  for (let index = 0; index < 55; index += 1) {
    insertMessage(context.app.db, {
      roomId: room.id,
      userId: alice.id,
      body: `message ${index}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    });
  }

  const first = await request(context, `/api/rooms/${room.id}/messages?limit=20`, {
    cookie: session.cookie,
  });
  assert.equal(first.status, 200);
  const firstPage = first.body as { messages: Message[]; hasMore: boolean };
  assert.equal(firstPage.messages.length, 20);
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.messages[0]?.body, 'message 35');
  assert.equal(firstPage.messages[19]?.body, 'message 54');
  assert.deepEqual(
    firstPage.messages.map((message) => message.createdAt),
    [...firstPage.messages.map((message) => message.createdAt)].sort(),
  );

  const second = await request(
    context,
    `/api/rooms/${room.id}/messages?limit=20&before=${encodeURIComponent(firstPage.messages[0]!.id)}`,
    { cookie: session.cookie },
  );
  assert.equal(second.status, 200);
  const secondPage = second.body as { messages: Message[]; hasMore: boolean };
  assert.equal(secondPage.messages.length, 20);
  assert.equal(secondPage.hasMore, true);
  assert.equal(secondPage.messages[0]?.body, 'message 15');
  assert.equal(secondPage.messages[19]?.body, 'message 34');

  const third = await request(
    context,
    `/api/rooms/${room.id}/messages?limit=20&before=${encodeURIComponent(secondPage.messages[0]!.id)}`,
    { cookie: session.cookie },
  );
  assert.equal(third.status, 200);
  const thirdPage = third.body as { messages: Message[]; hasMore: boolean };
  assert.equal(thirdPage.messages.length, 15);
  assert.equal(thirdPage.hasMore, false);
  assert.equal(thirdPage.messages[0]?.body, 'message 0');
  assert.equal(thirdPage.messages[14]?.body, 'message 14');

  const all = [...thirdPage.messages, ...secondPage.messages, ...firstPage.messages];
  assert.equal(all.length, 55);
  assert.equal(new Set(all.map((message) => message.id)).size, 55);
  assert.deepEqual(
    all.map((message) => message.body),
    Array.from({ length: 55 }, (_, index) => `message ${index}`),
  );
});
