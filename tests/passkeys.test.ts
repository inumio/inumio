import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';
import { armInstanceSetup } from '../src/server/setup.js';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  TEST_PASSWORD,
  type TestContext,
} from './helpers.js';

interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  transports: string[];
}

interface CreationOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  excludeCredentials: Array<{ id: string; type: string }>;
}

interface RequestOptions {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: 'required' | 'preferred';
  allowCredentials?: Array<{ id: string; type: string }>;
}

interface TestAuthenticator {
  credentialId: Buffer;
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
}

function concat(...parts: Buffer[]): Buffer {
  return Buffer.concat(parts);
}

function sha256(value: string | Buffer): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

function cborHead(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const head = Buffer.alloc(3);
    head[0] = (major << 5) | 25;
    head.writeUInt16BE(length, 1);
    return head;
  }
  const head = Buffer.alloc(5);
  head[0] = (major << 5) | 26;
  head.writeUInt32BE(length, 1);
  return head;
}

function cbor(value: unknown): Buffer {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('test CBOR only encodes integers');
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return concat(cborHead(3, bytes.length), bytes);
  }
  if (Buffer.isBuffer(value)) return concat(cborHead(2, value.length), value);
  if (value instanceof Map) {
    const parts: Buffer[] = [];
    for (const [key, item] of value) parts.push(cbor(key), cbor(item));
    return concat(cborHead(5, value.size), ...parts);
  }
  if (Array.isArray(value)) {
    return concat(cborHead(4, value.length), ...value.map(cbor));
  }
  throw new Error('unsupported test CBOR value');
}

function b64url(value: Buffer): string {
  return value.toString('base64url');
}

function generateAuthenticator(): TestAuthenticator {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { credentialId: crypto.randomBytes(16), privateKey, publicKey };
}

function coseKey(publicKey: crypto.KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' }) as {
    x?: string;
    y?: string;
  };
  if (!jwk.x || !jwk.y) throw new Error('P-256 JWK is missing coordinates');
  return cbor(
    new Map<unknown, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x, 'base64url')],
      [-3, Buffer.from(jwk.y, 'base64url')],
    ]),
  );
}

function authenticatorData(options: {
  rpId: string;
  flags: number;
  signCount: number;
  attested?: { credentialId: Buffer; publicKey: crypto.KeyObject; aaguid?: Buffer };
}): Buffer {
  const parts = [
    sha256(options.rpId),
    Buffer.from([options.flags]),
    (() => {
      const counter = Buffer.alloc(4);
      counter.writeUInt32BE(options.signCount, 0);
      return counter;
    })(),
  ];
  if (options.attested) {
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(options.attested.credentialId.length, 0);
    parts.push(
      options.attested.aaguid ?? Buffer.alloc(16),
      idLength,
      options.attested.credentialId,
      coseKey(options.attested.publicKey),
    );
  }
  return concat(...parts);
}

function clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string): Buffer {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), 'utf8');
}

function registrationCredential(
  authenticator: TestAuthenticator,
  options: { challenge: string; origin: string; rpId: string },
): Record<string, unknown> {
  const data = authenticatorData({
    rpId: options.rpId,
    flags: 0x01 | 0x04 | 0x40,
    signCount: 0,
    attested: { credentialId: authenticator.credentialId, publicKey: authenticator.publicKey },
  });
  const attestationObject = cbor(
    new Map<unknown, unknown>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', data],
    ]),
  );
  const client = clientData('webauthn.create', options.challenge, options.origin);
  return {
    id: b64url(authenticator.credentialId),
    rawId: b64url(authenticator.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: b64url(client),
      attestationObject: b64url(attestationObject),
      transports: ['internal'],
    },
  };
}

