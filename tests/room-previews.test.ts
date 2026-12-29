import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  type TestContext,
} from './helpers.js';
import { createUpload, insertMessage, softDeleteMessage } from '../src/server/store.js';
import type { Room } from '../src/shared/types.js';

async function roomsFor(context: TestContext, cookie: string): Promise<Room[]> {
  const response = await request(context, '/api/rooms', { cookie });
  assert.equal(response.status, 200);
  return (response.body as { rooms: Room[] }).rooms;
}

function roomById(rooms: Room[], id: string): Room {
  const room = rooms.find((entry) => entry.id === id);
  assert.ok(room, `room ${id} is in the list`);
  return room;
}

test('the room list adds a plain-text preview and latest author', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'The   rc.10 feed is live\nnotes are in the launch folder',
    createdAt: '2026-12-01T10:00:00.000Z',
  });
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: bob.id,
    body: 'Latest message from Bob',
    createdAt: '2026-12-01T11:00:00.000Z',
  });
  const session = await login(context, 'alice');
  const listed = roomById(await roomsFor(context, session.cookie), room.id);
  assert.equal(listed.lastMessagePreview, 'Latest message from Bob');
  assert.equal(listed.lastMessageAuthor, 'Bob');
  assert.equal(listed.lastMessageAt, '2026-12-01T11:00:00.000Z');
});

test('deleted messages never become the preview', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'Keep this one',
    createdAt: '2026-12-01T10:00:00.000Z',
  });
  const deleted = insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'Delete this one',
    createdAt: '2026-12-01T11:00:00.000Z',
  });
  softDeleteMessage(context.app.db, deleted.id, alice.id);
  const session = await login(context, 'alice');
  const listed = roomById(await roomsFor(context, session.cookie), room.id);
  assert.equal(listed.lastMessagePreview, 'Keep this one');
});

test('attachment-only messages show Photo, Video or File instead of the filename', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  let time = 10;
  for (const [filename, mime, expected] of [
    ['photo.png', 'image/png', 'Photo'],
    ['clip.mp4', 'video/mp4', 'Video'],
    ['report.pdf', 'application/pdf', 'File'],
  ] as const) {
    const upload = createUpload(context.app.db, {
      roomId: room.id,
      userId: alice.id,
      filename,
      mime,
      size: 128,
      storedName: `stored-${filename}`,
    });
    insertMessage(context.app.db, {
      roomId: room.id,
      userId: alice.id,
      body: filename,
      uploadId: upload.id,
      createdAt: `2026-12-01T${time}:00:00.000Z`,
    });
    time += 1;
    const listed = roomById(await roomsFor(context, session.cookie), room.id);
    assert.equal(listed.lastMessagePreview, expected, filename);
  }
});

test('long previews are truncated server-side with an ellipsis', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: 'x'.repeat(400),
  });
  const session = await login(context, 'alice');
  const listed = roomById(await roomsFor(context, session.cookie), room.id);
  assert.ok(listed.lastMessagePreview);
  assert.ok(listed.lastMessagePreview.length <= 120);
  assert.ok(listed.lastMessagePreview.endsWith('…'));
});

test('markdown formatting does not leak into the plain-text preview', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: alice.id,
    body: '## 40-minute version\n\n**You are in control.** [Open the note](https://example.com)',
  });
  const session = await login(context, 'alice');
  const listed = roomById(await roomsFor(context, session.cookie), room.id);
  assert.equal(
    listed.lastMessagePreview,
    '40-minute version You are in control. Open the note',
  );
});

test('empty rooms have no preview and private rooms stay isolated', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const empty = makeRoom(context, 'empty', 'Empty', [alice]);
  const secret = makeRoom(context, 'secret', 'Secret', [alice]);
  const publicRoom = makeRoom(context, 'public', 'Public', [alice], { isPrivate: false });
  insertMessage(context.app.db, {
    roomId: secret.id,
    userId: alice.id,
    body: 'Only Alice may see this',
  });
  insertMessage(context.app.db, {
    roomId: publicRoom.id,
    userId: alice.id,
    body: 'Not joined viewers must not see this preview',
  });
  const aliceSession = await login(context, 'alice');
  const aliceRooms = await roomsFor(context, aliceSession.cookie);
  assert.equal(roomById(aliceRooms, empty.id).lastMessagePreview, null);
  assert.equal(roomById(aliceRooms, empty.id).lastMessageAuthor, null);
  assert.equal(roomById(aliceRooms, secret.id).lastMessagePreview, 'Only Alice may see this');

  const bobSession = await login(context, 'bob');
  const bobRooms = await roomsFor(context, bobSession.cookie);
  assert.equal(bobRooms.some((room) => room.id === secret.id), false);
  const bobPublic = roomById(bobRooms, publicRoom.id);
  assert.equal(bobPublic.joined, false);
  assert.equal(bobPublic.lastMessagePreview, null);
  assert.equal(bobPublic.lastMessageAuthor, null);
});
