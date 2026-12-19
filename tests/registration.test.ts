import assert from 'node:assert/strict';
import test from 'node:test';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  waitForEvent,
  TEST_PASSWORD,
  type TestContext,
} from './helpers.js';
import { findUserForLogin } from '../src/server/store.js';
import { emailIntegrityProblem } from '../src/shared/email.js';

const REG_PASSWORD = 'a-long-registration-passphrase';

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    displayName: 'New Person',
    username: 'newperson',
    email: 'new.person@example.com',
    password: REG_PASSWORD,
    ...overrides,
  };
}

function setCookies(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof extended.getSetCookie === 'function') return extended.getSetCookie();
  const value = headers.get('set-cookie');
  return value ? [value] : [];
}

async function register(context: TestContext, overrides: Record<string, unknown> = {}) {
  return request(context, '/api/registration', {
    method: 'POST',
    body: payload(overrides),
  });
}

async function openRegistrations(context: TestContext, cookie: string): Promise<void> {
  const response = await request(context, '/api/admin/registrations/settings', {
    method: 'PATCH',
    cookie,
    body: { enabled: true },
  });
  assert.equal(response.status, 200);
}

async function registrationAdmin(context: TestContext): Promise<string> {
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  assert.ok(admin);
  const session = await login(context, 'admin');
  return session.cookie;
}

