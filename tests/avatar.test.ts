import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  waitForEvent,
} from './helpers.js';
import type { AdminUser, Message, PublicUser, UserState } from '../src/shared/types.js';

function pngBytes(width = 240, height = 240, seed = 1): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = (index * seed) % 256;
    png.data[index + 1] = (index * 3 + 40) % 256;
    png.data[index + 2] = (index * 7 + 90) % 256;
    png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function uploadAvatar(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  userId: string,
  bytes: Uint8Array,
  mime = 'image/png',
): Promise<{ status: number; body: { user?: PublicUser; state?: UserState; error?: string } }> {
  const response = await fetch(`${context.baseUrl}/api/users/${userId}/avatar`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': mime },
    body: bytes as unknown as BodyInit,
  });
  const body = (await response.json().catch(() => ({}))) as {
    user?: PublicUser;
    state?: UserState;
    error?: string;
  };
  return { status: response.status, body };
}

function avatarFiles(context: Awaited<ReturnType<typeof createTestApp>>): string[] {
  const dir = path.join(context.app.config.uploadsDir, 'avatars');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

test('a user can upload, serve, replace and remove a custom avatar', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await destroyTestApp(context);
  });

  const anonymous = await fetch(`${context.baseUrl}/api/users/${alice.id}/avatar`);
  assert.equal(anonymous.status, 401);

  const firstBytes = pngBytes(240, 240, 1);
  const announced = waitForEvent(
    aliceSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && Boolean(event.state.avatarUrl),
  );
  const first = await uploadAvatar(context, aliceSession.cookie, alice.id, firstBytes);
  assert.equal(first.status, 200);
  const firstUrl = first.body.user?.avatarUrl;
  assert.ok(firstUrl, 'upload returns an avatar URL');
  assert.match(firstUrl, new RegExp(`^/api/users/${alice.id}/avatar\\?v=`));
  assert.equal(first.body.state?.avatarUrl, firstUrl);
  const event = await announced;
  assert.equal(event.state?.avatarUrl, firstUrl);

  const files = avatarFiles(context);
  assert.equal(files.length, 1);
  const file = path.join(context.app.config.uploadsDir, 'avatars', files[0]!);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const served = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.match(
    served.headers.get('cache-control') ?? '',
    /private, max-age=31536000, immutable/,
  );
  const avatarEtag = served.headers.get('etag');
  assert.ok(avatarEtag, 'the avatar response carries an ETag');
  const avatarLastModified = served.headers.get('last-modified');
  assert.ok(avatarLastModified, 'the avatar response carries Last-Modified');
  assert.equal(Buffer.compare(Buffer.from(await served.arrayBuffer()), firstBytes), 0);

  const notModified = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: bobSession.cookie, 'If-None-Match': avatarEtag! },
  });
  assert.equal(notModified.status, 304);
  assert.equal((await notModified.arrayBuffer()).byteLength, 0);

  const notModifiedSince = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: bobSession.cookie, 'If-Modified-Since': avatarLastModified! },
  });
  assert.equal(notModifiedSince.status, 304);
  assert.equal((await notModifiedSince.arrayBuffer()).byteLength, 0);

  const me = await request(context, '/api/me', { cookie: aliceSession.cookie });
  assert.equal((me.body as { user: PublicUser }).user.avatarUrl, firstUrl);
  const presence = await request(context, '/api/presence', { cookie: bobSession.cookie });
  const aliceState = (presence.body as { states: UserState[] }).states.find(
    (state) => state.userId === alice.id,
  );
  assert.equal(aliceState?.avatarUrl, firstUrl);

  const sent = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'with an avatar' },
  });
  assert.equal(sent.status, 201);
  assert.equal((sent.body as { message: Message }).message.author.avatarUrl, firstUrl);

  const replacementBytes = pngBytes(240, 240, 3);
  const replacement = await uploadAvatar(context, aliceSession.cookie, alice.id, replacementBytes);
  assert.equal(replacement.status, 200);
  const replacementUrl = replacement.body.user?.avatarUrl;
  assert.ok(replacementUrl);
  assert.notEqual(replacementUrl, firstUrl);
  assert.equal(avatarFiles(context).length, 1, 'the previous file is unlinked');
  assert.equal(fs.existsSync(file), false);

  const removed = await request(context, `/api/users/${alice.id}/avatar`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(removed.status, 200);
  assert.equal((removed.body as { user: PublicUser }).user.avatarUrl, null);
  assert.equal(avatarFiles(context).length, 0);
  assert.equal(
    (await fetch(`${context.baseUrl}${replacementUrl}`, { headers: { Cookie: bobSession.cookie } }))
      .status,
    404,
  );
  const removedAgain = await request(context, `/api/users/${alice.id}/avatar`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(removedAgain.status, 404);
});

