import assert from 'node:assert/strict';
import http from 'node:http';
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
import { createTyping } from '../src/server/typing.js';
import { typingNames } from '../src/shared/typing.js';
import type { Realtime } from '../src/server/ws.js';
import type { Message, SocketEvent } from '../src/shared/types.js';

function typingEvent(
  roomId: string,
  predicate: (users: Array<{ username: string; source: string }>) => boolean,
): (event: SocketEvent) => boolean {
  return (event) =>
    event.type === 'typing' &&
    event.typing?.roomId === roomId &&
    predicate(event.typing.users);
}

async function mockEngine(delayMs: number): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/v1/chat/completions') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: 'typed and delivered' }, finish_reason: 'stop' }],
            }),
          );
        }, delayMs);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function mockComfy(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==',
    'base64',
  );
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/prompt') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'typing-job' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/history/typing-job') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            'typing-job': {
              status: { status_str: 'success' },
              outputs: { '8': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
            },
          }),
        );
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/view')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function waitForBot(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
): Promise<Message | undefined> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const history = await request(context, `/api/rooms/${roomId}/messages`, { cookie });
    const found = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio',
    );
    if (found) return found;
  }
  return undefined;
}

test('a human typing frame opens and closes a room snapshot, and outsiders are refused', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const charlie = await makeUser(context, 'charlie', { displayName: 'Charlie' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const charlieSession = await login(context, 'charlie');
  const observer = await connectSocket(context, bobSession.cookie);
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const outsider = await connectSocket(context, charlieSession.cookie);
  t.after(async () => {
    await closeSocket(observer);
    await closeSocket(aliceSocket);
    await closeSocket(outsider);
    await destroyTestApp(context);
  });
  await subscribe(observer, room.id);

  // A member's start is a full snapshot, not a delta.
  const opened = waitForEvent(observer, typingEvent(room.id, (users) => users.length === 1));
  aliceSocket.send(JSON.stringify({ type: 'typing', roomId: room.id }));
  const openEvent = await opened;
  assert.deepEqual(openEvent.typing?.users, [{ username: 'alice', source: 'user' }]);

  // The explicit stop is also a full snapshot, so the line is empty rather than stale.
  const closed = waitForEvent(observer, typingEvent(room.id, (users) => users.length === 0));
  aliceSocket.send(JSON.stringify({ type: 'typing', roomId: room.id, active: false }));
  await closed;

  // A non-member cannot make the room say their name.
  const refused = waitForEvent(outsider, (event) => event.type === 'error');
  outsider.send(JSON.stringify({ type: 'typing', roomId: room.id }));
  assert.match(String((await refused).detail), /not a member/);
  await assert.rejects(
    waitForEvent(observer, typingEvent(room.id, (users) => users.some((user) => user.username === 'charlie')), 250),
  );
});

test('the ask lane keeps the bot in the typing line while the engine works', async (t) => {
  const engine = await mockEngine(600);
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const observer = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(observer);
    await destroyTestApp(context);
    await engine.close();
  });
  await subscribe(observer, room.id);

  const opened = waitForEvent(observer, typingEvent(room.id, (users) => users.some((user) => user.username === 'inumio')));
  const closed = waitForEvent(observer, typingEvent(room.id, (users) => users.length === 0), 5000);
  const pending = request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'say something' },
  });

  const openEvent = await opened;
  assert.deepEqual(openEvent.typing?.users, [{ username: 'inumio', source: 'agent' }]);
  await closed;

  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal((response.body as { messages: Message[] }).messages.length, 2);
  assert.equal((response.body as { messages: Message[] }).messages[1]?.author.username, 'inumio');
});

test('a room mention opens the same agent lease through the post hook', async (t) => {
  const engine = await mockEngine(600);
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const observer = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(observer);
    await destroyTestApp(context);
    await engine.close();
  });
  await subscribe(observer, room.id);

  const opened = waitForEvent(observer, typingEvent(room.id, (users) => users.some((user) => user.username === 'inumio')));
  const closed = waitForEvent(observer, typingEvent(room.id, (users) => users.length === 0), 5000);
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '@inumio say acme' },
  });
  assert.equal(posted.status, 201);
  assert.deepEqual((await opened).typing?.users, [{ username: 'inumio', source: 'agent' }]);
  await closed;
  assert.ok(await waitForBot(context, aliceSession.cookie, room.id), 'the bot did not answer');
});