test('registration is off by default, admin-only to switch on, and absent from users', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await makeUser(context, 'member');
  const member = await login(context, 'member');
  const admin = findUserForLogin(context.app.db, 'admin');
  assert.ok(admin);

  const status = await request(context, '/api/registration/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { enabled: false });

  const disabled = await fetch(`${context.baseUrl}/register`, { redirect: 'manual' });
  assert.equal(disabled.status, 303);
  assert.equal(disabled.headers.get('location'), '/login');

  const closed = await register(context);
  assert.equal(closed.status, 403);
  assert.equal((closed.body as { code: string }).code, 'registration_closed');
  assert.equal(setCookies(closed.headers).length, 0);

  assert.equal((await request(context, '/api/admin/registrations')).status, 401);
  assert.equal(
    (await request(context, '/api/admin/registrations', { cookie: member.cookie })).status,
    403,
  );
  assert.equal(
    (
      await request(context, '/api/admin/registrations/settings', {
        method: 'PATCH',
        cookie: member.cookie,
        body: { enabled: true },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request(context, '/api/admin/registrations/settings', {
        method: 'PATCH',
        cookie: adminCookie,
        body: { enabled: 'yes' },
      })
    ).status,
    400,
  );

  await openRegistrations(context, adminCookie);
  assert.deepEqual((await request(context, '/api/registration/status')).body, { enabled: true });
  assert.equal(
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).status,
    200,
  );
  const page = await fetch(`${context.baseUrl}/register`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="register-form"/);
  assert.match(html, /We check only that this looks like a single email address/);
  assert.match(html, /<a class="setup-brand" href="\/login"/);
  assert.match(html, /id="register-cancel" href="\/login">Cancel<\/a>/);
  assert.equal((await request(context, '/api/registration/status')).status, 200);

  const users = await request(context, '/api/users', { cookie: member.cookie });
  assert.equal(users.status, 200);
  assert.equal((users.body as { users: unknown[] }).users.length, 1);
});

test('the agent username is reserved and a legacy pending request cannot claim it', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  const reserved = await register(context, { username: 'INUMIO' });
  assert.equal(reserved.status, 400);
  const reservedBody = reserved.body as { code?: string; fields?: Record<string, string> };
  assert.equal(reservedBody.code, 'registration_invalid');
  assert.match(reservedBody.fields?.username ?? '', /reserved for the workspace assistant/);

  // A request queued before the reservation still cannot turn the handle into a person.
  const id = 'legacy-inumio-pending';
  context.app.db
    .prepare(
      `INSERT INTO registrations
         (id, username, username_lower, display_name, email, password_hash, status, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'pending', ?)`,
    )
    .run(id, 'inumio', 'inumio', 'Legacy Inumio', 'legacy-hash', new Date().toISOString());
  const approved = await request(context, `/api/admin/registrations/${id}/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { decision: 'approve' },
  });
  assert.equal(approved.status, 409);
  assert.equal((approved.body as { code?: string }).code, 'username_reserved');
  assert.equal(findUserForLogin(context.app.db, 'inumio'), undefined);
});

test('a pending registration has no account, cannot sign in, and cannot use its codes', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  const created = await register(context);
  assert.equal(created.status, 201);
  const body = created.body as { status: string; recoveryCodes: string[] };
  assert.equal(body.status, 'pending');
  assert.equal(body.recoveryCodes.length, 10);
  assert.equal(setCookies(created.headers).length, 0);
  assert.equal(created.headers.get('cache-control'), 'no-store');

  assert.equal(findUserForLogin(context.app.db, 'newperson'), undefined);
  const stored = context.app.db
    .prepare("SELECT username, email, password_hash, status FROM registrations WHERE username_lower = 'newperson'")
    .get() as { username: string; email: string; password_hash: string; status: string };
  assert.equal(stored.status, 'pending');
  assert.equal(stored.email, 'new.person@example.com');
  assert.match(stored.password_hash, /^\$argon2id\$/);
  assert.ok(!stored.password_hash.includes(REG_PASSWORD));
  const plaintext = context.app.db
    .prepare('SELECT * FROM registration_recovery_codes')
    .all() as Array<Record<string, unknown>>;
  assert.equal(plaintext.length, 10);
  assert.ok(body.recoveryCodes.every((code) => !JSON.stringify(plaintext).includes(code)));

  const loginPending = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'NEWPERSON', password: REG_PASSWORD },
  });
  assert.equal(loginPending.status, 403);
  assert.equal((loginPending.body as { code: string }).code, 'registration_pending');
  assert.equal(setCookies(loginPending.headers).length, 0);

  const wrong = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'newperson', password: 'not-the-password' },
  });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, { error: 'invalid username or password' });

  const recovery = await request(context, '/api/auth/recover', {
    method: 'POST',
    body: { username: 'newperson', code: body.recoveryCodes[0], newPassword: 'another-new-password-123' },
  });
  assert.equal(recovery.status, 401);

  const duplicate = await register(context, { username: 'NewPerson' });
  assert.equal(duplicate.status, 409);
  assert.equal((duplicate.body as { code: string }).code, 'username_unavailable');

  const createUser = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      username: 'newperson',
      displayName: 'Someone Else',
      password: 'a-long-admin-made-password',
    },
  });
  assert.equal(createUser.status, 409);

  const queue = await request(context, '/api/admin/registrations', { cookie: adminCookie });
  assert.equal(queue.status, 200);
  const state = queue.body as {
    pending: Array<Record<string, unknown>>;
    pendingCount: number;
    enabled: boolean;
  };
  assert.equal(state.pendingCount, 1);
  assert.equal(state.enabled, true);
  assert.equal(state.pending[0]?.username, 'newperson');
  assert.equal('email' in (state.pending[0] ?? {}), false);
  assert.equal(JSON.stringify(state).includes('new.person@example.com'), false);
});

test('approval creates the account and transfers codes; closing registration leaves the queue usable', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);
  const made = await register(context);
  assert.equal(made.status, 201);
  const codes = (made.body as { recoveryCodes: string[] }).recoveryCodes;
  const pending = (
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).body as {
      pending: Array<{ id: string }>;
    }
  ).pending[0];
  assert.ok(pending);

  // Turning the public switch off does not decide or hide existing work.
  const closed = await request(context, '/api/admin/registrations/settings', {
    method: 'PATCH',
    cookie: adminCookie,
    body: { enabled: false },
  });
  assert.equal(closed.status, 200);
  assert.equal((await register(context, { username: 'another' })).status, 403);
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${pending.id}/decision`, {
        method: 'POST',
        body: { decision: 'approve' },
      })
    ).status,
    401,
  );
  await makeUser(context, 'ordinary');
  const memberLogin = await login(context, 'ordinary');
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${pending.id}/decision`, {
        method: 'POST',
        cookie: memberLogin.cookie,
        body: { decision: 'approve' },
      })
    ).status,
    403,
  );

  const approved = await request(context, `/api/admin/registrations/${pending.id}/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { decision: 'approve' },
  });
  assert.equal(approved.status, 200);
  const user = findUserForLogin(context.app.db, 'newperson');
  assert.ok(user);
  assert.equal(user.role, 'member');
  assert.equal(user.email, 'new.person@example.com');
  const codesStored = Number(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').get(user.id) as {
      n: number;
    }).n,
  );
  assert.equal(codesStored, 10);
  const decided = context.app.db
    .prepare('SELECT email, password_hash, user_id FROM registrations WHERE id = ?')
    .get(pending.id) as { email: string | null; password_hash: string | null; user_id: string };
  assert.equal(decided.email, null);
  assert.equal(decided.password_hash, null);
  assert.equal(decided.user_id, user.id);
  assert.equal(
    Number(
      (context.app.db.prepare('SELECT COUNT(*) AS n FROM registration_recovery_codes').get() as {
        n: number;
      }).n,
    ),
    0,
  );

  const loginNow = await login(context, 'newperson', REG_PASSWORD);
  assert.equal(loginNow.user.username, 'newperson');
  assert.equal(loginNow.recoveryCodesRemaining, 10);
  // Approval must not auto-join a public channel: the first landing is the Directory,
  // where the new account picks a channel itself.
  const freshRooms = await request(context, '/api/rooms', { cookie: loginNow.cookie });
  assert.equal(
    (freshRooms.body as { rooms: Array<{ joined: boolean }> }).rooms.some((room) => room.joined),
    false,
  );
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${pending.id}/decision`, {
        method: 'POST',
        cookie: adminCookie,
        body: { decision: 'approve' },
      })
    ).status,
    409,
  );

  const newPassword = 'recovered-password-after-approval';
  const recovered = await request(context, '/api/auth/recover', {
    method: 'POST',
    body: { username: 'newperson', code: codes[0], newPassword },
  });
  assert.equal(recovered.status, 200);
  assert.equal((recovered.body as { recoveryCodesRemaining: number }).recoveryCodesRemaining, 9);
  assert.equal(setCookies(recovered.headers).length, 1);

  const removed = await request(context, `/api/admin/users/${user.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);
  const deleted = context.app.db
    .prepare('SELECT email, deleted_at FROM users WHERE id = ?')
    .get(user.id) as { email: string | null; deleted_at: string };
  assert.equal(deleted.email, null);
  assert.ok(deleted.deleted_at);
});

