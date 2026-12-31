import assert from 'node:assert/strict';
import test from 'node:test';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  TEST_PASSWORD,
} from './helpers.js';
import { passwordProblems } from '../src/shared/password.js';
import { hashRecoveryCode } from '../src/server/recovery-code.js';

function cookieFrom(headers: Headers): string {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  const setCookie = extended.getSetCookie?.()[0] ?? headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

interface SecurityBody {
  mustChangePassword?: boolean;
  recoveryCodesRemaining?: number;
  code?: string;
  codes?: string[];
  sessionsRevoked?: number;
  recoveryCodesCleared?: number;
  user?: { id: string; mustChangePassword?: boolean };
}

test('password policy is length-first, rejects identity/common values and a repeated character', () => {
  assert.deepEqual(passwordProblems('a-long-enough-passphrase'), []);
  assert.deepEqual(passwordProblems('v7Qp2LmX9a'), [], 'ten characters is accepted');
  assert.match(passwordProblems('v7Qp2LmX9')[0] ?? '', /at least 10/);
  assert.match(passwordProblems('short')[0] ?? '', /at least 10/);
  assert.match(passwordProblems('a'.repeat(201))[0] ?? '', /at most 200/);
  assert.match(passwordProblems('aaaaaaaaaaaa')[0] ?? '', /repeated/);
  assert.match(passwordProblems('password1234')[0] ?? '', /too common/);
  assert.match(passwordProblems('alice', { username: 'alice' })[0] ?? '', /at least 10|username/);
  assert.match(
    passwordProblems('alicealicealice', { username: 'alice' })[0] ?? '',
    /username/,
  );
});

test('a user changes their own password, keeps this session and ends the others', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'alice', { displayName: 'Alice' });
  const first = await login(context, 'alice');
  const second = await login(context, 'alice');
  const secondSocket = await connectSocket(context, second.cookie);
  const socketClosed = new Promise<number>((resolve) => {
    secondSocket.once('close', (code: number) => resolve(code));
  });
  t.after(() => destroyTestApp(context));

  const weak = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: TEST_PASSWORD, newPassword: 'password1234' },
  });
  assert.equal(weak.status, 400);
  assert.match((weak.body as { error: string }).error, /too common/);

  const wrong = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: 'not-the-password', newPassword: 'a-new-passphrase-for-me' },
  });
  assert.equal(wrong.status, 403);

  const same = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD },
  });
  assert.equal(same.status, 400);

  const changed = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: first.cookie,
    body: { currentPassword: TEST_PASSWORD, newPassword: 'a-new-passphrase-for-me' },
  });
  assert.equal(changed.status, 200);
  assert.equal((changed.body as SecurityBody).sessionsRevoked, 1);
  assert.equal((changed.body as SecurityBody).mustChangePassword, false);
  assert.equal(await socketClosed, 4001, 'the other session socket is closed');
  const rotatedCookie = cookieFrom(changed.headers);
  assert.ok(rotatedCookie.length > 0);
  assert.notEqual(rotatedCookie, first.cookie, 'the current session cookie rotates');

  const firstOld = await request(context, '/api/me', { cookie: first.cookie });
  assert.equal(firstOld.status, 401);
  const firstStillIn = await request(context, '/api/me', { cookie: rotatedCookie });
  assert.equal(firstStillIn.status, 200);
  const secondOut = await request(context, '/api/me', { cookie: second.cookie });
  assert.equal(secondOut.status, 401);

  const oldLogin = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: TEST_PASSWORD },
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await login(context, 'alice', 'a-new-passphrase-for-me');
  assert.equal(newLogin.mustChangePassword, false);
  secondSocket.terminate();
});