function assertionCredential(
  authenticator: TestAuthenticator,
  options: {
    challenge: string;
    origin: string;
    rpId: string;
    userId: string;
    signCount: number;
    userHandle?: boolean;
    userHandleOverride?: string;
    userHandleEmpty?: boolean;
    tamperSignature?: boolean;
    flags?: number;
  },
): Record<string, unknown> {
  const data = authenticatorData({
    rpId: options.rpId,
    flags: options.flags ?? 0x01 | 0x04,
    signCount: options.signCount,
  });
  const client = clientData('webauthn.get', options.challenge, options.origin);
  const signature = crypto.sign(
    'sha256',
    concat(data, sha256(client)),
    { key: authenticator.privateKey, dsaEncoding: 'der' },
  );
  if (options.tamperSignature) {
    const last = signature.length - 1;
    signature[last] = (signature[last] ?? 0) ^ 0xff;
  }
  return {
    id: b64url(authenticator.credentialId),
    rawId: b64url(authenticator.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: b64url(client),
      authenticatorData: b64url(data),
      signature: b64url(signature),
      userHandle:
        options.userHandleEmpty
          ? ''
          : options.userHandle === false
          ? null
          : b64url(Buffer.from(options.userHandleOverride ?? options.userId, 'utf8')),
    },
  };
}

async function registerPasskey(
  context: TestContext,
  cookie: string,
  authenticator: TestAuthenticator,
  options: { name?: string; origin?: string } = {},
): Promise<{ passkey: PasskeyInfo; passkeys: PasskeyInfo[] }> {
  const origin = options.origin ?? context.baseUrl;
  const optionsResponse = await request(context, '/api/me/passkeys/options', {
    method: 'POST',
    cookie,
    headers: { Origin: origin },
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(optionsResponse.status, 200);
  const createdOptions = optionsResponse.body as {
    flowId: string;
    options: CreationOptions;
  };
  const created = await request(context, '/api/me/passkeys', {
    method: 'POST',
    cookie,
    headers: { Origin: origin },
    body: {
      flowId: createdOptions.flowId,
      credential: registrationCredential(authenticator, {
        challenge: createdOptions.options.challenge,
        origin,
        rpId: createdOptions.options.rp.id,
      }),
      ...(options.name !== undefined ? { name: options.name } : {}),
    },
  });
  assert.equal(created.status, 201);
  return created.body as { passkey: PasskeyInfo; passkeys: PasskeyInfo[] };
}

async function passkeyLogin(
  context: TestContext,
  authenticator: TestAuthenticator,
  options: {
    username?: string;
    userId: string;
    signCount: number;
    origin?: string;
    credentialOrigin?: string;
    tamperSignature?: boolean;
    userHandle?: boolean;
    userHandleOverride?: string;
    userHandleEmpty?: boolean;
    conditional?: boolean;
    flags?: number;
  },
): Promise<Awaited<ReturnType<typeof request>>> {
  const origin = options.origin ?? context.baseUrl;
  const optionsResponse = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: origin },
    body: options.conditional
      ? { conditional: true }
      : options.username
        ? { username: options.username }
        : {},
  });
  assert.equal(optionsResponse.status, 200);
  const requestOptions = optionsResponse.body as {
    flowId: string;
    options: RequestOptions;
  };
  return request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: origin },
    body: {
      flowId: requestOptions.flowId,
      credential: assertionCredential(authenticator, {
        challenge: requestOptions.options.challenge,
        origin: options.credentialOrigin ?? origin,
        rpId: requestOptions.options.rpId,
        userId: options.userId,
        signCount: options.signCount,
        ...(options.tamperSignature ? { tamperSignature: true } : {}),
        ...(options.userHandle === false ? { userHandle: false } : {}),
        ...(options.userHandleEmpty ? { userHandleEmpty: true } : {}),
        ...(options.userHandleOverride
          ? { userHandleOverride: options.userHandleOverride }
          : {}),
        ...(options.flags !== undefined ? { flags: options.flags } : {}),
      }),
    },
  });
}

