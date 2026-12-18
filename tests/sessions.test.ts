import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
} from './helpers.js';

interface SessionView {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

test('sessions can be listed and revoked without touching another user', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'alice');
  await makeUser(context, 'bob');
  const first = await login(context, 'alice');
  const second = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const listed = await request(context, '/api/sessions', { cookie: first.cookie });
  assert.equal(listed.status, 200);
  const sessions = (listed.body as { sessions: SessionView[] }).sessions;
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((session) => session.current).length, 1);
  const other = sessions.find((session) => !session.current);
  assert.ok(other);

  const bobListed = await request(context, '/api/sessions', { cookie: bobSession.cookie });
  const bobSessions = (bobListed.body as { sessions: SessionView[] }).sessions;
  assert.equal(bobSessions.length, 1);
  const foreign = await request(
    context,
    `/api/sessions/${encodeURIComponent(bobSessions[0]!.id)}`,
    { method: 'DELETE', cookie: first.cookie },
  );
  assert.equal(foreign.status, 404);
  const bobStillIn = await request(context, '/api/me', { cookie: bobSession.cookie });
  assert.equal(bobStillIn.status, 200);

  const revoked = await request(context, `/api/sessions/${encodeURIComponent(other.id)}`, {
    method: 'DELETE',
    cookie: first.cookie,
  });
  assert.equal(revoked.status, 200);

  const secondMe = await request(context, '/api/me', { cookie: second.cookie });
  assert.equal(secondMe.status, 401);
  const firstMe = await request(context, '/api/me', { cookie: first.cookie });
  assert.equal(firstMe.status, 200);

  const after = await request(context, '/api/sessions', { cookie: first.cookie });
  const remaining = (after.body as { sessions: SessionView[] }).sessions;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.current, true);

  const signOut = await request(context, `/api/sessions/${encodeURIComponent(remaining[0]!.id)}`, {
    method: 'DELETE',
    cookie: first.cookie,
  });
  assert.equal(signOut.status, 200);
  assert.match(signOut.headers.get('set-cookie') ?? '', /Max-Age=0/i);
  const afterSignOut = await request(context, '/api/me', { cookie: first.cookie });
  assert.equal(afterSignOut.status, 401);
});
