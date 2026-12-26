import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import type { Message, Room, UploadInfo } from '../src/shared/types.js';
import { MAX_ATTACHMENTS_PER_MESSAGE } from '../src/shared/uploads.js';

async function uploadBytes(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
): Promise<Response> {
  return fetch(`${context.baseUrl}/api/rooms/${roomId}/uploads`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': mime,
      'X-File-Name': encodeURIComponent(filename),
    },
    body: bytes as unknown as BodyInit,
  });
}

test('R9: uploads enforce membership and a size cap, and attach to a message', async (t) => {
  const context = await createTestApp({ maxUploadBytes: 64 });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  t.after(() => destroyTestApp(context));

  const created = await uploadBytes(
    context,
    aliceSession.cookie,
    room.id,
    '../../evil name.png',
    'image/png',
    new Uint8Array([1, 2, 3, 4, 5]),
  );
  assert.equal(created.status, 201);
  const upload = (await created.json()) as { upload: UploadInfo };
  assert.equal(upload.upload.filename, 'evil name.png');
  assert.equal(upload.upload.mime, 'image/png');
  assert.equal(upload.upload.size, 5);

  const own = await fetch(`${context.baseUrl}${upload.upload.url}`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await own.arrayBuffer())], [1, 2, 3, 4, 5]);

  // Until the upload is attached it is a pending draft, so another member cannot read it.
  const pending = await fetch(`${context.baseUrl}${upload.upload.url}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(pending.status, 404);
  const outsider = await fetch(`${context.baseUrl}${upload.upload.url}`, {
    headers: { Cookie: carolSession.cookie },
  });
  assert.equal(outsider.status, 404);

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '', uploadId: upload.upload.id },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.equal(message.attachment?.id, upload.upload.id);
  assert.equal(message.attachment?.filename, 'evil name.png');
  assert.equal(message.attachment?.url, upload.upload.url);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0]?.id, upload.upload.id);
  assert.equal(message.body, 'evil name.png');

  const attached = await fetch(`${context.baseUrl}${upload.upload.url}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(attached.status, 200);
  assert.equal(attached.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await attached.arrayBuffer())], [1, 2, 3, 4, 5]);

  const reuse = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'again', uploadId: upload.upload.id },
  });
  assert.equal(reuse.status, 400);

  const tooBig = await uploadBytes(
    context,
    aliceSession.cookie,
    room.id,
    'big.bin',
    'application/octet-stream',
    new Uint8Array(65),
  );
  assert.equal(tooBig.status, 413);

  const empty = await uploadBytes(
    context,
    aliceSession.cookie,
    room.id,
    'empty.bin',
    'application/octet-stream',
    new Uint8Array(0),
  );
  assert.equal(empty.status, 400);

  const outsiderUpload = await uploadBytes(
    context,
    carolSession.cookie,
    room.id,
    'nope.txt',
    'text/plain',
    new Uint8Array([1]),
  );
  assert.equal(outsiderUpload.status, 404);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const listed = (history.body as { messages: Message[] }).messages;
  assert.equal(listed.find((entry) => entry.id === message.id)?.attachment?.filename, 'evil name.png');
  assert.equal(
    (history.body as { messages: Message[] }).messages.every(
      (entry) => entry.roomId === (room as Room).id,
    ),
    true,
  );
});

