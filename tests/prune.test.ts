import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import { findOrCreateDm, insertMessage } from '../src/server/store.js';
import type {
  Message,
  PruneResult,
  PruneSurface,
  UploadInfo,
} from '../src/shared/types.js';

async function upload(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  filename: string,
): Promise<UploadInfo> {
  const response = await fetch(`${context.baseUrl}/api/rooms/${roomId}/uploads`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'text/plain',
      'X-File-Name': encodeURIComponent(filename),
    },
    body: new Uint8Array([1, 2, 3, 4]) as unknown as BodyInit,
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { upload: UploadInfo }).upload;
}

function prune(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: PruneResult }> {
  return request(context, `/api/rooms/${roomId}/prune`, {
    method: 'POST',
    cookie,
    body,
  }) as Promise<{ status: number; body: PruneResult }>;
}

test('prune: owner/admin only, channels only, and the surface lists message authors', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const carol = await makeUser(context, 'carol', { displayName: 'Carol' });
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const room = makeRoom(context, 'ranch', 'Ranch', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  insertMessage(context.app.db, { roomId: room.id, userId: alice.id, body: 'one' });
  insertMessage(context.app.db, { roomId: room.id, userId: bob.id, body: 'two' });
  insertMessage(context.app.db, { roomId: room.id, userId: bob.id, body: 'three' });

  const owner = await request(context, `/api/rooms/${room.id}/prune`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(owner.status, 200);
  const surface = owner.body as PruneSurface;
  assert.equal(surface.canPrune, true);
  assert.equal(surface.room.displayName, 'Ranch');
  assert.equal(surface.messageCount, 3);
  assert.deepEqual(
    surface.authors.map((author) => [author.username, author.count]),
    [
      ['alice', 1],
      ['bob', 2],
    ],
  );

  const member = await request(context, `/api/rooms/${room.id}/prune`, {
    cookie: bobSession.cookie,
  });
  assert.equal(member.status, 403);

  const outsider = await request(context, `/api/rooms/${room.id}/prune`, {
    cookie: carolSession.cookie,
  });
  assert.equal(outsider.status, 404);

  const adminSurface = await request(context, `/api/rooms/${room.id}/prune`, {
    cookie: adminSession.cookie,
  });
  assert.equal(adminSurface.status, 200);

  const memberPreview = await prune(context, bobSession.cookie, room.id, { preview: true });
  assert.equal(memberPreview.status, 403);

  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);
  const dmPrune = await request(context, `/api/rooms/${dm.id}/prune`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(dmPrune.status, 400);

  const badRange = await prune(context, aliceSession.cookie, room.id, {
    preview: true,
    newest: '2026-01-02T00:00:00.000Z',
    oldest: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(badRange.status, 400);

  const badDate = await prune(context, aliceSession.cookie, room.id, {
    preview: true,
    newest: 'not-a-date',
  });
  assert.equal(badDate.status, 400);

  const badUsers = await prune(context, aliceSession.cookie, room.id, {
    preview: true,
    userIds: 'alice',
  });
  assert.equal(badUsers.status, 400);

  const tooManyUsers = await prune(context, aliceSession.cookie, room.id, {
    preview: true,
    userIds: Array.from({ length: 101 }, (_, index) => `user-${index}`),
  });
  assert.equal(tooManyUsers.status, 400);

  const badFlag = await prune(context, aliceSession.cookie, room.id, {
    preview: 'yes',
  });
  assert.equal(badFlag.status, 400);

  const wrongMethod = await request(context, `/api/rooms/${room.id}/prune`, {
    method: 'PUT',
    cookie: aliceSession.cookie,
    body: {},
  });
  assert.equal(wrongMethod.status, 405);
});

test('prune: preview is a dry run; date bounds honour inclusive; authors filter content', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'dates', 'Dates', [alice, bob]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const at = (hour: number): string => `2026-01-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'ten',
    createdAt: at(10),
  });
  const eleven = insertMessage(context.app.db, {
    roomId: room.id,
    userId: bob.id,
    body: 'eleven',
    createdAt: at(11),
  });
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'twelve',
    createdAt: at(12),
  });

  const dryRun = await prune(context, session.cookie, room.id, {
    preview: true,
    newest: eleven.createdAt,
  });
  assert.equal(dryRun.status, 200);
  assert.equal(dryRun.body.preview, true);
  assert.equal(dryRun.body.count, 1);
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE deleted_at IS NULL').get() as {
      n: number;
    }).n,
    3,
  );

  const strict = await prune(context, session.cookie, room.id, {
    newest: eleven.createdAt,
  });
  assert.equal(strict.status, 200);
  assert.equal(strict.body.count, 1);
  assert.equal(strict.body.files, 0);
  const remaining = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const bodies = (remaining.body as { messages: Message[] }).messages.map((message) => message.body);
  assert.deepEqual(bodies, ['ten', 'eleven']);

  // Inclusive keeps the boundary messages themselves.
  const inclusiveRoom = makeRoom(context, 'inclusive', 'Inclusive', [alice]);
  const a = insertMessage(context.app.db, {
    roomId: inclusiveRoom.id,
    userId: alice.id,
    body: 'a',
    createdAt: at(10),
  });
  insertMessage(context.app.db, {
    roomId: inclusiveRoom.id,
    userId: alice.id,
    body: 'b',
    createdAt: at(11),
  });
  const inclusive = await prune(context, session.cookie, inclusiveRoom.id, {
    preview: true,
    newest: a.createdAt,
    inclusive: true,
  });
  assert.equal(inclusive.body.count, 2);

  // A user filter never reaches the other author's rows.
  const filterRoom = makeRoom(context, 'filter', 'Filter', [alice, bob]);
  insertMessage(context.app.db, {
    roomId: filterRoom.id,
    userId: alice.id,
    body: 'alice one',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  insertMessage(context.app.db, {
    roomId: filterRoom.id,
    userId: alice.id,
    body: 'alice two',
    createdAt: '2026-01-01T10:01:00.000Z',
  });
  insertMessage(context.app.db, {
    roomId: filterRoom.id,
    userId: bob.id,
    body: 'bob one',
    createdAt: '2026-01-01T10:02:00.000Z',
  });
  const bobOnly = await prune(context, session.cookie, filterRoom.id, {
    userIds: [bob.id],
  });
  assert.equal(bobOnly.status, 200);
  assert.equal(bobOnly.body.count, 1);
  const filtered = await request(context, `/api/rooms/${filterRoom.id}/messages`, {
    cookie: session.cookie,
  });
  assert.deepEqual(
    (filtered.body as { messages: Message[] }).messages.map((message) => message.body),
    ['alice one', 'alice two'],
  );
});

test('prune: files-only detaches and unlinks attachments but keeps the messages', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const room = makeRoom(context, 'files', 'Files', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const uploadInfo = await upload(context, session.cookie, room.id, 'notes.txt');
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '', uploadId: uploadInfo.id },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.equal(message.attachment?.id, uploadInfo.id);

  const row = context.app.db
    .prepare('SELECT stored_name FROM uploads WHERE id = ?')
    .get(uploadInfo.id) as { stored_name: string };
  const file = path.join(context.dir, 'uploads', row.stored_name);
  assert.equal(fs.existsSync(file), true);

  const preview = await prune(context, session.cookie, room.id, {
    preview: true,
    filesOnly: true,
  });
  assert.equal(preview.body.count, 1);
  assert.equal(preview.body.files, 1);
  assert.equal(fs.existsSync(file), true);

  const result = await prune(context, session.cookie, room.id, { filesOnly: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.count, 1);
  assert.equal(result.body.files, 1);
  assert.equal(fs.existsSync(file), false);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const listed = (history.body as { messages: Message[] }).messages;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.attachment, null);
  assert.equal(listed[0]?.body, 'notes.txt');

  const gone = await fetch(`${context.baseUrl}${uploadInfo.url}`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(gone.status, 404);
  const uploads = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM uploads WHERE id = ?')
    .get(uploadInfo.id) as { n: number };
  assert.equal(uploads.n, 0);
});

test('prune: deleting messages also detaches their files and broadcasts one frame', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const room = makeRoom(context, 'broadcast', 'Broadcast', [alice]);
  const session = await login(context, 'alice');
  const socket = await connectSocket(context, session.cookie);
  t.after(() => {
    closeSocket(socket);
    return destroyTestApp(context);
  });

  const uploadInfo = await upload(context, session.cookie, room.id, 'photo.txt');
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'with a file', uploadId: uploadInfo.id },
  });
  assert.equal(posted.status, 201);
  insertMessage(context.app.db, { roomId: room.id, userId: alice.id, body: 'plain' });
  const row = context.app.db
    .prepare('SELECT stored_name FROM uploads WHERE id = ?')
    .get(uploadInfo.id) as { stored_name: string };
  const file = path.join(context.dir, 'uploads', row.stored_name);

  await subscribe(socket, room.id);
  const eventPromise = waitForEvent(
    socket,
    (event) => event.type === 'messages_pruned' && event.roomId === room.id,
    3000,
  );
  const result = await prune(context, session.cookie, room.id, {});
  assert.equal(result.body.count, 2);
  const event = await eventPromise;
  assert.equal(event.count, 2);
  assert.equal(fs.existsSync(file), false);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  assert.deepEqual((history.body as { messages: Message[] }).messages, []);
  const tombstoned = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND deleted_at IS NOT NULL')
    .get(room.id) as { n: number };
  assert.equal(tombstoned.n, 2);

  const search = await request(context, `/api/search?q=plain`, { cookie: session.cookie });
  assert.equal(search.status, 200);
  assert.deepEqual((search.body as { hits: unknown[] }).hits, []);
});

test('prune: an admin who is not a member can clean a channel', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const room = makeRoom(context, 'admin-prune', 'Admin prune', [alice]);
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  insertMessage(context.app.db, { roomId: room.id, userId: alice.id, body: 'old news' });
  const result = await prune(context, adminSession.cookie, room.id, {});
  assert.equal(result.status, 200);
  assert.equal(result.body.count, 1);
  assert.deepEqual(
    (
      context.app.db.prepare('SELECT deleted_at FROM messages WHERE room_id = ?').all(room.id) as Array<{
        deleted_at: string | null;
      }>
    ).map((row) => typeof row.deleted_at),
    ['string'],
  );
});

test('prune: removes mentions and notification deliveries for the pruned messages only', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'mentions', 'Mentions', [alice, bob]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const doomed = insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: '@bob this one goes',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  const kept = insertMessage(context.app.db, {
    roomId: room.id,
    userId: bob.id,
    body: '@alice this one stays',
    createdAt: '2026-01-01T10:01:00.000Z',
  });
  context.app.db
    .prepare(
      'INSERT INTO notifications (id, user_id, room_id, message_id, reason, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    )
    .run('prune-notification', bob.id, room.id, doomed.id, 'mention', '2026-01-01T10:00:00.000Z');

  const result = await prune(context, session.cookie, room.id, { userIds: [alice.id] });
  assert.equal(result.status, 200);
  assert.equal(result.body.count, 1);

  const doomedMentions = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?')
    .get(doomed.id) as { n: number };
  const keptMentions = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?')
    .get(kept.id) as { n: number };
  const notifications = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM notifications WHERE message_id = ?')
    .get(doomed.id) as { n: number };
  assert.equal(doomedMentions.n, 0);
  assert.equal(keptMentions.n, 1);
  assert.equal(notifications.n, 0);
});

test('single delete: removes the attachment, mentions and notification deliveries', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'single-delete', 'Single delete', [alice, bob]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const uploadInfo = await upload(context, session.cookie, room.id, 'delete-me.txt');
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@bob see the file', uploadId: uploadInfo.id },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  const row = context.app.db
    .prepare('SELECT stored_name FROM uploads WHERE id = ?')
    .get(uploadInfo.id) as { stored_name: string };
  const file = path.join(context.dir, 'uploads', row.stored_name);
  assert.equal(fs.existsSync(file), true);
  context.app.db
    .prepare(
      'INSERT INTO notifications (id, user_id, room_id, message_id, reason, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    )
    .run('delete-notification', bob.id, room.id, message.id, 'mention', '2026-01-01T10:00:00.000Z');

  const deleted = await request(context, `/api/messages/${message.id}`, {
    method: 'DELETE',
    cookie: session.cookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal(fs.existsSync(file), false);
  assert.equal(
    (context.app.db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE id = ?').get(uploadInfo.id) as {
      n: number;
    }).n,
    0,
  );
  assert.equal(
    (context.app.db
      .prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?')
      .get(message.id) as { n: number }).n,
    0,
  );
  assert.equal(
    (context.app.db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE message_id = ?')
      .get(message.id) as { n: number }).n,
    0,
  );
  assert.equal(
    (context.app.db
      .prepare('SELECT COUNT(*) AS n FROM message_uploads WHERE message_id = ?')
      .get(message.id) as { n: number }).n,
    0,
  );
  assert.equal(
    (context.app.db
      .prepare('SELECT deleted_at FROM messages WHERE id = ?')
      .get(message.id) as { deleted_at: string | null }).deleted_at !== null,
    true,
  );
});

test('prune: files-only reports one message carrying two files', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const room = makeRoom(context, 'multi-prune', 'Multi prune', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const first = await upload(context, session.cookie, room.id, 'first.txt');
  const second = await upload(context, session.cookie, room.id, 'second.txt');
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'two files', uploadIds: [first.id, second.id] },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.equal(message.attachments.length, 2);

  const preview = await prune(context, session.cookie, room.id, {
    preview: true,
    filesOnly: true,
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.count, 1);
  assert.equal(preview.body.files, 2);

  const result = await prune(context, session.cookie, room.id, { filesOnly: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.count, 1);
  assert.equal(result.body.files, 2);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const listed = (history.body as { messages: Message[] }).messages;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.attachments.length, 0);
  assert.equal(listed[0]?.attachment, null);
  assert.equal(listed[0]?.body, 'two files');

  for (const uploadInfo of [first, second]) {
    const gone = await fetch(`${context.baseUrl}${uploadInfo.url}`, {
      headers: { Cookie: session.cookie },
    });
    assert.equal(gone.status, 404);
  }
});