test('a registered passkey signs in without changing password login', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const user = await makeUser(context, 'alice', { displayName: 'Alice' });
  const passwordSession = await login(context, 'alice');
  const authenticator = generateAuthenticator();

  const optionsResponse = await request(context, '/api/me/passkeys/options', {
    method: 'POST',
    cookie: passwordSession.cookie,
    headers: { Origin: context.baseUrl },
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(optionsResponse.status, 200);
  const creation = optionsResponse.body as { flowId: string; options: CreationOptions };
  assert.equal(creation.options.rp.id, '127.0.0.1');
  assert.equal(creation.options.user.name, 'alice');
  assert.deepEqual(
    creation.options.excludeCredentials,
    [],
    'a fresh account has no excluded credentials',
  );

  const wrongPassword = await request(context, '/api/me/passkeys/options', {
    method: 'POST',
    cookie: passwordSession.cookie,
    headers: { Origin: context.baseUrl },
    body: { currentPassword: 'not-the-password' },
  });
  assert.equal(wrongPassword.status, 403);

  const anonymousOptions = await request(context, '/api/me/passkeys/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(anonymousOptions.status, 401);

  const created = await request(context, '/api/me/passkeys', {
    method: 'POST',
    cookie: passwordSession.cookie,
    headers: { Origin: context.baseUrl },
    body: {
      flowId: creation.flowId,
      name: 'Laptop',
      credential: registrationCredential(authenticator, {
        challenge: creation.options.challenge,
        origin: context.baseUrl,
        rpId: creation.options.rp.id,
      }),
    },
  });
  assert.equal(created.status, 201);
  const createdBody = created.body as { passkey: PasskeyInfo; passkeys: PasskeyInfo[] };
  assert.equal(createdBody.passkey.name, 'Laptop');
  assert.deepEqual(createdBody.passkey.transports, ['internal']);
  assert.equal(createdBody.passkeys.length, 1);
  assert.equal(createdBody.passkey.lastUsedAt, null);

  const list = await request(context, '/api/me/passkeys', {
    cookie: passwordSession.cookie,
  });
  assert.equal(list.status, 200);
  assert.equal((list.body as { passkeys: PasskeyInfo[] }).passkeys.length, 1);

  // The ordinary username/password path is still exactly the same.
  const passwordAgain = await login(context, 'alice');
  assert.equal(passwordAgain.user.username, 'alice');

  // A discoverable passkey needs no username at all.
  const passkeySession = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
  });
  assert.equal(passkeySession.status, 200);
  const passkeyBody = passkeySession.body as {
    user: { id: string; username: string };
    mustChangePassword: boolean;
  };
  assert.equal(passkeyBody.user.id, user.id);
  assert.equal(passkeyBody.mustChangePassword, false);
  const cookie = (passkeySession.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^inumio_session=/);
  const me = await request(context, '/api/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal((me.body as { user: { username: string } }).user.username, 'alice');

  // A typed username restricts the ceremony to that account's passkeys.
  const typedUsername = await passkeyLogin(context, authenticator, {
    username: 'alice',
    userId: user.id,
    signCount: 2,
  });
  assert.equal(typedUsername.status, 200);

  // Replaying a consumed flow id is refused even with a fresh assertion.
  const reuseOptions = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {},
  });
  assert.equal(reuseOptions.status, 200);
  const reuse = reuseOptions.body as { flowId: string; options: RequestOptions };
  const replayed = await request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      flowId: reuse.flowId,
      credential: assertionCredential(authenticator, {
        challenge: reuse.options.challenge,
        origin: context.baseUrl,
        rpId: reuse.options.rpId,
        userId: user.id,
        signCount: 3,
      }),
    },
  });
  assert.equal(replayed.status, 200);
  const secondReplay = await request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      flowId: reuse.flowId,
      credential: assertionCredential(authenticator, {
        challenge: reuse.options.challenge,
        origin: context.baseUrl,
        rpId: reuse.options.rpId,
        userId: user.id,
        signCount: 4,
      }),
    },
  });
  assert.equal(secondReplay.status, 400);

  // Password login remains the fallback independent of the passkey.
  const passwordAfterPasskey = await login(context, 'alice');
  assert.equal(passwordAfterPasskey.recoveryCodesRemaining, 0);
});