test('an admin reset forces a new password, ends sessions and burns recovery codes', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const member = await makeUser(context, 'member', { role: 'member', displayName: 'Mia' });
  const adminSession = await login(context, 'admin');
  const memberSession = await login(context, 'member');
  t.after(() => destroyTestApp(context));

  const generated = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: memberSession.cookie,
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(generated.status, 200);
  assert.equal((generated.body as SecurityBody).codes?.length, 10);

  const memberReset = await request(
    context,
    `/api/admin/users/${encodeURIComponent(member.id)}/reset-password`,
    {
      method: 'POST',
      cookie: memberSession.cookie,
      body: { password: 'temporary-password-123' },
    },
  );
  assert.equal(memberReset.status, 403, 'a member cannot reset a password');

  const reset = await request(
    context,
    `/api/admin/users/${encodeURIComponent(member.id)}/reset-password`,
    {
      method: 'POST',
      cookie: adminSession.cookie,
      body: { password: 'temporary-password-123', requirePasswordChange: true },
    },
  );
  assert.equal(reset.status, 200);
  assert.equal((reset.body as SecurityBody).sessionsRevoked, 1);
  assert.equal((reset.body as SecurityBody).recoveryCodesCleared, 10);
  assert.equal((reset.body as SecurityBody).user?.mustChangePassword, true);

  const oldSession = await request(context, '/api/me', { cookie: memberSession.cookie });
  assert.equal(oldSession.status, 401);
  const oldPassword = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'member', password: TEST_PASSWORD },
  });
  assert.equal(oldPassword.status, 401);

  const temporary = await login(context, 'member', 'temporary-password-123');
  assert.equal(temporary.mustChangePassword, true);
  assert.equal(temporary.recoveryCodesRemaining, 0);

  const blocked = await request(context, '/api/rooms', { cookie: temporary.cookie });
  assert.equal(blocked.status, 403);
  assert.equal((blocked.body as SecurityBody).code, 'password_change_required');
  await assert.rejects(
    connectSocket(context, temporary.cookie),
    'a temporary-password session cannot open the live socket',
  );
  const me = await request(context, '/api/me', { cookie: temporary.cookie });
  assert.equal(me.status, 200);
  assert.equal((me.body as SecurityBody).mustChangePassword, true);

  const chosen = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: temporary.cookie,
    body: {
      currentPassword: 'temporary-password-123',
      newPassword: 'chosen-passphrase-987',
    },
  });
  assert.equal(chosen.status, 200);
  assert.equal((chosen.body as SecurityBody).mustChangePassword, false);
  const chosenCookie = cookieFrom(chosen.headers);
  assert.notEqual(chosenCookie, temporary.cookie, 'the forced-change session rotates');
  assert.equal(
    (await request(context, '/api/rooms', { cookie: temporary.cookie })).status,
    401,
  );
  const after = await request(context, '/api/rooms', { cookie: chosenCookie });
  assert.equal(after.status, 200);

  const finalLogin = await login(context, 'member', 'chosen-passphrase-987');
  assert.equal(finalLogin.mustChangePassword, false);

  const selfReset = await request(
    context,
    `/api/admin/users/${encodeURIComponent(admin.id)}/reset-password`,
    {
      method: 'POST',
      cookie: adminSession.cookie,
      body: { password: 'another-temporary-123' },
    },
  );
  assert.equal(selfReset.status, 400);

  const listed = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(listed.status, 200);
  const listedMember = (listed.body as { users: Array<{ id: string; mustChangePassword: boolean; recoveryCodesRemaining: number }> }).users.find(
    (entry) => entry.id === member.id,
  );
  assert.equal(listedMember?.mustChangePassword, false);
  assert.equal(listedMember?.recoveryCodesRemaining, 0);
});

test('admin-created users must change the initial password unless the admin opts out', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'admin', { role: 'admin' });
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const created = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'tempuser',
      displayName: 'Temp User',
      password: 'initial-password-123',
      role: 'member',
    },
  });
  assert.equal(created.status, 201);
  const forced = await login(context, 'tempuser', 'initial-password-123');
  assert.equal(forced.mustChangePassword, true);

  const trusted = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'trusteduser',
      displayName: 'Trusted User',
      password: 'initial-password-456',
      role: 'member',
      requirePasswordChange: false,
    },
  });
  assert.equal(trusted.status, 201);
  const direct = await login(context, 'trusteduser', 'initial-password-456');
  assert.equal(direct.mustChangePassword, false);
  const rooms = await request(context, '/api/rooms', { cookie: direct.cookie });
  assert.equal(rooms.status, 200);
});