test('R9: one message carries up to ten files, in selection order, and the cap is enforced', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'multi', 'Multi', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const uploads: UploadInfo[] = [];
  for (let index = 0; index < MAX_ATTACHMENTS_PER_MESSAGE + 1; index += 1) {
    const response = await uploadBytes(
      context,
      session.cookie,
      room.id,
      `file-${index}.txt`,
      'text/plain',
      new Uint8Array([index + 1]),
    );
    assert.equal(response.status, 201);
    uploads.push(((await response.json()) as { upload: UploadInfo }).upload);
  }

  const tooMany = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'too many', uploadIds: uploads.map((upload) => upload.id) },
  });
  assert.equal(tooMany.status, 400);

  const duplicate = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'twice', uploadIds: [uploads[0]!.id, uploads[0]!.id] },
  });
  assert.equal(duplicate.status, 400);

  const accepted = uploads.slice(0, MAX_ATTACHMENTS_PER_MESSAGE);
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'grouped', uploadIds: accepted.map((upload) => upload.id) },
  });
  assert.equal(posted.status, 201);
  const message = (posted.body as { message: Message }).message;
  assert.equal(message.body, 'grouped');
  assert.deepEqual(
    message.attachments.map((attachment) => attachment.id),
    accepted.map((upload) => upload.id),
  );
  assert.equal(message.attachment?.id, accepted[0]?.id, 'the legacy field mirrors the first file');

  for (const upload of accepted) {
    const fetched = await fetch(`${context.baseUrl}${upload.url}`, {
      headers: { Cookie: session.cookie },
    });
    assert.equal(fetched.status, 200);
  }

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const listed = (history.body as { messages: Message[] }).messages;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.attachments.length, MAX_ATTACHMENTS_PER_MESSAGE);
  assert.equal(listed[0]?.attachment?.id, accepted[0]?.id);

  const noCaption = await uploadBytes(
    context,
    session.cookie,
    room.id,
    'first-default.txt',
    'text/plain',
    new Uint8Array([9]),
  );
  assert.equal(noCaption.status, 201);
  const first = ((await noCaption.json()) as { upload: UploadInfo }).upload;
  const second = await uploadBytes(
    context,
    session.cookie,
    room.id,
    'second-default.txt',
    'text/plain',
    new Uint8Array([10]),
  );
  assert.equal(second.status, 201);
  const secondUpload = ((await second.json()) as { upload: UploadInfo }).upload;
  const defaulted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '', uploadIds: [first.id, secondUpload.id] },
  });
  assert.equal(defaulted.status, 201);
  assert.equal((defaulted.body as { message: Message }).message.body, 'first-default.txt');
  assert.equal((defaulted.body as { message: Message }).message.attachments.length, 2);
});

test('R9b: uploads are immutable-cached and answer conditional and range requests', async (t) => {
  const context = await createTestApp({ maxUploadBytes: 64 });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const aliceSession = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const created = await uploadBytes(
    context,
    aliceSession.cookie,
    room.id,
    'ranger.png',
    'image/png',
    new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  );
  assert.equal(created.status, 201);
  const upload = (await created.json()) as { upload: UploadInfo };
  const serve = (headers: Record<string, string> = {}) =>
    fetch(`${context.baseUrl}${upload.upload.url}`, {
      headers: { Cookie: aliceSession.cookie, ...headers },
    });

  const fresh = await serve();
  assert.equal(fresh.status, 200);
  const cacheControl = fresh.headers.get('cache-control') ?? '';
  assert.match(cacheControl, /max-age=31536000/);
  assert.match(cacheControl, /immutable/);
  assert.equal(fresh.headers.get('accept-ranges'), 'bytes');
  const etag = fresh.headers.get('etag');
  const lastModified = fresh.headers.get('last-modified');
  assert.ok(etag, 'serving response carries an ETag');
  assert.ok(lastModified, 'serving response carries Last-Modified');
  assert.deepEqual(
    [...new Uint8Array(await fresh.arrayBuffer())],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );

  // Revalidation must answer 304 with no body, never a full 200 re-download.
  const byEtag = await serve({ 'If-None-Match': etag! });
  assert.equal(byEtag.status, 304);
  assert.equal(byEtag.headers.get('etag'), etag);
  assert.equal((await byEtag.arrayBuffer()).byteLength, 0);

  const byWeakEtag = await serve({ 'If-None-Match': `W/${etag}` });
  assert.equal(byWeakEtag.status, 304);
  await byWeakEtag.arrayBuffer();

  const byDate = await serve({ 'If-Modified-Since': lastModified! });
  assert.equal(byDate.status, 304);
  await byDate.arrayBuffer();

  const changed = await serve({ 'If-None-Match': '"stale-etag"' });
  assert.equal(changed.status, 200);
  assert.equal((await changed.arrayBuffer()).byteLength, 10);

  // Media elements fetch byte ranges; without 206 support the whole file moves
  // on every room entry, which is what made videos re-download in full.
  const ranged = await serve({ Range: 'bytes=2-4' });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 2-4/10');
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [2, 3, 4]);

  const openEnded = await serve({ Range: 'bytes=7-' });
  assert.equal(openEnded.status, 206);
  assert.equal(openEnded.headers.get('content-range'), 'bytes 7-9/10');
  assert.deepEqual([...new Uint8Array(await openEnded.arrayBuffer())], [7, 8, 9]);

  const suffix = await serve({ Range: 'bytes=-2' });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 8-9/10');
  assert.deepEqual([...new Uint8Array(await suffix.arrayBuffer())], [8, 9]);

  const unsatisfiable = await serve({ Range: 'bytes=10-' });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */10');
  await unsatisfiable.arrayBuffer();

  const head = await fetch(`${context.baseUrl}${upload.upload.url}`, {
    method: 'HEAD',
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('etag'), etag);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});