test('conditional passkey autofill signs in without the UV flag the button requires', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const user = await makeUser(context, 'alice');
  const passwordSession = await login(context, 'alice');
  const authenticator = generateAuthenticator();
  await registerPasskey(context, passwordSession.cookie, authenticator);

  const conditionalResponse = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { conditional: true },
  });
  assert.equal(conditionalResponse.status, 200);
  const conditional = conditionalResponse.body as {
    flowId: string;
    options: RequestOptions;
  };
  assert.equal(conditional.options.userVerification, 'preferred');
  assert.equal(
    conditional.options.allowCredentials,
    undefined,
    'conditional autofill is discoverable and must not narrow the credential',
  );
  assert.ok(
    conditional.options.timeout > 60_000,
    'conditional autofill gets a longer timeout than the button',
  );

  // Safari/Passwords conditional mediation can return a valid assertion with UP but no
  // UV even though the RP asked for required verification.
  const conditionalLogin = await request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      flowId: conditional.flowId,
      credential: assertionCredential(authenticator, {
        challenge: conditional.options.challenge,
        origin: context.baseUrl,
        rpId: conditional.options.rpId,
        userId: user.id,
        signCount: 1,
        flags: 0x01,
      }),
    },
  });
  assert.equal(conditionalLogin.status, 200);

  // The explicit button ceremony still demands user verification.
  const buttonResponse = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {},
  });
  assert.equal(buttonResponse.status, 200);
  const button = buttonResponse.body as { flowId: string; options: RequestOptions };
  assert.equal(button.options.userVerification, 'required');
  const buttonLogin = await request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      flowId: button.flowId,
      credential: assertionCredential(authenticator, {
        challenge: button.options.challenge,
        origin: context.baseUrl,
        rpId: button.options.rpId,
        userId: user.id,
        signCount: 2,
        flags: 0x01,
      }),
    },
  });
  assert.equal(buttonLogin.status, 401);

  // A username sent alongside the conditional flag must not narrow the autofill list.
  const conditionalWithUsername = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { conditional: true, username: 'alice' },
  });
  assert.equal(conditionalWithUsername.status, 200);
  assert.equal(
    (conditionalWithUsername.body as { options: RequestOptions }).options.allowCredentials,
    undefined,
  );
});

test('passkey assertions reject bad signatures, origins, counters and known usernames', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const user = await makeUser(context, 'bob');
  const passwordSession = await login(context, 'bob');
  const authenticator = generateAuthenticator();
  await registerPasskey(context, passwordSession.cookie, authenticator, { name: 'Security key' });

  const tampered = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
    tamperSignature: true,
  });
  assert.equal(tampered.status, 401);

  const wrongOrigin = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
    credentialOrigin: 'https://evil.example',
  });
  assert.equal(wrongOrigin.status, 401, 'client data from another origin is refused');

  const unknownUser = await request(context, '/api/auth/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { username: 'nobody' },
  });
  assert.equal(unknownUser.status, 200);
  const unknownOptions = unknownUser.body as { flowId: string; options: RequestOptions };
  assert.ok(
    (unknownOptions.options.allowCredentials ?? []).length > 0,
    'an unknown username gets an unusable descriptor instead of a discoverable prompt',
  );
  const wrongUsernameAttempt = await request(context, '/api/auth/passkey/login', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      flowId: unknownOptions.flowId,
      credential: assertionCredential(authenticator, {
        challenge: unknownOptions.options.challenge,
        origin: context.baseUrl,
        rpId: unknownOptions.options.rpId,
        userId: user.id,
        signCount: 1,
      }),
    },
  });
  assert.equal(wrongUsernameAttempt.status, 401);

  // The server did not persist the failed attempts as an accepted counter; a good one
  // still works.
  const good = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
  });
  assert.equal(good.status, 200);

  // A non-increasing counter is treated as a cloned authenticator.
  const rolledBack = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
  });
  assert.equal(rolledBack.status, 401);
  const advanced = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 2,
  });
  assert.equal(advanced.status, 200);

  // A missing user handle is allowed; a mismatched one is not.
  const noHandle = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 3,
    userHandle: false,
  });
  assert.equal(noHandle.status, 200);
  // Safari sends an empty (zero-length) user handle instead of null when the
  // authenticator cannot supply one. It means the same as an absent handle.
  const emptyHandle = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 4,
    userHandleEmpty: true,
  });
  assert.equal(emptyHandle.status, 200);
  const wrongHandle = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 5,
    userHandleOverride: 'someone-else',
  });
  assert.equal(wrongHandle.status, 401);
  const attacker = generateAuthenticator();
  await registerPasskey(context, passwordSession.cookie, attacker, { name: 'Other' });
  // Registering a second authenticator is allowed; it is a different credential id.
  const list = await request(context, '/api/me/passkeys', { cookie: passwordSession.cookie });
  assert.equal((list.body as { passkeys: PasskeyInfo[] }).passkeys.length, 2);
});

