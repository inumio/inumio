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

test('the Markdown switch is admin-only, defaults on, persists and announces changes', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [admin, alice]);
  const adminSession = await login(context, 'admin');
  const aliceSession = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const denied = await request(context, '/api/admin/chat/markdown', {
    cookie: aliceSession.cookie,
  });
  assert.equal(denied.status, 403);
  const deniedPatch = await request(context, '/api/admin/chat/markdown', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { enabled: false },
  });
  assert.equal(deniedPatch.status, 403);

  const defaults = await request(context, '/api/admin/chat/markdown', {
    cookie: adminSession.cookie,
  });
  assert.deepEqual(defaults.body, { enabled: true });
  const meDefault = await request(context, '/api/me', { cookie: aliceSession.cookie });
  assert.equal((meDefault.body as { markdownEnabled?: boolean }).markdownEnabled, true);

  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(aliceSocket));
  await subscribe(aliceSocket, room.id);
  const changed = waitForEvent(
    aliceSocket,
    (event) => event.type === 'markdown_changed' && event.markdownEnabled === false,
  );
  const off = await request(context, '/api/admin/chat/markdown', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { enabled: false });
  await changed;

  const meOff = await request(context, '/api/me', { cookie: aliceSession.cookie });
  assert.equal((meOff.body as { markdownEnabled?: boolean }).markdownEnabled, false);
  const loginOff = await login(context, 'alice');
  const loginResponse = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'test-password-123' },
  });
  assert.equal(loginResponse.status, 200);
  assert.equal((loginResponse.body as { markdownEnabled?: boolean }).markdownEnabled, false);
  assert.ok(loginOff.cookie);

  const stored = context.app.db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get('chat_markdown') as { value: string } | undefined;
  assert.equal(stored?.value, 'false');

  const bad = await request(context, '/api/admin/chat/markdown', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: 'no' },
  });
  assert.equal(bad.status, 400);
  const method = await request(context, '/api/admin/chat/markdown', {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(method.status, 405);

  const back = await request(context, '/api/admin/chat/markdown', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: true },
  });
  assert.deepEqual(back.body, { enabled: true });
});
