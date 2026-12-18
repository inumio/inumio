import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
} from './helpers.js';

test('admin restart is gated, accepted once, and unavailable without a handler', async (t) => {
  let restarts = 0;
  const context = await createTestApp({}, { onRestart: () => { restarts += 1; } });
  const admin = await makeUser(context, 'alice', { role: 'admin' });
  const member = await makeUser(context, 'bob');
  const adminSession = await login(context, 'alice');
  const memberSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));
  assert.equal(admin.role, 'admin');
  assert.equal(member.role, 'member');

  const publicHealth = await request(context, '/api/health');
  assert.equal(publicHealth.status, 200);
  const publicBody = publicHealth.body as Record<string, unknown>;
  assert.equal(publicBody.ok, true);
  assert.equal(typeof publicBody.version, 'string');
  for (const field of ['instanceId', 'startedAt', 'pid', 'restartMode']) {
    assert.equal(field in publicBody, false, `public health must not expose ${field}`);
  }
  const health = await request(context, '/api/admin/health', { cookie: adminSession.cookie });
  assert.equal(health.status, 200);
  const healthBody = health.body as {
    ok: boolean;
    instanceId?: string;
    version?: string;
    startedAt?: string;
    pid?: number;
    restartMode?: string;
  };
  assert.equal(healthBody.ok, true);
  assert.equal(typeof healthBody.instanceId, 'string');
  assert.equal(typeof healthBody.version, 'string');
  assert.equal(typeof healthBody.startedAt, 'string');
  assert.equal(healthBody.pid, process.pid);
  assert.equal(healthBody.restartMode, 'spawn');
  assert.equal(
    (await request(context, '/api/admin/health', { cookie: memberSession.cookie })).status,
    403,
  );

  const denied = await request(context, '/api/admin/restart', {
    method: 'POST',
    cookie: memberSession.cookie,
  });
  assert.equal(denied.status, 403);
  assert.equal(restarts, 0, 'a member must not trigger a restart');

  const anonymous = await request(context, '/api/admin/restart', { method: 'POST' });
  assert.equal(anonymous.status, 401);

  const accepted = await request(context, '/api/admin/restart', {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(accepted.status, 202);
  const acceptedBody = accepted.body as {
    restarting?: boolean;
    mode?: string;
    instanceId?: string;
  };
  assert.equal(acceptedBody.restarting, true);
  assert.equal(acceptedBody.mode, 'spawn');
  assert.equal(acceptedBody.instanceId, healthBody.instanceId);

  for (let i = 0; i < 40 && restarts === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(restarts, 1, 'the restart handler runs after the response flushes');

  const duplicate = await request(context, '/api/admin/restart', {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(duplicate.status, 409);

  const plain = await createTestApp();
  const plainAdmin = await makeUser(plain, 'carol', { role: 'admin' });
  const plainSession = await login(plain, 'carol');
  t.after(() => destroyTestApp(plain));
  assert.equal(plainAdmin.role, 'admin');
  const unavailable = await request(plain, '/api/admin/restart', {
    method: 'POST',
    cookie: plainSession.cookie,
  });
  assert.equal(unavailable.status, 501);

  // The app reports the configured mode; the entry point owns the actual exit/spawn.
  const exitContext = await createTestApp({ restartMode: 'exit' }, { onRestart: () => {} });
  const exitAdmin = await makeUser(exitContext, 'dana', { role: 'admin' });
  const exitSession = await login(exitContext, 'dana');
  t.after(() => destroyTestApp(exitContext));
  assert.equal(exitAdmin.role, 'admin');
  const exitHealth = await request(exitContext, '/api/admin/health', {
    cookie: exitSession.cookie,
  });
  assert.equal((exitHealth.body as { restartMode?: string }).restartMode, 'exit');
  const exitAccepted = await request(exitContext, '/api/admin/restart', {
    method: 'POST',
    cookie: exitSession.cookie,
  });
  assert.equal(exitAccepted.status, 202);
  assert.equal((exitAccepted.body as { mode?: string }).mode, 'exit');
});