test('removing a passkey needs the password and ends its sign-in path', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const user = await makeUser(context, 'carol');
  const session = await login(context, 'carol');
  const authenticator = generateAuthenticator();
  const registered = await registerPasskey(context, session.cookie, authenticator);

  const wrong = await request(
    context,
    `/api/me/passkeys/${encodeURIComponent(registered.passkey.id)}`,
    {
      method: 'DELETE',
      cookie: session.cookie,
      headers: { Origin: context.baseUrl },
      body: { currentPassword: 'not-the-password' },
    },
  );
  assert.equal(wrong.status, 403);

  const removed = await request(
    context,
    `/api/me/passkeys/${encodeURIComponent(registered.passkey.id)}`,
    {
      method: 'DELETE',
      cookie: session.cookie,
      headers: { Origin: context.baseUrl },
      body: { currentPassword: TEST_PASSWORD },
    },
  );
  assert.equal(removed.status, 200);
  assert.deepEqual((removed.body as { passkeys: PasskeyInfo[] }).passkeys, []);

  const afterRemoval = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
  });
  assert.equal(afterRemoval.status, 401);
  const unknownCredential = afterRemoval.body as { code?: string; error?: string };
  assert.equal(unknownCredential.code, 'passkey_unknown_credential');
  assert.match(unknownCredential.error ?? '', /sign in with your password/i);
  assert.match(unknownCredential.error ?? '', /add a new passkey in My Account/i);
  // The password path is unaffected.
  assert.equal((await login(context, 'carol')).user.username, 'carol');
});

test('admin resets retire passkeys; self-service password changes keep them', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const user = await makeUser(context, 'dave');
  const adminSession = await login(context, 'admin');
  const userSession = await login(context, 'dave');
  const authenticator = generateAuthenticator();
  await registerPasskey(context, userSession.cookie, authenticator);

  const changed = await request(context, '/api/me/password', {
    method: 'POST',
    cookie: userSession.cookie,
    headers: { Origin: context.baseUrl },
    body: { currentPassword: TEST_PASSWORD, newPassword: 'a-new-passphrase-for-me' },
  });
  assert.equal(changed.status, 200);
  assert.equal(
    (await passkeyLogin(context, authenticator, { userId: user.id, signCount: 1 })).status,
    200,
    'a self-service password change keeps the passkey',
  );

  const reset = await request(context, `/api/admin/users/${encodeURIComponent(user.id)}/reset-password`, {
    method: 'POST',
    cookie: adminSession.cookie,
    headers: { Origin: context.baseUrl },
    body: { password: 'another-long-passphrase', requirePasswordChange: false },
  });
  assert.equal(reset.status, 200);
  assert.equal((reset.body as { passkeysRemoved: number }).passkeysRemoved, 1);
  assert.equal(
    (await passkeyLogin(context, authenticator, { userId: user.id, signCount: 2 })).status,
    401,
  );
  assert.equal(admin.username, 'admin');
});

