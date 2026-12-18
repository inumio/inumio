import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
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
  TEST_PASSWORD,
  type TestContext,
} from './helpers.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sessionCookieFrom(headers: Headers): string {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  const setCookie = extended.getSetCookie?.()[0] ?? headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

function waitForClose(
  socket: WebSocket,
  timeoutMs = 3000,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket close timeout')), timeoutMs);
    socket.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: String(reason) });
    });
  });
}

function handshakeStatus(context: TestContext, cookie: string): Promise<number> {
  const url = `${context.baseUrl.replace(/^http/, 'ws')}/ws`;
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers: { Cookie: cookie } });
    let settled = false;
    const finish = (status: number): void => {
      if (settled) return;
      settled = true;
      socket.terminate();
      resolve(status);
    };
    socket.once('open', () => finish(101));
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      finish(response.statusCode ?? 0);
    });
    socket.once('error', () => finish(0));
  });
}

test('F-14 registration attempts are limited per client address and recover after the window', async (t) => {
  let clock = 1_000_000;
  const context = await createTestApp(
    {
      registrationRateLimit: { limit: 2, windowMs: 60_000 },
    },
    { attemptNow: () => clock },
  );
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  const adminSession = await login(context, 'root');
  const enabled = await request(context, '/api/admin/registrations/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: true },
  });
  assert.equal(enabled.status, 200);

  const payload = (username: string) => ({
    displayName: 'F14 Person',
    username,
    email: '',
    password: 'registration-passphrase-123',
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const invalid = await request(context, '/api/registration', {
      method: 'POST',
      body: payload('inumio'),
    });
    assert.equal(invalid.status, 400);
  }
  const limited = await request(context, '/api/registration', {
    method: 'POST',
    body: payload('f14person'),
  });
  assert.equal(limited.status, 429);
  assert.equal((limited.body as { code?: string }).code, 'rate_limited');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal((await request(context, '/api/registration/status')).status, 200);

  clock += 60_001;
  const recovered = await request(context, '/api/registration', {
    method: 'POST',
    body: payload('f14person'),
  });
  assert.equal(recovered.status, 201);
  assert.equal((recovered.body as { status?: string }).status, 'pending');
});

test('F-13 the login limiter separates trusted proxy client addresses and ignores untrusted XFF', async (t) => {
  const limited = await createTestApp(
    { trustedProxies: [] },
    { loginLimit: { limit: 2, windowMs: 60_000 } },
  );
  t.after(() => destroyTestApp(limited));
  await makeUser(limited, 'alice');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await request(limited, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.10' },
      body: { username: 'alice', password: 'wrong-password' },
    });
    assert.equal(failed.status, 401);
  }
  const spoofed = await request(limited, '/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '198.51.100.11' },
    body: { username: 'alice', password: TEST_PASSWORD },
  });
  assert.equal(spoofed.status, 429, 'an untrusted XFF header must not evade the limiter');

  const trusted = await createTestApp(
    { trustedProxies: ['127.0.0.1'] },
    { loginLimit: { limit: 2, windowMs: 60_000 } },
  );
  t.after(() => destroyTestApp(trusted));
  await makeUser(trusted, 'bob');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await request(trusted, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.10' },
      body: { username: 'bob', password: 'wrong-password' },
    });
    assert.equal(failed.status, 401);
  }
  const sameSource = await request(trusted, '/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '198.51.100.10' },
    body: { username: 'bob', password: TEST_PASSWORD },
  });
  assert.equal(sameSource.status, 429);
  const otherSource = await request(trusted, '/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '198.51.100.11' },
    body: { username: 'bob', password: TEST_PASSWORD },
  });
  assert.equal(otherSource.status, 200, 'a correct login from another source must work');
});

test('F-15 message posts are limited per user without affecting another user', async (t) => {
  let clock = 2_000_000;
  const context = await createTestApp(
    { messageRateLimit: { limit: 2, windowMs: 10_000 } },
    { attemptNow: () => clock },
  );
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'rate-room', 'Rate Room', [alice, bob], { isPrivate: false });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const empty = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '   ' },
  });
  assert.equal(empty.status, 400);
  const tooLong = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'x'.repeat(8001) },
  });
  assert.equal(tooLong.status, 413);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const posted = await request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie: aliceSession.cookie,
      body: { body: `message ${attempt}` },
    });
    assert.equal(posted.status, 201);
  }
  const limited = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'one too many' },
  });
  assert.equal(limited.status, 429);
  assert.equal((limited.body as { code?: string }).code, 'rate_limited');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);

  const bobPosted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: 'bob is unaffected' },
  });
  assert.equal(bobPosted.status, 201);

  clock += 10_001;
  const recovered = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'after the window' },
  });
  assert.equal(recovered.status, 201);
});

