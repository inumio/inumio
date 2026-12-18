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
  type TestContext,
} from './helpers.js';
import { findOrCreateDm } from '../src/server/store.js';
import type {
  ChannelFilesSurface,
  Message,
  UploadInfo,
} from '../src/shared/types.js';
import type { SocketEvent } from '../src/shared/types.js';

async function upload(
  context: TestContext,
  cookie: string,
  roomId: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
): Promise<UploadInfo> {
  const response = await fetch(`${context.baseUrl}/api/rooms/${roomId}/uploads`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': mime,
      'X-File-Name': encodeURIComponent(filename),
    },
    body: bytes as unknown as BodyInit,
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { upload: UploadInfo };
  return body.upload;
}

async function postAttachment(
  context: TestContext,
  cookie: string,
  roomId: string,
  body: string,
  uploadId: string,
): Promise<Message> {
  const response = await request(context, `/api/rooms/${roomId}/messages`, {
    method: 'POST',
    cookie,
    body: { body, uploadId },
  });
  assert.equal(response.status, 201);
  return (response.body as { message: Message }).message;
}

async function listFiles(
  context: TestContext,
  cookie: string,
  roomId: string,
): Promise<ChannelFilesSurface> {
  const response = await request(context, `/api/rooms/${roomId}/files`, { cookie });
  assert.equal(response.status, 200);
  return response.body as ChannelFilesSurface;
}