test('a recovery-code sign-in retires passkeys and leaves the new password working', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const user = await makeUser(context, 'erin');
  const session = await login(context, 'erin');
  const authenticator = generateAuthenticator();
  await registerPasskey(context, session.cookie, authenticator);

  const generated = await request(context, '/api/me/recovery-codes', {
    method: 'POST',
    cookie: session.cookie,
    headers: { Origin: context.baseUrl },
    body: { currentPassword: TEST_PASSWORD },
  });
  assert.equal(generated.status, 200);
  const code = (generated.body as { codes: string[] }).codes[0];
  assert.ok(code);

  const recovered = await request(context, '/api/auth/recover', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { username: 'erin', code, newPassword: 'a-new-passphrase-for-me' },
  });
  assert.equal(recovered.status, 200);
  const recoveredCookie = (recovered.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const passkeys = await request(context, '/api/me/passkeys', { cookie: recoveredCookie });
  assert.equal(passkeys.status, 200);
  assert.deepEqual((passkeys.body as { passkeys: PasskeyInfo[] }).passkeys, []);
  assert.equal(
    (await passkeyLogin(context, authenticator, { userId: user.id, signCount: 1 })).status,
    401,
  );
  const passwordLogin = await fetch(`${context.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'erin', password: 'a-new-passphrase-for-me' }),
  });
  assert.equal(passwordLogin.status, 200);
});

test('a passkey can be added during public registration and moves with the approved account', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'admin', { role: 'admin' });
  const adminSession = await login(context, 'admin');
  const enable = await request(context, '/api/admin/registrations/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    headers: { Origin: context.baseUrl },
    body: { enabled: true },
  });
  assert.equal(enable.status, 200);

  const authenticator = generateAuthenticator();
  const optionsResponse = await request(context, '/api/registration/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { username: 'newperson', displayName: 'New Person' },
  });
  assert.equal(optionsResponse.status, 200);
  const registrationOptions = optionsResponse.body as {
    flowId: string;
    options: CreationOptions;
  };
  assert.equal(registrationOptions.options.rp.id, '127.0.0.1');
  assert.equal(registrationOptions.options.user.name, 'newperson');
  assert.deepEqual(registrationOptions.options.excludeCredentials, []);

  const registrationPassword = 'a-long-registration-passphrase';
  const created = await request(context, '/api/registration', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      displayName: 'New Person',
      username: 'newperson',
      password: registrationPassword,
      passkey: {
        flowId: registrationOptions.flowId,
        name: 'Registration key',
        credential: registrationCredential(authenticator, {
          challenge: registrationOptions.options.challenge,
          origin: context.baseUrl,
          rpId: registrationOptions.options.rp.id,
        }),
      },
    },
  });
  assert.equal(created.status, 201);
  const createdBody = created.body as {
    status: string;
    recoveryCodes: string[];
    passkey: boolean;
  };
  assert.equal(createdBody.status, 'pending');
  assert.equal(createdBody.recoveryCodes.length, 10);
  assert.equal(createdBody.passkey, true);

  const registrationRow = context.app.db
    .prepare("SELECT id FROM registrations WHERE username_lower = 'newperson'")
    .get() as { id: string };
  const pendingCount = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM registration_passkeys WHERE registration_id = ?')
    .get(registrationRow.id) as { n: number };
  assert.equal(Number(pendingCount.n), 1);
  assert.equal(
    (
      context.app.db
        .prepare('SELECT COUNT(*) AS n FROM user_passkeys WHERE user_id IN (SELECT id FROM users)')
        .get() as { n: number }
    ).n,
    0,
    'the pending registration has not created an account passkey yet',
  );

  const beforeApproval = await passkeyLogin(context, authenticator, {
    userId: 'not-created-yet',
    signCount: 1,
    userHandleOverride: registrationOptions.flowId,
  });
  assert.equal(beforeApproval.status, 401);

  const approved = await request(
    context,
    `/api/admin/registrations/${encodeURIComponent(registrationRow.id)}/decision`,
    {
      method: 'POST',
      cookie: adminSession.cookie,
      headers: { Origin: context.baseUrl },
      body: { decision: 'approve' },
    },
  );
  assert.equal(approved.status, 200);
  const user = context.app.db
    .prepare("SELECT id FROM users WHERE username_lower = 'newperson'")
    .get() as { id: string };
  assert.ok(user.id);
  const transferred = context.app.db
    .prepare(
      `SELECT credential_id, user_handle FROM user_passkeys
        WHERE user_id = ? AND name = 'Registration key'`,
    )
    .get(user.id) as { credential_id: string; user_handle: string } | undefined;
  assert.ok(transferred);
  assert.equal(transferred.credential_id, b64url(authenticator.credentialId));
  assert.equal(transferred.user_handle, registrationOptions.flowId);
  assert.equal(
    (
      context.app.db
        .prepare('SELECT COUNT(*) AS n FROM registration_passkeys WHERE registration_id = ?')
        .get(registrationRow.id) as { n: number }
    ).n,
    0,
  );

  const afterApproval = await passkeyLogin(context, authenticator, {
    userId: user.id,
    signCount: 1,
    userHandleOverride: registrationOptions.flowId,
  });
  assert.equal(afterApproval.status, 200);
  const passwordLogin = await login(context, 'newperson', registrationPassword);
  assert.equal(passwordLogin.user.username, 'newperson');

  // Declining another pending request removes its staged credential.
  const declinedAuthenticator = generateAuthenticator();
  const declinedOptions = await request(context, '/api/registration/passkey/options', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: { username: 'secondperson', displayName: 'Second Person' },
  });
  assert.equal(declinedOptions.status, 200);
  const secondOptions = declinedOptions.body as { flowId: string; options: CreationOptions };
  const secondCreated = await request(context, '/api/registration', {
    method: 'POST',
    headers: { Origin: context.baseUrl },
    body: {
      displayName: 'Second Person',
      username: 'secondperson',
      password: registrationPassword,
      passkey: {
        flowId: secondOptions.flowId,
        name: 'Declined key',
        credential: registrationCredential(declinedAuthenticator, {
          challenge: secondOptions.options.challenge,
          origin: context.baseUrl,
          rpId: secondOptions.options.rp.id,
        }),
      },
    },
  });
  assert.equal(secondCreated.status, 201);
  const secondRow = context.app.db
    .prepare("SELECT id FROM registrations WHERE username_lower = 'secondperson'")
    .get() as { id: string };
  const declined = await request(
    context,
    `/api/admin/registrations/${encodeURIComponent(secondRow.id)}/decision`,
    {
      method: 'POST',
      cookie: adminSession.cookie,
      headers: { Origin: context.baseUrl },
      body: { decision: 'decline' },
    },
  );
  assert.equal(declined.status, 200);
  assert.equal(
    (
      context.app.db
        .prepare('SELECT COUNT(*) AS n FROM registration_passkeys WHERE registration_id = ?')
        .get(secondRow.id) as { n: number }
    ).n,
    0,
  );
});

test('the first-run setup wizard can add a passkey for the administrator', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const { token } = armInstanceSetup(context.app.db);
  const session = await request(context, '/api/setup/session', {
    method: 'POST',
    headers: { 'X-Setup-Token': token },
  });
  assert.equal(session.status, 200);
  const cookie = (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^inumio_setup=/);

  const authenticator = generateAuthenticator();
  const optionsResponse = await request(context, '/api/setup/passkey/options', {
    method: 'POST',
    cookie,
    headers: { Origin: context.baseUrl },
    body: { username: 'ada', displayName: 'Ada Lovelace' },
  });
  assert.equal(optionsResponse.status, 200);
  const setupOptions = optionsResponse.body as { flowId: string; options: CreationOptions };
  assert.equal(setupOptions.options.rp.id, '127.0.0.1');
  assert.equal(setupOptions.options.user.name, 'ada');

  const adminPassword = 'a-long-first-run-passphrase';
  const completed = await request(context, '/api/setup/complete', {
    method: 'POST',
    cookie,
    headers: { Origin: context.baseUrl },
    body: {
      admin: {
        displayName: 'Ada Lovelace',
        username: 'ada',
        password: adminPassword,
      },
      channel: {
        title: 'General',
        topic: null,
        isPrivate: false,
      },
      options: {
        fileSharing: true,
        detailedReadReceipts: true,
        timezone: 'America/Los_Angeles',
      },
      passkey: {
        flowId: setupOptions.flowId,
        name: 'Setup key',
        credential: registrationCredential(authenticator, {
          challenge: setupOptions.options.challenge,
          origin: context.baseUrl,
          rpId: setupOptions.options.rp.id,
        }),
      },
    },
  });
  assert.equal(completed.status, 201);
  const completedBody = completed.body as {
    admin: { id: string; username: string };
    passkey: boolean;
  };
  assert.equal(completedBody.admin.username, 'ada');
  assert.equal(completedBody.passkey, true);
  const passkeyRow = context.app.db
    .prepare(
      `SELECT credential_id, user_handle FROM user_passkeys
        WHERE user_id = ? AND name = 'Setup key'`,
    )
    .get(completedBody.admin.id) as
    | { credential_id: string; user_handle: string }
    | undefined;
  assert.ok(passkeyRow);
  assert.equal(passkeyRow.credential_id, b64url(authenticator.credentialId));
  assert.equal(passkeyRow.user_handle, setupOptions.flowId);

  const passkeySession = await passkeyLogin(context, authenticator, {
    userId: completedBody.admin.id,
    signCount: 1,
    userHandleOverride: setupOptions.flowId,
  });
  assert.equal(passkeySession.status, 200);
  const passwordLogin = await login(context, 'ada', adminPassword);
  assert.equal(passwordLogin.user.username, 'ada');
});

test('the admin reset UI discloses that passkeys are removed', () => {
  const markup = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
  assert.match(markup, /removes all of their passkeys/);
  assert.match(markup, /any passkeys on this account were removed by the reset/);
  const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
  assert.match(client, /result\.passkeysRemoved > 0/);
  assert.match(client, /passkey\$\{result\.passkeysRemoved === 1 \? '' : 's'\} removed/);
});
