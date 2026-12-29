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
  subscribe,
  waitForEvent,
} from './helpers.js';
import type { Message, PublicUser, Room } from '../src/shared/types.js';
import { isJoined } from '../src/client/room-join.js';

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

async function uploadIcon(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  bytes: Uint8Array,
  mime = 'image/png',
): Promise<Response> {
  return fetch(`${context.baseUrl}/api/rooms/${roomId}/icon`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': mime },
    body: bytes as unknown as BodyInit,
  });
}

test('room info: owner edits, member reads, admin overrides, allowlist gates access', async (t) => {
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

  const ownerInfo = await request(context, `/api/rooms/${room.id}/info`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(ownerInfo.status, 200);
  const ownerPayload = ownerInfo.body as {
    room: Room;
    canEdit: boolean;
    members: PublicUser[];
    users: PublicUser[];
    owner: PublicUser;
  };
  assert.equal(ownerPayload.canEdit, true);
  assert.equal(ownerPayload.owner.username, 'alice');
  assert.equal(ownerPayload.room.isPrivate, true);
  assert.equal(ownerPayload.room.iconUrl, null);
  assert.equal(ownerPayload.room.joined, true);
  assert.deepEqual(ownerPayload.members.map((entry) => entry.username).sort(), ['alice', 'bob']);
  assert.equal(ownerPayload.users.length, 4);

  const memberInfo = await request(context, `/api/rooms/${room.id}/info`, {
    cookie: bobSession.cookie,
  });
  assert.equal(memberInfo.status, 200);
  assert.equal((memberInfo.body as { canEdit: boolean }).canEdit, false);
  assert.deepEqual((memberInfo.body as { users: PublicUser[] }).users, []);
  // The allowlist is administrative data; a plain member must not learn who else is on it.
  assert.deepEqual((memberInfo.body as { members: PublicUser[] }).members, []);

  const memberEdit = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { displayName: 'Not allowed' },
  });
  assert.equal(memberEdit.status, 403);

  const memberIcon = await uploadIcon(context, bobSession.cookie, room.id, pngBytes());
  assert.equal(memberIcon.status, 403);

  const memberDelete = await request(context, `/api/rooms/${room.id}`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
  });
  assert.equal(memberDelete.status, 403);

  const adminInfo = await request(context, `/api/rooms/${room.id}/info`, {
    cookie: adminSession.cookie,
  });
  assert.equal(adminInfo.status, 200);
  assert.equal((adminInfo.body as { canEdit: boolean }).canEdit, true);
  assert.deepEqual(
    (adminInfo.body as { members: PublicUser[] }).members.map((entry) => entry.username).sort(),
    ['alice', 'bob'],
  );

  // The admin Rooms Edit button opens the same Room info modal, including its AI section,
  // for a channel the administrator is not a member of. The info endpoint already allows
  // that override; the AI surface must follow it.
  const adminAi = await request(context, `/api/rooms/${room.id}/ai`, {
    cookie: adminSession.cookie,
  });
  assert.equal(adminAi.status, 200);
  assert.equal((adminAi.body as { canEdit: boolean }).canEdit, true);
  const adminAiReset = await request(context, `/api/rooms/${room.id}/ai`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(adminAiReset.status, 200);

  const nonMemberAi = await request(context, `/api/rooms/${room.id}/ai`, {
    cookie: carolSession.cookie,
  });
  assert.equal(nonMemberAi.status, 404, 'a non-member who is not an admin still cannot read it');

  const adminEdit = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { displayName: 'Ranch HQ', topic: 'Daily standup' },
  });
  assert.equal(adminEdit.status, 200);
  const adminRoom = (adminEdit.body as { room: Room }).room;
  assert.equal(adminRoom.displayName, 'Ranch HQ');
  assert.equal(adminRoom.topic, 'Daily standup');
  assert.equal(adminRoom.isPrivate, true);

  const addCarol = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: true, memberIds: [alice.id, bob.id, carol.id] },
  });
  assert.equal(addCarol.status, 200);
  assert.equal(
    ((addCarol.body as { members: PublicUser[] }).members.some((entry) => entry.id === carol.id)),
    true,
  );
  const carolRooms = await request(context, '/api/rooms', { cookie: carolSession.cookie });
  assert.equal(
    (carolRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
    true,
  );

  const withoutOwner = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: true, memberIds: [bob.id] },
  });
  assert.equal(withoutOwner.status, 400);

  const emptyAllowlist = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: true, memberIds: [] },
  });
  assert.equal(emptyAllowlist.status, 400);

  const removeBob = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: true, memberIds: [alice.id, carol.id] },
  });
  assert.equal(removeBob.status, 200);

  const bobRoomsAfter = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(
    (bobRoomsAfter.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
    false,
  );
  const bobMessages = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobMessages.status, 404);

  const publicRoom = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: false },
  });
  assert.equal(publicRoom.status, 200);
  assert.equal((publicRoom.body as { room: Room }).room.isPrivate, false);
});

