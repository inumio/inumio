import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  createTestApp,
  login,
  makeRoom,
  makeUser,
  openTestApp,
  request,
} from './helpers.js';
import type { Message } from '../src/shared/types.js';

test('R4: history survives a full process restart', async (t) => {
  const first = await createTestApp();
  const alice = await makeUser(first, 'alice');
  const bob = await makeUser(first, 'bob');
  const room = makeRoom(first, 'general', 'General', [alice, bob]);
  const session = await login(first, 'alice');

  const text = 'this message must survive a restart';
  const posted = await request(first, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: text },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;

  await first.app.close();

  const second = await openTestApp(first.dir);
  t.after(async () => {
    await second.app.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  });

  const relogin = await login(second, 'alice');
  const history = await request(second, `/api/rooms/${room.id}/messages`, {
    cookie: relogin.cookie,
  });
  assert.equal(history.status, 200);
  const messages = (history.body as { messages: Message[] }).messages;
  const restored = messages.find((entry) => entry.id === message.id);
  assert.ok(restored, 'message missing after restart');
  assert.equal(restored?.body, text);
  assert.equal(restored?.author.username, 'alice');

  const rooms = await request(second, '/api/rooms', { cookie: relogin.cookie });
  assert.equal(rooms.status, 200);
  assert.ok(
    (rooms.body as { rooms: Array<{ id: string }> }).rooms.some((entry) => entry.id === room.id),
  );
});
