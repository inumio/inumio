import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  TEST_PASSWORD,
} from './helpers.js';

test('R1: password login issues an HttpOnly session cookie and logout revokes it', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'alice', { role: 'admin', displayName: 'Alice' });

  const wrong = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'not-the-password' },
  });
  assert.equal(wrong.status, 401);

  const session = await login(context, 'alice');
  assert.match(session.cookie, /^inumio_session=/);
  assert.match(session.setCookie, /HttpOnly/i);
  assert.match(session.setCookie, /SameSite=Lax/i);
  assert.match(session.setCookie, /Path=\//i);
  assert.match(session.setCookie, /Max-Age=\d+/i);
  assert.equal(session.user.displayName, 'Alice');

  const me = await request(context, '/api/me', { cookie: session.cookie });
  assert.equal(me.status, 200);
  assert.equal((me.body as { user: { username: string } }).user.username, 'alice');

  const anonymous = await request(context, '/api/me');
  assert.equal(anonymous.status, 401);

  const logout = await request(context, '/api/auth/logout', {
    method: 'POST',
    cookie: session.cookie,
  });
  assert.equal(logout.status, 200);
  const cleared = logout.headers.get('set-cookie') ?? '';
  assert.match(cleared, /Max-Age=0/i);

  const afterLogout = await request(context, '/api/me', { cookie: session.cookie });
  assert.equal(afterLogout.status, 401);
});

test('login rejects bad input, bad content type and cross-origin POSTs', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'bob');

  const missing = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'bob' },
  });
  assert.equal(missing.status, 400);

  const wrongType = await fetch(`${context.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ username: 'bob', password: TEST_PASSWORD }),
  });
  assert.equal(wrongType.status, 415);

  const invalidJson = await fetch(`${context.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(invalidJson.status, 400);

  const crossOrigin = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'bob', password: TEST_PASSWORD },
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);
});