test('F-16 WebSocket frame budget, error suppression, frame cap and connection cap hold', async (t) => {
  const context = await createTestApp({
    wsLimits: {
      maxFrameBytes: 1024,
      maxConnectionsPerUser: 10,
      framesPerSecond: 0,
      frameBurst: 5,
      errorReplies: 2,
      errorWindowMs: 60_000,
    },
  });
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'ws-room', 'WS Room', [alice]);
  const session = await login(context, 'alice');

  const socket = await connectSocket(context, session.cookie);
  await subscribe(socket, room.id);
  const errors: string[] = [];
  socket.on('message', (data) => {
    const event = JSON.parse(String(data)) as { type?: string; detail?: string };
    if (event.type === 'error' && event.detail) errors.push(event.detail);
  });
  const closed = waitForClose(socket);
  for (let index = 0; index < 10; index += 1) {
    socket.send(JSON.stringify({ type: 'subscribe', roomId: 'not-a-room' }));
  }
  const close = await closed;
  assert.equal(close.code, 1008);
  assert.ok(errors.length <= 2, `expected at most 2 error frames, got ${errors.length}`);
  assert.ok(errors.length >= 1, 'the first invalid frames still explain the refusal');

  const large = await connectSocket(context, session.cookie);
  const largeClosed = waitForClose(large);
  large.send('x'.repeat(2048));
  const largeClose = await largeClosed;
  assert.equal(largeClose.code, 1009);

  const cap = await createTestApp({
    wsLimits: {
      maxFrameBytes: 64 * 1024,
      maxConnectionsPerUser: 2,
      framesPerSecond: 5,
      frameBurst: 100,
      errorReplies: 5,
      errorWindowMs: 10_000,
    },
  });
  t.after(() => destroyTestApp(cap));
  const bob = await makeUser(cap, 'bob');
  makeRoom(cap, 'cap-room', 'Cap Room', [bob]);
  const bobSession = await login(cap, 'bob');
  const first = await connectSocket(cap, bobSession.cookie);
  const second = await connectSocket(cap, bobSession.cookie);
  assert.equal(await handshakeStatus(cap, bobSession.cookie), 429);
  await closeSocket(first);
  let accepted = 0;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    accepted = await handshakeStatus(cap, bobSession.cookie);
    if (accepted === 101) break;
    await delay(25);
  }
  assert.equal(accepted, 101, 'a slot frees after a socket closes');
  await closeSocket(second);
});

test('F-17 a self password change rotates the current session and signs out the others', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'alice');
  const first = await login(context, 'alice');
  const second = await login(context, 'alice');

  const changed = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: TEST_PASSWORD, newPassword: 'another-password-456' },
  });
  assert.equal(changed.status, 200);
  assert.equal((changed.body as { sessionsRevoked: number }).sessionsRevoked, 1);
  const newCookie = sessionCookieFrom(changed.headers);
  assert.ok(newCookie.length > 0);
  assert.notEqual(newCookie, first.cookie, 'the current cookie must rotate');

  assert.equal((await request(context, '/api/me', { cookie: first.cookie })).status, 401);
  assert.equal((await request(context, '/api/me', { cookie: second.cookie })).status, 401);
  assert.equal((await request(context, '/api/me', { cookie: newCookie })).status, 200);

  const sessions = await request(context, '/api/sessions', { cookie: newCookie });
  assert.equal(sessions.status, 200);
  const listed = (sessions.body as { sessions: Array<{ current: boolean }> }).sessions;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.current, true);

  assert.equal(
    (
      await request(context, '/api/auth/login', {
        method: 'POST',
        body: { username: 'alice', password: TEST_PASSWORD },
      })
    ).status,
    401,
  );
  assert.equal((await login(context, 'alice', 'another-password-456')).user.username, 'alice');
});

test('F-21 public health and member AI status do not expose internals', async (t) => {
  const context = await createTestApp({
    ai: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'internal-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:8188',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  await makeUser(context, 'alice');
  const adminSession = await login(context, 'root');
  const memberSession = await login(context, 'alice');

  const publicHealth = await request(context, '/api/health');
  assert.equal(publicHealth.status, 200);
  const publicBody = publicHealth.body as Record<string, unknown>;
  assert.equal(publicBody.ok, true);
  for (const field of ['instanceId', 'startedAt', 'pid', 'restartMode']) {
    assert.equal(field in publicBody, false, `public health must not include ${field}`);
  }
  const adminHealth = await request(context, '/api/admin/health', { cookie: adminSession.cookie });
  assert.equal(adminHealth.status, 200);
  assert.equal(typeof (adminHealth.body as { instanceId?: string }).instanceId, 'string');
  assert.equal(
    (await request(context, '/api/admin/health', { cookie: memberSession.cookie })).status,
    403,
  );

  const memberStatus = await request(context, '/api/ai/status', { cookie: memberSession.cookie });
  assert.equal(memberStatus.status, 200);
  const status = (memberStatus.body as {
    status: {
      enabled: boolean;
      model: string;
      baseUrl?: string;
      imageBaseUrl?: string;
      searchEnabled: boolean;
      engine: { reachable: boolean; models?: string[] };
    };
  }).status;
  assert.equal(status.enabled, false);
  assert.equal(status.model, 'internal-model');
  assert.equal(status.baseUrl, undefined);
  assert.equal(status.imageBaseUrl, undefined);
  assert.equal(status.engine.models, undefined);
  assert.equal(typeof status.engine.reachable, 'boolean');
  assert.equal(typeof status.searchEnabled, 'boolean');

  const adminStatus = await request(context, '/api/admin/ai/status', {
    cookie: adminSession.cookie,
  });
  assert.equal(adminStatus.status, 200);
  const full = (adminStatus.body as {
    status: { baseUrl: string; imageBaseUrl: string; engine: { models: string[] } };
  }).status;
  assert.equal(full.baseUrl, 'http://127.0.0.1:1/v1');
  assert.equal(full.imageBaseUrl, 'http://127.0.0.1:8188');
  assert.ok(Array.isArray(full.engine.models));
  assert.equal(
    (
      await request(context, '/api/admin/ai/status', {
        cookie: memberSession.cookie,
      })
    ).status,
    403,
  );
});
