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
import { markAiBot } from '../src/server/bot-identity.js';
import type { Message, MessageReceipt, Room } from '../src/shared/types.js';

interface ReceiptsBody {
  receipts: MessageReceipt[];
}

test('read receipts: the check follows the slowest human reader and the sender advances', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'receipts', 'Receipts', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'hello receipts' },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.equal(message.readByEveryone, false);

  const aliceRooms = await request(context, '/api/rooms', { cookie: aliceSession.cookie });
  const aliceRoom = (aliceRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id);
  assert.equal(aliceRoom?.lastReadAt, message.createdAt, 'sending advances the sender marker');
  const bobRooms = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  const bobRoom = (bobRooms.body as { rooms: Room[] }).rooms.find((entry) => entry.id === room.id);
  assert.equal(bobRoom?.unreadCount, 1);
  assert.equal(bobRoom?.lastReadAt, null);

  const read = await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(read.status, 200);
  const readBody = read.body as { lastReadAt?: string };
  assert.ok(readBody.lastReadAt, 'the read route returns the new marker');

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const messages = (history.body as { messages: Message[] }).messages;
  assert.equal(messages[0]?.readByEveryone, true);

  const me = await request(context, '/api/me', { cookie: bobSession.cookie });
  assert.equal((me.body as { detailedReadReceipts?: boolean }).detailedReadReceipts, true);
});

test('read receipts: automation is excluded from the read point and from sender rows', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const bot = await makeUser(context, 'inumio');
  markAiBot(context.app.db, bot.id);
  const room = makeRoom(context, 'receipts', 'Receipts', [alice, bob, bot]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const botSession = await login(context, 'inumio');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'humans only' },
  });
  assert.equal(posted.status, 201);
  const humanMessage = (posted.body as { message: Message }).message;
  assert.equal(humanMessage.readByEveryone, false);

  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(
    (history.body as { messages: Message[] }).messages.find((m) => m.id === humanMessage.id)
      ?.readByEveryone,
    true,
    'the bot membership does not hold the human read point',
  );

  const botPosted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: botSession.cookie,
    body: { body: 'a bot message' },
  });
  assert.equal(botPosted.status, 201);
  const botMessage = (botPosted.body as { message: Message }).message;
  const receipts = await request(
    context,
    `/api/messages/${botMessage.id}/read-receipts`,
    { cookie: aliceSession.cookie },
  );
  assert.equal(receipts.status, 200);
  assert.deepEqual(
    (receipts.body as ReceiptsBody).receipts.map((receipt) => receipt.user.username),
    [],
    'an automation sender does not get a sender receipt row',
  );
});

test('Detailed Read Receipts defaults on, toggles by an admin, and keeps stored rows', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'receipts', 'Receipts', [alice, bob]);
  const adminSession = await login(context, 'admin');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const denied = await request(context, '/api/admin/chat/read-receipts', {
    cookie: bobSession.cookie,
  });
  assert.equal(denied.status, 403);
  const defaults = await request(context, '/api/admin/chat/read-receipts', {
    cookie: adminSession.cookie,
  });
  assert.deepEqual(defaults.body, { detailed: true });

  const first = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'first detailed message' },
  });
  const firstMessage = (first.body as { message: Message }).message;
  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  const firstReceipts = await request(
    context,
    `/api/messages/${firstMessage.id}/read-receipts`,
    { cookie: bobSession.cookie },
  );
  assert.equal(firstReceipts.status, 200);
  assert.deepEqual(
    (firstReceipts.body as ReceiptsBody).receipts.map((receipt) => receipt.user.username),
    ['alice', 'bob'],
  );

  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(aliceSocket));
  await subscribe(aliceSocket, room.id);
  const changed = waitForEvent(
    aliceSocket,
    (event) => event.type === 'read_receipts_changed' && event.detailedReadReceipts === false,
  );
  const off = await request(context, '/api/admin/chat/read-receipts', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { detailed: false },
  });
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { detailed: false });
  await changed;

  const me = await request(context, '/api/me', { cookie: aliceSession.cookie });
  assert.equal((me.body as { detailedReadReceipts?: boolean }).detailedReadReceipts, false);

  const second = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'message while detailed is off' },
  });
  const secondMessage = (second.body as { message: Message }).message;
  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  const secondReceipts = await request(
    context,
    `/api/messages/${secondMessage.id}/read-receipts`,
    { cookie: aliceSession.cookie },
  );
  assert.deepEqual((secondReceipts.body as ReceiptsBody).receipts, []);
  const firstAgain = await request(
    context,
    `/api/messages/${firstMessage.id}/read-receipts`,
    { cookie: aliceSession.cookie },
  );
  assert.equal((firstAgain.body as ReceiptsBody).receipts.length, 2, 'stored rows persist');

  const bad = await request(context, '/api/admin/chat/read-receipts', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { detailed: 'no' },
  });
  assert.equal(bad.status, 400);
  const back = await request(context, '/api/admin/chat/read-receipts', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { detailed: true },
  });
  assert.deepEqual(back.body, { detailed: true });
});