test('the image lane keeps the bot in the typing line until the PNG lands', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: comfy.baseUrl,
      imageEnabled: true,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const observer = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(observer);
    await destroyTestApp(context);
    await comfy.close();
  });
  await subscribe(observer, room.id);

  const opened = waitForEvent(observer, typingEvent(room.id, (users) => users.some((user) => user.username === 'inumio')));
  const closed = waitForEvent(observer, typingEvent(room.id, (users) => users.length === 0), 5000);
  const pending = request(context, '/api/ai/image', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'a small red sailboat' },
  });

  assert.deepEqual((await opened).typing?.users, [{ username: 'inumio', source: 'image' }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal((response.body as { messages: Message[] }).messages[1]?.author.username, 'inumio');
  await closed;
});

test('the rendered names filter the viewer, fold duplicates and follow the snapshot', () => {
  assert.deepEqual(
    typingNames(
      [
        { username: 'nora', source: 'user' },
        { username: 'inumio', source: 'agent' },
        { username: 'Inumio', source: 'image' },
        { username: 'acme', source: 'user' },
      ],
      'acme',
    ),
    ['nora', 'inumio'],
  );
  assert.deepEqual(typingNames([{ username: 'nora', source: 'user' }], 'nora'), []);
  assert.deepEqual(typingNames([], 'nora'), []);
});

test('the registry keeps an agent lease alive and lets it lapse after the last touch', async () => {
  const events: SocketEvent[] = [];
  const realtime = {
    broadcast: (_roomId: string, event: SocketEvent) => events.push(event),
  } as unknown as Realtime;
  const typing = createTyping(realtime, { ttlMs: 60, keepAliveMs: 20 });
  const handle = typing.begin('room-1', { id: 'bot', username: 'inumio' }, 'agent');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(typing.users('room-1'), [{ username: 'inumio', source: 'agent' }]);
  handle.end();
  assert.deepEqual(typing.users('room-1'), []);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(typing.users('room-1'), []);
  typing.close();
});

test('overlapping agent leases fold to one name and only the last end clears it', async () => {
  const events: SocketEvent[] = [];
  const realtime = {
    broadcast: (_roomId: string, event: SocketEvent) => events.push(event),
  } as unknown as Realtime;
  const typing = createTyping(realtime);
  const first = typing.begin('room-1', { id: 'bot', username: 'inumio' }, 'agent');
  const second = typing.begin('room-1', { id: 'bot', username: 'inumio' }, 'agent');
  assert.deepEqual(typing.users('room-1'), [{ username: 'inumio', source: 'agent' }]);
  first.end();
  assert.deepEqual(typing.users('room-1'), [{ username: 'inumio', source: 'agent' }]);
  second.end();
  assert.deepEqual(typing.users('room-1'), []);
  typing.close();
});

test('a human lease does not renew itself and lapses on its own', async () => {
  const events: SocketEvent[] = [];
  const realtime = {
    broadcast: (_roomId: string, event: SocketEvent) => events.push(event),
  } as unknown as Realtime;
  const typing = createTyping(realtime, { ttlMs: 40 });
  typing.begin('room-1', { id: 'alice', username: 'alice' }, 'user');
  assert.deepEqual(typing.users('room-1'), [{ username: 'alice', source: 'user' }]);
  // The composer's 5 s refresh re-publishes the snapshot, so a late subscriber can see it.
  const beforeRefresh = events.length;
  typing.begin('room-1', { id: 'alice', username: 'alice' }, 'user');
  assert.ok(events.length > beforeRefresh);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.deepEqual(typing.users('room-1'), []);
  assert.ok(events.some((event) => event.type === 'typing' && event.typing?.users.length === 0));
  typing.close();
});