test('room info: public channels are discoverable and joinable; private ones are not', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const publicRoom = makeRoom(context, 'lobby', 'Lobby', [alice], { isPrivate: false });
  const privateRoom = makeRoom(context, 'vault', 'Vault', [alice]);
  const aliceSession = await login(context, 'alice');
  const carolSession = await login(context, 'carol');
  t.after(() => destroyTestApp(context));

  const listed = await request(context, '/api/rooms', { cookie: carolSession.cookie });
  const rooms = (listed.body as { rooms: Room[] }).rooms;
  const lobby = rooms.find((entry) => entry.id === publicRoom.id);
  assert.ok(lobby);
  assert.equal(lobby?.joined, false);
  assert.equal(lobby?.isPrivate, false);
  assert.equal(lobby?.unreadCount, 0);
  assert.equal(rooms.some((entry) => entry.id === privateRoom.id), false);

  const join = await request(context, `/api/rooms/${publicRoom.id}/join`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(join.status, 200);
  assert.equal((join.body as { room: Room }).room.joined, true);

  const posted = await request(context, `/api/rooms/${publicRoom.id}/messages`, {
    method: 'POST',
    cookie: carolSession.cookie,
    body: { body: 'hello from the lobby' },
  });
  assert.equal(posted.status, 201);
  assert.equal((posted.body as { message: Message }).message.body, 'hello from the lobby');

  const privateJoin = await request(context, `/api/rooms/${privateRoom.id}/join`, {
    method: 'POST',
    cookie: carolSession.cookie,
  });
  assert.equal(privateJoin.status, 403);

  const makePrivate = await request(context, `/api/rooms/${publicRoom.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: true, memberIds: [alice.id] },
  });
  assert.equal(makePrivate.status, 200);
  assert.equal(
    ((makePrivate.body as { members: PublicUser[] }).members.some((entry) => entry.id === carol.id)),
    false,
  );
  const carolAfter = await request(context, '/api/rooms', { cookie: carolSession.cookie });
  assert.equal(
    (carolAfter.body as { rooms: Room[] }).rooms.some((entry) => entry.id === publicRoom.id),
    false,
  );
});

test('room info: icon upload, resize envelope, replacement and removal', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const carol = await makeUser(context, 'carol');
  const room = makeRoom(context, 'pictures', 'Pictures', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const carolSession = await login(context, 'carol');
  t.after(() => destroyTestApp(context));

  const first = pngBytes(240, 240, 3);
  const uploaded = await uploadIcon(context, aliceSession.cookie, room.id, first);
  assert.equal(uploaded.status, 200);
  const firstRoom = (await uploaded.json()) as { room: Room; icon: string };
  assert.ok(firstRoom.room.iconUrl);
  assert.match(firstRoom.room.iconUrl ?? '', /^\/api\/rooms\/[^/]+\/icon\?v=/);
  const firstUrl = firstRoom.room.iconUrl ?? '';

  const served = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.match(
    served.headers.get('cache-control') ?? '',
    /private, max-age=31536000, immutable/,
  );
  const iconEtag = served.headers.get('etag');
  assert.ok(iconEtag, 'the room icon response carries an ETag');
  assert.deepEqual([...new Uint8Array(await served.arrayBuffer())], [...first]);
  const iconNotModified = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: bobSession.cookie, 'If-None-Match': iconEtag! },
  });
  assert.equal(iconNotModified.status, 304);
  assert.equal((await iconNotModified.arrayBuffer()).byteLength, 0);

  const outsider = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: carolSession.cookie },
  });
  assert.equal(outsider.status, 404);

  const second = pngBytes(240, 240, 9);
  const replaced = await uploadIcon(context, aliceSession.cookie, room.id, second);
  assert.equal(replaced.status, 200);
  const secondRoom = (await replaced.json()) as { room: Room };
  assert.ok(secondRoom.room.iconUrl);
  assert.notEqual(secondRoom.room.iconUrl, firstUrl);
  const replacedBytes = await fetch(`${context.baseUrl}${secondRoom.room.iconUrl ?? ''}`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.deepEqual([...new Uint8Array(await replacedBytes.arrayBuffer())], [...second]);

  const html = await uploadIcon(
    context,
    aliceSession.cookie,
    room.id,
    new TextEncoder().encode('<html><script>alert(1)</script></html>'),
    'image/png',
  );
  assert.equal(html.status, 415);

  const empty = await uploadIcon(context, aliceSession.cookie, room.id, new Uint8Array(0));
  assert.equal(empty.status, 400);

  const makePublic = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { isPrivate: false },
  });
  assert.equal(makePublic.status, 200);
  const publicIcon = await fetch(`${context.baseUrl}${secondRoom.room.iconUrl ?? ''}`, {
    headers: { Cookie: carolSession.cookie },
  });
  assert.equal(publicIcon.status, 200);

  const removed = await request(context, `/api/rooms/${room.id}/icon`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(removed.status, 200);
  assert.equal((removed.body as { room: Room }).room.iconUrl, null);
  const missing = await fetch(`${context.baseUrl}${firstUrl}`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(missing.status, 404);

  await uploadIcon(context, aliceSession.cookie, room.id, pngBytes(240, 240, 5));
  await request(context, `/api/rooms/${room.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  const iconDir = path.join(context.app.config.uploadsDir, 'room-icons');
  assert.equal(fs.existsSync(iconDir) ? fs.readdirSync(iconDir).filter((name) => name.startsWith(room.id)).length : 0, 0);
});

test('room info: an icon over the cap is refused', async (t) => {
  const context = await createTestApp({ maxRoomIconBytes: 64 });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'tiny', 'Tiny', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));

  const tooBig = await uploadIcon(context, session.cookie, room.id, pngBytes(240, 240, 7));
  assert.equal(tooBig.status, 413);
});