test('deleting an approved account releases its username for registration and admin reuse', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  assert.equal((await register(context, { username: 'recycled' })).status, 201);
  const pending = (
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).body as {
      pending: Array<{ id: string; username: string }>;
    }
  ).pending.find((entry) => entry.username === 'recycled');
  assert.ok(pending);
  const approved = await request(context, `/api/admin/registrations/${pending.id}/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { decision: 'approve' },
  });
  assert.equal(approved.status, 200);
  const first = findUserForLogin(context.app.db, 'recycled');
  assert.ok(first);

  const removed = await request(context, `/api/admin/users/${first.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);

  // The old approved record no longer reserves the name; a new registration can use it.
  assert.equal(
    (await register(context, { username: 'recycled', displayName: 'Second Person' })).status,
    201,
  );
  const next = (
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).body as {
      pending: Array<{ id: string; username: string }>;
    }
  ).pending.find((entry) => entry.username === 'recycled');
  assert.ok(next);
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${next.id}/decision`, {
        method: 'POST',
        cookie: adminCookie,
        body: { decision: 'approve' },
      })
    ).status,
    200,
  );
  const second = findUserForLogin(context.app.db, 'recycled');
  assert.ok(second);
  assert.notEqual(second.id, first.id);

  // Deleting the replacement releases the name again, including for an admin-created user.
  assert.equal(
    (
      await request(context, `/api/admin/users/${second.id}`, {
        method: 'DELETE',
        cookie: adminCookie,
      })
    ).status,
    200,
  );
  const madeByAdmin = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      username: 'recycled',
      displayName: 'Admin Made',
      password: 'long-password-check-987',
    },
  });
  assert.equal(madeByAdmin.status, 201);
  assert.notEqual((madeByAdmin.body as { user: { id: string } }).user.id, second.id);
  const tombstones = context.app.db
    .prepare(
      "SELECT COUNT(*) AS n FROM users WHERE username_lower = 'recycled' AND deleted_at IS NOT NULL",
    )
    .get() as { n: number };
  assert.equal(Number(tombstones.n), 2, 'both deleted owners keep their history tombstones');
});

test('decline leaves no account and reserves the name until an admin releases it', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);
  const made = await register(context, { username: 'declinedperson' });
  assert.equal(made.status, 201);
  const codes = (made.body as { recoveryCodes: string[] }).recoveryCodes;
  const queue = (
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).body as {
      pending: Array<{ id: string }>;
    }
  ).pending[0];
  assert.ok(queue);

  const declined = await request(context, `/api/admin/registrations/${queue.id}/decision`, {
    method: 'POST',
    cookie: adminCookie,
    body: { decision: 'decline' },
  });
  assert.equal(declined.status, 200);
  const state = declined.body as {
    pendingCount: number;
    declined: Array<{ id: string; username: string }>;
  };
  assert.equal(state.pendingCount, 0);
  assert.equal(state.declined[0]?.username, 'declinedperson');
  assert.equal(findUserForLogin(context.app.db, 'declinedperson'), undefined);
  const row = context.app.db
    .prepare('SELECT email, password_hash, status FROM registrations WHERE username_lower = ?')
    .get('declinedperson') as {
    email: string | null;
    password_hash: string | null;
    status: string;
  };
  assert.equal(row.email, null);
  assert.equal(row.password_hash, null);
  assert.equal(row.status, 'declined');

  const wrong = await request(context, '/api/auth/login', {
    method: 'POST',
    body: { username: 'declinedperson', password: REG_PASSWORD },
  });
  assert.equal(wrong.status, 401);
  assert.equal(
    (
      await request(context, '/api/auth/recover', {
        method: 'POST',
        body: { username: 'declinedperson', code: codes[0], newPassword: 'another-new-password-123' },
      })
    ).status,
    401,
  );
  assert.equal((await register(context, { username: 'declinedperson' })).status, 409);
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${queue.id}/decision`, {
        method: 'POST',
        cookie: adminCookie,
        body: { decision: 'approve' },
      })
    ).status,
    409,
  );

  const released = await request(context, `/api/admin/registrations/${queue.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(released.status, 200);
  assert.equal((await register(context, { username: 'declinedperson' })).status, 201);
});

test('optional email is integrity-checked without DNS, and stored without being exposed', async (t) => {
  const context = await createTestApp({
    registrationRateLimit: { limit: 100, windowMs: 10 * 60 * 1000 },
  });
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  const invalid = [
    'not-an-email',
    'a@',
    'a@b',
    'a b@example.com',
    'Name <a@example.com>',
    'a@example.com\r\nBcc: x@example.com',
    'a,b@example.com',
    '"a b"@example.com',
    'a@-example.com',
    'a@example..com',
    'tést@example.com',
    `${'a'.repeat(65)}@example.com`,
  ];
  for (const [index, email] of invalid.entries()) {
    const response = await register(context, {
      username: `invalid${index}`,
      email,
    });
    assert.equal(response.status, 400, email);
    assert.ok((response.body as { fields?: Record<string, string> }).fields?.email, email);
  }
  const noEmail = await register(context, {
    username: 'withoutemail',
    displayName: 'No Email',
    email: '',
  });
  assert.equal(noEmail.status, 201);
  assert.equal(
    (
      context.app.db
        .prepare("SELECT email FROM registrations WHERE username_lower = 'withoutemail'")
        .get() as { email: string | null }
    ).email,
    null,
  );

  const accepted = await register(context, {
    username: 'withmail',
    displayName: 'With Mail',
    email: '  A.User+tag@Example.COM  ',
  });
  assert.equal(accepted.status, 201);
  assert.equal(
    (
      context.app.db
        .prepare("SELECT email FROM registrations WHERE username_lower = 'withmail'")
        .get() as { email: string }
    ).email,
    'A.User+tag@Example.COM',
  );
  const unresolvable = await register(context, {
    username: 'unresolvable',
    displayName: 'Unresolvable',
    email: 'person@definitely-does-not-exist.invalid',
  });
  assert.equal(unresolvable.status, 201);

  const state = await request(context, '/api/admin/registrations', { cookie: adminCookie });
  assert.equal(state.status, 200);
  assert.equal(JSON.stringify(state.body).includes('A.User+tag@Example.COM'), false);
  assert.equal(JSON.stringify(state.body).includes('definitely-does-not-exist'), false);

  assert.equal(emailIntegrityProblem('person@example.com'), null);
  assert.ok(emailIntegrityProblem('a@b'));
});

test('outstanding and hourly limits are enforced and encoded as retryable refusals', async (t) => {
  const context = await createTestApp({ registrationMaxPending: 1, registrationMaxPerHour: 30 });
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  assert.equal((await register(context, { username: 'firstpending' })).status, 201);
  const full = await register(context, { username: 'secondpending' });
  assert.equal(full.status, 503);
  assert.equal((full.body as { code: string }).code, 'registration_full');
  const pending = (
    (await request(context, '/api/admin/registrations', { cookie: adminCookie })).body as {
      pending: Array<{ id: string }>;
    }
  ).pending[0];
  assert.ok(pending);
  assert.equal(
    (
      await request(context, `/api/admin/registrations/${pending.id}/decision`, {
        method: 'POST',
        cookie: adminCookie,
        body: { decision: 'decline' },
      })
    ).status,
    200,
  );
  assert.equal((await register(context, { username: 'afterdecline' })).status, 201);

  const hourly = await createTestApp({ registrationMaxPerHour: 1 });
  t.after(() => destroyTestApp(hourly));
  const hourlyAdmin = await registrationAdmin(hourly);
  await openRegistrations(hourly, hourlyAdmin);
  assert.equal((await register(hourly, { username: 'hourone' })).status, 201);
  const blocked = await register(hourly, { username: 'hourtwo' });
  assert.equal(blocked.status, 429);
  assert.equal((blocked.body as { code: string }).code, 'registration_window_full');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('new pending work is announced only to live administrator sockets', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);
  await makeUser(context, 'ordinary');
  const member = await login(context, 'ordinary');
  const adminSocket = await connectSocket(context, adminCookie);
  const memberSocket = await connectSocket(context, member.cookie);
  t.after(() => {
    adminSocket.close();
    memberSocket.close();
  });

  const adminEvent = waitForEvent(
    adminSocket,
    (event) => event.type === 'registrations_changed',
  );
  const memberEvent = waitForEvent(
    memberSocket,
    (event) => event.type === 'registrations_changed',
    350,
  );
  assert.equal((await register(context, { username: 'socketperson' })).status, 201);
  const event = await adminEvent;
  assert.equal(event.pendingRegistrations, 1);
  assert.equal(event.registrationEnabled, true);
  await assert.rejects(memberEvent);

  const adminMe = await request(context, '/api/me', { cookie: adminCookie });
  assert.equal((adminMe.body as { pendingRegistrations?: number }).pendingRegistrations, 1);
  const memberMe = await request(context, '/api/me', { cookie: member.cookie });
  assert.equal('pendingRegistrations' in (memberMe.body as object), false);
});

test('simultaneous submissions are bounded before password derivation', async (t) => {
  const context = await createTestApp({
    registrationMaxHashJobs: 1,
    registrationRateLimit: { limit: 100, windowMs: 10 * 60 * 1000 },
  });
  t.after(() => destroyTestApp(context));
  const adminCookie = await registrationAdmin(context);
  await openRegistrations(context, adminCookie);

  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      register(context, {
        username: `simultaneous${index}`,
        displayName: `Simultaneous ${index}`,
        email: '',
      }),
    ),
  );
  const accepted = responses.filter((response) => response.status === 201);
  const busy = responses.filter(
    (response) =>
      response.status === 429 &&
      (response.body as { code: string }).code === 'registration_busy',
  );
  assert.ok(accepted.length >= 1, 'one submission should be accepted');
  assert.ok(busy.length >= 1, 'excess concurrent password derivations must be refused');
  assert.ok(accepted.length + busy.length === responses.length);
  const pending = context.app.db
    .prepare("SELECT COUNT(*) AS n FROM registrations WHERE status = 'pending'")
    .get() as { n: number };
  assert.equal(Number(pending.n), accepted.length);
});