test('recovery codes are shown once, stored hashed, single-use and consume only that code', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'alice', { displayName: 'Alice' });
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const wrong = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: session.cookie,
    body: { currentPassword: 'not-the-password' },
  });
  assert.equal(wrong.status, 403);

  const generated = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: session.cookie,
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(generated.status, 200);
  const codes = (generated.body as SecurityBody).codes ?? [];
  assert.equal(codes.length, 10);
  assert.equal((generated.body as SecurityBody).recoveryCodesRemaining, 10);
  for (const code of codes) assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  const stored = context.app.db
    .prepare('SELECT code_hash FROM recovery_codes')
    .all() as Array<{ code_hash: string }>;
  assert.equal(stored.length, 10);
  for (const row of stored) {
    assert.match(row.code_hash, /^[0-9a-f]{64}$/);
    assert.equal(codes.includes(row.code_hash), false, 'plaintext is never stored');
  }

  // Recovery accepts the pasted/lower-case form, not only the displayed one.
  const recovery = await request(context, '/api/auth/recover', {
    method: 'POST',
    body: {
      username: 'alice',
      code: (codes[0] ?? '').toLowerCase().replaceAll('-', ' '),
      newPassword: 'recovered-password-123',
    },
  });
  assert.equal(recovery.status, 200);
  assert.equal((recovery.body as SecurityBody).mustChangePassword, false);
  assert.equal((recovery.body as SecurityBody).recoveryCodesRemaining, 9);
  const recoveryCookie =
    (recovery.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(recoveryCookie, /^inumio_session=/);

  const oldSession = await request(context, '/api/me', { cookie: session.cookie });
  assert.equal(oldSession.status, 401);
  const oldPassword = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: TEST_PASSWORD },
  });
  assert.equal(oldPassword.status, 401);

  const usedRows = context.app.db
    .prepare('SELECT code_hash FROM recovery_codes WHERE used_at IS NOT NULL')
    .all() as Array<{ code_hash: string }>;
  assert.deepEqual(
    usedRows.map((row) => row.code_hash),
    [hashRecoveryCode(codes[0] ?? '')],
    'only the presented code is marked used',
  );
  const unusedAfterFirst = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NULL')
    .get() as { n: number };
  assert.equal(unusedAfterFirst.n, 9, 'the other nine codes stay unused and counted');

  const replay = await request(context, '/api/auth/recover', {
    method: 'POST',
    body: { username: 'alice', code: codes[0] ?? '', newPassword: 'another-password-123' },
  });
  assert.equal(replay.status, 401);

  const another = await request(context, '/api/auth/recover', {
    method: 'POST',
    body: { username: 'alice', code: codes[1] ?? '', newPassword: 'another-password-456' },
  });
  assert.equal(another.status, 200);
  assert.equal((another.body as SecurityBody).recoveryCodesRemaining, 8);
  const recoverySessionAfterSecond = await request(context, '/api/me', {
    cookie: recoveryCookie,
  });
  assert.equal(recoverySessionAfterSecond.status, 401, 'sessions are still revoked');
  const unused = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NULL')
    .get() as { n: number };
  const used = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL')
    .get() as { n: number };
  assert.equal(unused.n, 8, 'the remaining eight codes stay usable');
  assert.equal(used.n, 2, 'each consumed code is kept for audit as used');

  const firstRecoveredLogin = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'recovered-password-123' },
  });
  assert.equal(firstRecoveredLogin.status, 401);
  const loginWithRecovered = await login(context, 'alice', 'another-password-456');
  assert.equal(loginWithRecovered.mustChangePassword, false);
  assert.equal(loginWithRecovered.recoveryCodesRemaining, 8);
});

test('repeated failed logins are throttled and the window recovers', async (t) => {
  let clock = 1_000_000;
  const context = await createTestApp(
    {},
    {
      loginLimit: { limit: 2, windowMs: 60_000 },
      attemptNow: () => clock,
    },
  );
  await makeUser(context, 'bob');
  t.after(() => destroyTestApp(context));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { username: 'bob', password: 'not-the-password' },
    });
    assert.equal(failed.status, 401);
  }
  const throttled = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'bob', password: 'not-the-password' },
  });
  assert.equal(throttled.status, 429);
  assert.match(throttled.headers.get('retry-after') ?? '', /^\d+$/);

  const correctWhileBlocked = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'bob', password: TEST_PASSWORD },
  });
  assert.equal(correctWhileBlocked.status, 429);

  clock += 61_000;
  const recovered = await login(context, 'bob');
  assert.equal(recovered.user.username, 'bob');
});

test('concurrent recovery attempts with one code cannot both win', async (t) => {
  const context = await createTestApp();
  await makeUser(context, 'race', { displayName: 'Race' });
  const session = await login(context, 'race');
  t.after(() => destroyTestApp(context));

  const generated = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: session.cookie,
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(generated.status, 200);
  const code = (generated.body as SecurityBody).codes?.[0] ?? '';

  const firstPassword = 'winning-passphrase-one';
  const secondPassword = 'winning-passphrase-two';
  const [first, second] = await Promise.all([
    request(context, '/api/auth/recover', {
      method: 'POST',
      body: { username: 'race', code, newPassword: firstPassword },
    }),
    request(context, '/api/auth/recover', {
      method: 'POST',
      body: { username: 'race', code, newPassword: secondPassword },
    }),
  ]);
  assert.deepEqual(
    [first.status, second.status].sort((a, b) => a - b),
    [200, 401],
    'exactly one concurrent recovery succeeds',
  );
  const winner = first.status === 200 ? firstPassword : secondPassword;
  const loser = first.status === 200 ? secondPassword : firstPassword;
  const winnerLogin = await login(context, 'race', winner);
  assert.equal(winnerLogin.user.username, 'race');
  const loserLogin = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'race', password: loser },
  });
  assert.equal(loserLogin.status, 401);
  const remaining = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NULL')
    .get() as { n: number };
  assert.equal(remaining.n, 9, 'the losing attempt does not consume another code');
});
