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
import type { Message } from '../src/shared/types.js';

test('R3: a message crosses two sockets in under one second', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });
  await subscribe(aliceSocket, room.id);
  await subscribe(bobSocket, room.id);

  const text = 'hello over the websocket';
  const bobSees = waitForEvent(
    bobSocket,
    (event) => event.type === 'message' && event.message?.body === text,
    2000,
  );
  const aliceSees = waitForEvent(
    aliceSocket,
    (event) => event.type === 'message' && event.message?.body === text,
    2000,
  );

  const started = performance.now();
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: text },
  });
  const elapsed = performance.now() - started;
  assert.equal(posted.status, 201);

  const bobEvent = await bobSees;
  const aliceEvent = await aliceSees;
  const message = (posted.body as { message: Message }).message;
  assert.equal(bobEvent.message?.id, message.id);
  assert.equal(aliceEvent.message?.id, message.id);
  assert.ok(elapsed < 1000, `expected < 1000 ms, got ${elapsed.toFixed(1)} ms`);
  t.diagnostic(`R3 realtime_ms=${elapsed.toFixed(1)}`);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  assert.equal(history.status, 200);
  const messages = (history.body as { messages: Message[] }).messages;
  assert.ok(messages.some((entry) => entry.id === message.id && entry.body === text));
});

test('membership is required to read or write a room', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  await makeUser(context, 'mallory');
  const room = makeRoom(context, 'private', 'Private', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const mallorySession = await login(context, 'mallory');
  t.after(() => destroyTestApp(context));

  const anonymous = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    body: { body: 'nope' },
  });
  assert.equal(anonymous.status, 401);

  const readDenied = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: mallorySession.cookie,
  });
  assert.equal(readDenied.status, 404);

  const writeDenied = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: mallorySession.cookie,
    body: { body: 'nope' },
  });
  assert.equal(writeDenied.status, 404);

  const allowed = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'yes' },
  });
  assert.equal(allowed.status, 201);
});