test('read receipts: membership changes recompute and announce the read point', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const room = makeRoom(context, 'receipts', 'Receipts', [alice, bob]);
  const adminSession = await login(context, 'admin');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'membership changes' },
  });
  const message = (posted.body as { message: Message }).message;
  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });

  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(aliceSocket));
  await subscribe(aliceSocket, room.id);

  const addPoint = waitForEvent(
    aliceSocket,
    (event) =>
      event.type === 'read_point' && event.roomId === room.id && event.readPoint === null,
  );
  const added = await request(context, `/api/admin/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { userId: carol.id },
  });
  assert.equal(added.status, 200);
  assert.equal((await addPoint).readPoint, null);
  const afterAdd = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(
    (afterAdd.body as { messages: Message[] }).messages.find((m) => m.id === message.id)
      ?.readByEveryone,
    false,
  );

  const removePoint = waitForEvent(
    aliceSocket,
    (event) => event.type === 'read_point' && event.roomId === room.id && event.readPoint !== null,
  );
  const removed = await request(context, `/api/admin/rooms/${room.id}/members/${carol.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(removed.status, 200);
  assert.ok((await removePoint).readPoint);
  const afterRemove = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(
    (afterRemove.body as { messages: Message[] }).messages.find((m) => m.id === message.id)
      ?.readByEveryone,
    true,
  );
});

test('read receipts: the receipt endpoint checks auth, membership, missing/deleted messages, and delete cleanup', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const room = makeRoom(context, 'receipts', 'Receipts', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'delete me' },
  });
  const message = (posted.body as { message: Message }).message;
  await request(context, `/api/rooms/${room.id}/read`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });

  assert.equal(
    (await request(context, `/api/messages/${message.id}/read-receipts`)).status,
    401,
  );
  assert.equal(
    (
      await request(context, `/api/messages/${message.id}/read-receipts`, {
        cookie: carolSession.cookie,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(context, '/api/messages/no-such-message/read-receipts', {
        cookie: aliceSession.cookie,
      })
    ).status,
    404,
  );
  const ok = await request(context, `/api/messages/${message.id}/read-receipts`, {
    cookie: bobSession.cookie,
  });
  assert.equal(ok.status, 200);
  assert.equal((ok.body as ReceiptsBody).receipts.length, 2);

  const deleted = await request(context, `/api/messages/${message.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(deleted.status, 200);
  const rows = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM message_reads WHERE message_id = ?')
    .get(message.id) as { n: number | bigint };
  assert.equal(Number(rows.n), 0);
  assert.equal(
    (
      await request(context, `/api/messages/${message.id}/read-receipts`, {
        cookie: bobSession.cookie,
      })
    ).status,
    404,
  );
});