test('room info: a direct message is read-only', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  await makeUser(context, 'admin', { role: 'admin' });
  const aliceSession = await login(context, 'alice');
  const adminSession = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const created = await request(context, '/api/dms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { userId: bob.id },
  });
  assert.equal(created.status, 201);
  const dm = (created.body as { room: Room }).room;

  const info = await request(context, `/api/rooms/${dm.id}/info`, { cookie: aliceSession.cookie });
  assert.equal(info.status, 200);
  assert.equal((info.body as { room: Room }).room.kind, 'dm');
  assert.equal((info.body as { canEdit: boolean }).canEdit, false);

  const patched = await request(context, `/api/rooms/${dm.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { displayName: 'Not a channel' },
  });
  assert.equal(patched.status, 400);

  const icon = await uploadIcon(context, aliceSession.cookie, dm.id, pngBytes());
  assert.equal(icon.status, 400);

  const deleted = await request(context, `/api/rooms/${dm.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(deleted.status, 400);

  const adminDmAi = await request(context, `/api/rooms/${dm.id}/ai`, {
    cookie: adminSession.cookie,
  });
  assert.equal(adminDmAi.status, 404, 'a DM AI state stays private to its participants');
});

test('room info: updates are broadcast to subscribers and deletion closes the room', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'signals', 'Signals', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const socket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(socket));
  await subscribe(socket, room.id);

  const updateEvent = waitForEvent(socket, (event) => event.type === 'room_updated');
  const updated = await request(context, `/api/rooms/${room.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { displayName: 'Signals HQ', topic: 'the signal room' },
  });
  assert.equal(updated.status, 200);
  const event = await updateEvent;
  assert.equal(event.room?.displayName, 'Signals HQ');
  assert.equal(event.room?.topic, 'the signal room');
  assert.equal(event.room?.isPrivate, true);

  const deleted = waitForEvent(socket, (next) => next.type === 'room_deleted');
  const removal = await request(context, `/api/rooms/${room.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(removal.status, 200);
  assert.equal((await deleted).roomId, room.id);
  const listed = await request(context, '/api/rooms', { cookie: bobSession.cookie });
  assert.equal(
    (listed.body as { rooms: Room[] }).rooms.some((entry) => entry.id === room.id),
    false,
  );
});

test('room info: a missing joined flag is read as joined', () => {
  assert.equal(isJoined({ joined: true }), true);
  assert.equal(isJoined({ joined: false }), false);
  assert.equal(isJoined({}), true);
});