test('avatar writes reject other members and non-images or oversized dimensions', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const anonymous = await uploadAvatar(context, '', alice.id, pngBytes());
  assert.equal(anonymous.status, 401);

  const foreign = await uploadAvatar(context, bobSession.cookie, alice.id, pngBytes());
  assert.equal(foreign.status, 403);

  const foreignRemoval = await request(context, `/api/users/${alice.id}/avatar`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
  });
  assert.equal(foreignRemoval.status, 403);

  const empty = await uploadAvatar(context, aliceSession.cookie, alice.id, Buffer.alloc(0));
  assert.equal(empty.status, 400);

  const html = await uploadAvatar(
    context,
    aliceSession.cookie,
    alice.id,
    Buffer.from('<html><script>alert(1)</script></html>'),
  );
  assert.equal(html.status, 415);

  const svg = await uploadAvatar(
    context,
    aliceSession.cookie,
    alice.id,
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'),
  );
  assert.equal(svg.status, 415);

  const tall = await uploadAvatar(context, aliceSession.cookie, alice.id, pngBytes(5000, 1));
  assert.equal(tall.status, 413);

  const missing = await uploadAvatar(context, aliceSession.cookie, 'not-a-user', pngBytes());
  assert.equal(missing.status, 404);
});

test('an administrator can replace and remove another account avatar', async (t) => {
  const context = await createTestApp();
  const root = await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const rootSession = await login(context, 'root');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const announced = waitForEvent(
    bobSocket,
    (event) =>
      event.type === 'presence' && event.state?.userId === bob.id && Boolean(event.state.avatarUrl),
  );
  const first = await uploadAvatar(context, rootSession.cookie, bob.id, pngBytes(240, 240, 2));
  assert.equal(first.status, 200);
  const firstUrl = first.body.user?.avatarUrl;
  assert.ok(firstUrl, 'the admin upload returns the target avatar URL');
  assert.equal(first.body.state?.avatarUrl, firstUrl);
  assert.equal((await announced).state?.avatarUrl, firstUrl);

  const me = await request(context, '/api/me', { cookie: bobSession.cookie });
  assert.equal((me.body as { user: PublicUser }).user.avatarUrl, firstUrl);
  const listed = await request(context, '/api/admin/users', { cookie: rootSession.cookie });
  const bobRow = (listed.body as { users: AdminUser[] }).users.find((entry) => entry.id === bob.id);
  assert.equal(bobRow?.avatarUrl, firstUrl, 'the admin list carries the new photo');

  const files = avatarFiles(context);
  assert.equal(files.length, 1);
  const firstFile = path.join(context.app.config.uploadsDir, 'avatars', files[0]!);

  const replacement = await uploadAvatar(
    context,
    rootSession.cookie,
    bob.id,
    pngBytes(240, 240, 4),
  );
  assert.equal(replacement.status, 200);
  const replacementUrl = replacement.body.user?.avatarUrl;
  assert.ok(replacementUrl);
  assert.notEqual(replacementUrl, firstUrl);
  assert.equal(avatarFiles(context).length, 1, 'the previous file is unlinked');
  assert.equal(fs.existsSync(firstFile), false);

  const removed = await request(context, `/api/users/${bob.id}/avatar`, {
    method: 'DELETE',
    cookie: rootSession.cookie,
  });
  assert.equal(removed.status, 200);
  assert.equal((removed.body as { user: PublicUser }).user.avatarUrl, null);
  assert.equal(avatarFiles(context).length, 0);
  assert.equal(
    (await fetch(`${context.baseUrl}${replacementUrl}`, { headers: { Cookie: bobSession.cookie } }))
      .status,
    404,
  );

  // The administrator path does not widen the rule for an ordinary member.
  const memberWritingAdmin = await uploadAvatar(
    context,
    bobSession.cookie,
    root.id,
    pngBytes(),
  );
  assert.equal(memberWritingAdmin.status, 403);
});

test('the avatar byte cap is enforced before the image is stored', async (t) => {
  const context = await createTestApp({ maxAvatarBytes: 64 });
  const alice = await makeUser(context, 'alice');
  const aliceSession = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const bytes = pngBytes(240, 240);
  assert.ok(bytes.length > 64);
  const refused = await uploadAvatar(context, aliceSession.cookie, alice.id, bytes);
  assert.equal(refused.status, 413);
  assert.equal(avatarFiles(context).length, 0);
});