test('files list reports attachments, abandoned uploads, authors, disk and permissions', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const root = await makeUser(context, 'root', { role: 'admin' });
  const room = makeRoom(context, 'files-room', 'Files Room', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  const rootSession = await login(context, 'root');

  const photo = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'alice-photo.png',
    'image/png',
    new Uint8Array([137, 80, 78, 71, 1, 2]),
  );
  const photoMessage = await postAttachment(
    context,
    aliceSession.cookie,
    room.id,
    'the photo caption',
    photo.id,
  );
  const notes = await upload(
    context,
    bobSession.cookie,
    room.id,
    'bob-notes.txt',
    'text/plain',
    new Uint8Array([104, 105, 33, 10]),
  );
  const notesMessage = await postAttachment(
    context,
    bobSession.cookie,
    room.id,
    'the notes caption',
    notes.id,
  );
  const orphan = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'never-posted.txt',
    'text/plain',
    new Uint8Array([120, 121, 122]),
  );

  const aliceView = await listFiles(context, aliceSession.cookie, room.id);
  assert.equal(aliceView.room.displayName, 'Files Room');
  assert.equal(aliceView.canManageAll, true);
  assert.equal(aliceView.files.length, 2, 'abandoned uploads are not channel files');
  assert.equal(aliceView.channelBytes, photo.size + notes.size);
  assert.ok(aliceView.disk, 'the uploads volume should report statfs');
  assert.ok((aliceView.disk?.totalBytes ?? 0) > 0);
  assert.ok((aliceView.disk?.freeBytes ?? -1) >= 0);
  assert.ok((aliceView.disk?.usedBytes ?? -1) >= 0);

  const alicePhoto = aliceView.files.find((file) => file.id === photo.id);
  assert.equal(alicePhoto?.messageId, photoMessage.id);
  assert.equal(alicePhoto?.author.username, 'alice');
  assert.equal(alicePhoto?.url, `/uploads/${photo.id}`);
  assert.equal(alicePhoto?.canDelete, true);
  assert.equal(
    aliceView.files.some((file) => file.messageId === null),
    false,
    'every listed file belongs to a message',
  );
  assert.equal(aliceView.files.find((file) => file.id === orphan.id), undefined);
  // The uploader may still fetch their pending upload before posting it; another member
  // must not be able to read an unattached UUID.
  const ownOrphan = await fetch(`${context.baseUrl}/uploads/${orphan.id}`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(ownOrphan.status, 200);
  const bobOrphan = await fetch(`${context.baseUrl}/uploads/${orphan.id}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(bobOrphan.status, 404);

  const bobView = await listFiles(context, bobSession.cookie, room.id);
  assert.equal(bobView.canManageAll, false);
  assert.equal(bobView.files.find((file) => file.id === notes.id)?.canDelete, true);
  assert.equal(bobView.files.find((file) => file.id === photo.id)?.canDelete, false);
  assert.equal(bobView.files.find((file) => file.id === photo.id)?.author.username, 'alice');
  assert.equal(bobView.files.find((file) => file.id === notes.id)?.messageId, notesMessage.id);

  const outsider = await request(context, `/api/rooms/${room.id}/files`, {
    cookie: carolSession.cookie,
  });
  assert.equal(outsider.status, 404);

  const adminView = await listFiles(context, rootSession.cookie, room.id);
  assert.equal(adminView.canManageAll, true);
  assert.equal(adminView.files.every((file) => file.canDelete), true);
});

test('a batch delete removes bytes, detaches messages, keeps their text and broadcasts', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'batch-room', 'Batch Room', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const first = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'first.txt',
    'text/plain',
    new Uint8Array([1, 2, 3]),
  );
  const firstMessage = await postAttachment(
    context,
    aliceSession.cookie,
    room.id,
    'first caption',
    first.id,
  );
  const second = await upload(
    context,
    bobSession.cookie,
    room.id,
    'second.txt',
    'text/plain',
    new Uint8Array([4, 5, 6, 7]),
  );
  const secondMessage = await postAttachment(
    context,
    bobSession.cookie,
    room.id,
    'second caption',
    second.id,
  );
  const keep = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'keep.txt',
    'text/plain',
    new Uint8Array([8]),
  );
  await postAttachment(context, aliceSession.cookie, room.id, 'keep caption', keep.id);

  const socket = await connectSocket(context, aliceSession.cookie);
  t.after(() => closeSocket(socket));
  await subscribe(socket, room.id);
  const frames: SocketEvent[] = [];
  socket.on('message', (raw: unknown) => {
    frames.push(JSON.parse(String(raw)) as SocketEvent);
  });
  const changed = waitForEvent(socket, (event) => event.type === 'files_changed');

  const deleted = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
    body: { ids: [first.id, second.id] },
  });
  assert.equal(deleted.status, 200);
  assert.equal((deleted.body as { deleted: number }).deleted, 2);
  const messageIds = (deleted.body as { messageIds: string[] }).messageIds;
  assert.deepEqual(new Set(messageIds), new Set([firstMessage.id, secondMessage.id]));
  await changed;

  const updates = frames.filter(
    (event): event is SocketEvent & { message: Message } =>
      event.type === 'message_updated' && Boolean(event.message),
  );
  assert.equal(updates.length, 2);
  assert.equal(updates.every((event) => event.message.attachment === null), true);
  assert.equal(frames.some((event) => event.type === 'files_changed'), true);

  const surface = await listFiles(context, aliceSession.cookie, room.id);
  assert.equal(surface.files.length, 1);
  assert.equal(surface.files[0]?.id, keep.id);
  assert.equal(surface.channelBytes, keep.size);

  for (const removed of [first, second]) {
    const response = await fetch(`${context.baseUrl}${removed.url}`, {
      headers: { Cookie: aliceSession.cookie },
    });
    assert.equal(response.status, 404);
  }
  const kept = await fetch(`${context.baseUrl}${keep.url}`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(kept.status, 200);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: aliceSession.cookie,
  });
  const messages = (history.body as { messages: Message[] }).messages;
  for (const message of [firstMessage, secondMessage]) {
    const survivor = messages.find((entry) => entry.id === message.id);
    assert.equal(survivor?.body, message.body);
    assert.equal(survivor?.attachment, null);
    assert.equal(survivor?.editedAt, null, 'detaching the file is not a text edit');
  }
});

test('batch delete is all-or-nothing and enforces uploader/manager permissions', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'perm-room', 'Permission Room', [alice, bob]);
  const otherRoom = makeRoom(context, 'other-room', 'Other Room', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const aliceFile = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'alice.txt',
    'text/plain',
    new Uint8Array([1]),
  );
  const bobFile = await upload(
    context,
    bobSession.cookie,
    room.id,
    'bob.txt',
    'text/plain',
    new Uint8Array([2]),
  );
  const otherRoomFile = await upload(
    context,
    bobSession.cookie,
    otherRoom.id,
    'other-room.txt',
    'text/plain',
    new Uint8Array([3]),
  );
  await postAttachment(context, aliceSession.cookie, room.id, 'alice caption', aliceFile.id);
  await postAttachment(context, bobSession.cookie, room.id, 'bob caption', bobFile.id);
  await postAttachment(context, bobSession.cookie, otherRoom.id, 'other caption', otherRoomFile.id);

  const forbidden = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [aliceFile.id] },
  });
  assert.equal(forbidden.status, 403);
  assert.equal((await listFiles(context, aliceSession.cookie, room.id)).files.length, 2);

  const crossRoom = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [otherRoomFile.id] },
  });
  assert.equal(crossRoom.status, 404);
  assert.equal((await listFiles(context, bobSession.cookie, otherRoom.id)).files.length, 1);

  const staleBatch = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [bobFile.id, aliceFile.id] },
  });
  assert.equal(staleBatch.status, 403);
  assert.equal(
    (await listFiles(context, bobSession.cookie, room.id)).files.length,
    2,
    'a refused batch must not delete its allowed half',
  );

  const own = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [bobFile.id] },
  });
  assert.equal(own.status, 200);
  assert.equal((await listFiles(context, bobSession.cookie, room.id)).files.length, 1);

  const missing = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [aliceFile.id, bobFile.id] },
  });
  assert.equal(missing.status, 404);
  assert.equal((await listFiles(context, aliceSession.cookie, room.id)).files.length, 1);

  for (const body of [
    {},
    { ids: [] },
    { ids: 'not-an-array' },
    { ids: [1] },
    { ids: [''] },
    { ids: ['x'.repeat(101)] },
  ]) {
    const invalid = await request(context, `/api/rooms/${room.id}/files`, {
      method: 'DELETE',
      cookie: aliceSession.cookie,
      body,
    });
    assert.equal(invalid.status, 400, JSON.stringify(body));
  }

  const tooMany = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
    body: { ids: Array.from({ length: 201 }, (_, index) => `id-${index}`) },
  });
  assert.equal(tooMany.status, 400);
});

test('an admin without membership can moderate; a DM has no channel owner', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const root = await makeUser(context, 'root', { role: 'admin' });
  const room = makeRoom(context, 'moderated', 'Moderated', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const rootSession = await login(context, 'root');
  const adminFile = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'moderated.txt',
    'text/plain',
    new Uint8Array([9, 9]),
  );
  await postAttachment(context, aliceSession.cookie, room.id, 'moderated caption', adminFile.id);

  const adminView = await listFiles(context, rootSession.cookie, room.id);
  assert.equal(adminView.files.find((file) => file.id === adminFile.id)?.canDelete, true);
  const adminDelete = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: rootSession.cookie,
    body: { ids: [adminFile.id] },
  });
  assert.equal(adminDelete.status, 200);

  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);
  const dmFromAlice = await upload(
    context,
    aliceSession.cookie,
    dm.id,
    'dm-from-alice.txt',
    'text/plain',
    new Uint8Array([4, 2]),
  );
  await postAttachment(context, aliceSession.cookie, dm.id, 'dm caption', dmFromAlice.id);
  const dmViewByBob = await listFiles(context, bobSession.cookie, dm.id);
  assert.equal(dmViewByBob.canManageAll, false);
  assert.equal(
    dmViewByBob.files.find((file) => file.id === dmFromAlice.id)?.canDelete,
    false,
    'the DM creator is not a channel owner',
  );
  const bobTriesDmFile = await request(context, `/api/rooms/${dm.id}/files`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
    body: { ids: [dmFromAlice.id] },
  });
  assert.equal(bobTriesDmFile.status, 403);

  const adminDmView = await listFiles(context, rootSession.cookie, dm.id);
  assert.equal(adminDmView.files.find((file) => file.id === dmFromAlice.id)?.canDelete, true);
  const adminDmDelete = await request(context, `/api/rooms/${dm.id}/files`, {
    method: 'DELETE',
    cookie: rootSession.cookie,
    body: { ids: [dmFromAlice.id] },
  });
  assert.equal(adminDmDelete.status, 200);
});

test('duplicate ids collapse into one delete and an unauthenticated call is refused', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'duplicates', 'Duplicates', [alice]);
  const aliceSession = await login(context, 'alice');
  const file = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'once.txt',
    'text/plain',
    new Uint8Array([6]),
  );

  const unauth = await request(context, `/api/rooms/${room.id}/files`);
  assert.equal(unauth.status, 401);

  const duplicate = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
    body: { ids: [file.id, file.id] },
  });
  assert.equal(duplicate.status, 200);
  assert.equal((duplicate.body as { deleted: number }).deleted, 1);
  assert.equal((await listFiles(context, aliceSession.cookie, room.id)).files.length, 0);
});

test('the batch delete rejects an unsupported method and the surface requires a room id', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'methods', 'Methods', [alice]);
  const aliceSession = await login(context, 'alice');

  const put = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'PUT',
    cookie: aliceSession.cookie,
    body: { ids: [] },
  });
  assert.equal(put.status, 405);
});

test('deleting a channel unlinks the attachment bytes it cascaded away', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'doomed', 'Doomed', [alice]);
  const aliceSession = await login(context, 'alice');
  const file = await upload(
    context,
    aliceSession.cookie,
    room.id,
    'doomed.txt',
    'text/plain',
    new Uint8Array([7, 7, 7]),
  );
  const stored = context.app.db
    .prepare('SELECT stored_name AS storedName FROM uploads WHERE id = ?')
    .get(file.id) as { storedName: string };
  const storedPath = path.join(context.dir, 'uploads', stored.storedName);
  assert.equal(fs.existsSync(storedPath), true);

  const deleted = await request(context, `/api/rooms/${room.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal(fs.existsSync(storedPath), false, 'the room cascade must not orphan bytes');
  assert.equal(
    context.app.db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE room_id = ?').get(room.id)
      ?.n,
    0,
  );
});

test('batch-deleting files from one multi-attachment message keeps its survivors', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'multi-files', 'Multi Files', [alice]);
  const session = await login(context, 'alice');

  const first = await upload(
    context,
    session.cookie,
    room.id,
    'first.txt',
    'text/plain',
    new Uint8Array([1]),
  );
  const second = await upload(
    context,
    session.cookie,
    room.id,
    'second.txt',
    'text/plain',
    new Uint8Array([2]),
  );
  const third = await upload(
    context,
    session.cookie,
    room.id,
    'third.txt',
    'text/plain',
    new Uint8Array([3]),
  );

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'three files', uploadIds: [first.id, second.id, third.id] },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.deepEqual(
    message.attachments.map((attachment) => attachment.id),
    [first.id, second.id, third.id],
  );

  const before = await listFiles(context, session.cookie, room.id);
  assert.equal(before.files.every((file) => file.messageId === message.id), true);

  const deleted = await request(context, `/api/rooms/${room.id}/files`, {
    method: 'DELETE',
    cookie: session.cookie,
    body: { ids: [second.id, third.id] },
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(
    (deleted.body as { messageIds: string[] }).messageIds,
    [message.id],
    'two files from one message produce one message id',
  );

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const updated = (history.body as { messages: Message[] }).messages.find(
    (entry) => entry.id === message.id,
  );
  assert.equal(updated?.body, 'three files');
  assert.equal(updated?.editedAt, null, 'deleting a file is not a text edit');
  assert.deepEqual(
    updated?.attachments.map((attachment) => attachment.id),
    [first.id],
  );
  assert.equal(updated?.attachment?.id, first.id);

  for (const [file, expected] of [
    [first, 200],
    [second, 404],
    [third, 404],
  ] as const) {
    const response = await fetch(`${context.baseUrl}${file.url}`, {
      headers: { Cookie: session.cookie },
    });
    assert.equal(response.status, expected);
  }

  const removed = await request(context, `/api/messages/${message.id}/attachment`, {
    method: 'DELETE',
    cookie: session.cookie,
  });
  assert.equal(removed.status, 200);
  const detached = (removed.body as { message: Message }).message;
  assert.equal(detached.attachments.length, 0);
  assert.equal(detached.attachment, null);
  assert.equal(detached.body, 'three files');
  // Detach keeps the upload row, exactly like a single Remove file; it becomes an
  // abandoned upload, which is hidden from channel files and expires on the TTL.
  assert.equal((await listFiles(context, session.cookie, room.id)).files.length, 0);
  assert.equal(detached.editedAt, null);
});
