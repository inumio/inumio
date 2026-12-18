import assert from 'node:assert/strict';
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
import { createRoom, findOrCreateDm, listRoomIdsForUser } from '../src/server/store.js';
import type { DirectorySnapshot, Room } from '../src/shared/types.js';

async function directoryOf(context: TestContext, cookie: string): Promise<DirectorySnapshot> {
  const response = await request(context, '/api/directory', { cookie });
  assert.equal(response.status, 200);
  return response.body as DirectorySnapshot;
}

async function roomsOf(context: TestContext, cookie: string): Promise<Room[]> {
  const response = await request(context, '/api/rooms', { cookie });
  assert.equal(response.status, 200);
  return (response.body as { rooms: Room[] }).rooms;
}

test('the Directory hides private channels from members but shows every channel to an admin', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const lobby = makeRoom(context, 'lobby', 'Lobby', [alice, bob], { isPrivate: false });
  const secret = makeRoom(context, 'secret', 'Secret', [alice], { isPrivate: true });
  const newcomer = await makeUser(context, 'newcomer', { displayName: 'Newcomer' });
  const dm = findOrCreateDm(context.app.db, alice.id, bob.id);
  await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const bobSession = await login(context, 'bob');
  const newcomerSession = await login(context, 'newcomer');
  const adminSession = await login(context, 'root');

  const anonymous = await request(context, '/api/directory');
  assert.equal(anonymous.status, 401);

  const adminView = await directoryOf(context, adminSession.cookie);
  const adminSecret = adminView.channels.find((room) => room.id === secret.id);
  assert.ok(adminSecret, 'an admin sees a private channel even without being a member');
  assert.equal(adminSecret.joined, false);
  assert.equal(adminSecret.memberCount, 1);
  assert.ok(
    adminView.channels.some((room) => room.id === lobby.id),
    'an admin sees public channels too',
  );
  assert.equal(
    adminView.channels.some((room) => room.id === dm.id),
    false,
    'direct messages stay out of the admin Directory as well',
  );

  const bobView = await directoryOf(context, bobSession.cookie);
  const bobLobby = bobView.channels.find((room) => room.id === lobby.id);
  assert.ok(bobLobby, 'a public channel is listed');
  assert.equal(bobLobby.joined, true);
  assert.equal(bobLobby.memberCount, 2);
  assert.equal(
    bobView.channels.some((room) => room.id === secret.id),
    false,
    'a private channel the viewer is not in is not listed',
  );
  assert.equal(
    bobView.channels.some((room) => room.id === dm.id),
    false,
    'direct messages are not discoverable in the Directory',
  );

  const newcomerView = await directoryOf(context, newcomerSession.cookie);
  const newcomerLobby = newcomerView.channels.find((room) => room.id === lobby.id);
  assert.ok(newcomerLobby, 'a new account can see public channels before joining');
  assert.equal(newcomerLobby.joined, false);
  assert.equal(newcomerLobby.memberCount, 2);
  assert.equal(
    newcomerView.channels.some((room) => room.id === secret.id),
    false,
    'the new account cannot see the private channel',
  );
  assert.equal(newcomerView.hasNew, false, 'channels that predate the account are not new');

  // A member still cannot join a private channel through the Directory.
  const joinSecret = await request(context, `/api/rooms/${secret.id}/join`, {
    method: 'POST',
    cookie: newcomerSession.cookie,
  });
  assert.equal(joinSecret.status, 403, 'private channels cannot be joined through the Directory');
  assert.equal(listRoomIdsForUser(context.app.db, newcomer.id).length, 0);

  const joinLobby = await request(context, `/api/rooms/${lobby.id}/join`, {
    method: 'POST',
    cookie: newcomerSession.cookie,
  });
  assert.equal(joinLobby.status, 200);
  const afterJoin = await directoryOf(context, newcomerSession.cookie);
  const joinedLobby = afterJoin.channels.find((room) => room.id === lobby.id);
  assert.equal(joinedLobby?.joined, true);
  assert.equal(joinedLobby?.memberCount, 3);
});

test('a newly created channel lights the hint per viewer until the Directory is seen', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const bobSession = await login(context, 'bob');
  const adminSession = await login(context, 'root');
  const first = await directoryOf(context, bobSession.cookie);
  assert.equal(first.hasNew, false, 'an empty Directory has nothing new');
  assert.equal((await directoryOf(context, adminSession.cookie)).hasNew, false);

  const stillEmpty = await directoryOf(context, bobSession.cookie);
  assert.equal(stillEmpty.hasNew, false);

  // A private channel Bob cannot see is not a Directory event for him, but an admin
  // sees every channel so it is new for the admin.
  const hidden = makeRoom(context, 'hidden', 'Hidden', [alice], { isPrivate: true });
  const afterPrivate = await directoryOf(context, bobSession.cookie);
  assert.equal(afterPrivate.hasNew, false);
  const afterPrivateAdmin = await directoryOf(context, adminSession.cookie);
  assert.equal(afterPrivateAdmin.hasNew, true);
  assert.ok(afterPrivateAdmin.channels.some((room) => room.id === hidden.id));

  const publicRoom = makeRoom(context, 'announcements', 'Announcements', [alice], {
    isPrivate: false,
  });
  const afterPublic = await directoryOf(context, bobSession.cookie);
  assert.equal(afterPublic.hasNew, true);
  assert.ok(afterPublic.channels.some((room) => room.id === publicRoom.id));

  const seen = await request(context, '/api/directory/seen', {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(seen.status, 200);
  assert.equal((seen.body as { hasNew: boolean }).hasNew, false);
  assert.equal((await directoryOf(context, bobSession.cookie)).hasNew, false);

  const later = createRoom(context.app.db, {
    name: 'later',
    displayName: 'Later',
    isPrivate: false,
    createdBy: alice.id,
  });
  const afterLater = await directoryOf(context, bobSession.cookie);
  assert.equal(afterLater.hasNew, true);
  assert.ok(afterLater.channels.some((room) => room.id === later.id));

  // The marker is per account: Alice has never cleared it, so Bob's visit is irrelevant.
  const aliceSession = await login(context, 'alice');
  assert.equal((await directoryOf(context, aliceSession.cookie)).hasNew, true);

  const anonymous = await request(context, '/api/directory/seen', { method: 'POST' });
  assert.equal(anonymous.status, 401);
});

test('joining and leaving moves a channel between the sidebar membership and the Directory', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'lobby', 'Lobby', [alice], { isPrivate: false });
  const bobSession = await login(context, 'bob');

  const beforeRooms = await roomsOf(context, bobSession.cookie);
  assert.equal(beforeRooms.find((entry) => entry.id === room.id)?.joined, false);
  assert.equal((await directoryOf(context, bobSession.cookie)).channels.find((entry) => entry.id === room.id)?.joined, false);

  const joined = await request(context, `/api/rooms/${room.id}/join`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(joined.status, 200);
  assert.equal((joined.body as { room: Room }).room.joined, true);

  const socket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(socket));
  await subscribe(socket, room.id);
  assert.equal((await roomsOf(context, bobSession.cookie)).find((entry) => entry.id === room.id)?.joined, true);
  assert.equal(
    (await directoryOf(context, bobSession.cookie)).channels.find((entry) => entry.id === room.id)?.joined,
    true,
  );

  const changed = waitForEvent(socket, (event) => event.type === 'rooms_changed');
  const left = await request(context, `/api/rooms/${room.id}/leave`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(left.status, 200);
  await changed;
  assert.equal((await roomsOf(context, bobSession.cookie)).find((entry) => entry.id === room.id)?.joined, false);
  assert.equal(
    (await directoryOf(context, bobSession.cookie)).channels.find((entry) => entry.id === room.id)?.joined,
    false,
  );
  assert.equal(listRoomIdsForUser(context.app.db, bob.id).length, 0);
});

test('an admin who leaves a private channel still finds it in the Directory and can rejoin', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { displayName: 'Root', role: 'admin' });
  const member = await makeUser(context, 'member', { displayName: 'Member' });
  const adminSession = await login(context, 'root');

  const created = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      name: 'private-room',
      displayName: 'Private Room',
      isPrivate: true,
      memberIds: [member.id],
    },
  });
  assert.equal(created.status, 201);
  const roomId = (created.body as { room: Room }).room.id;

  assert.equal(
    (await roomsOf(context, adminSession.cookie)).find((room) => room.id === roomId)?.joined,
    true,
    'the admin creator starts in the sidebar',
  );

  const left = await request(context, `/api/rooms/${roomId}/leave`, {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(left.status, 200);
  assert.equal(
    (await roomsOf(context, adminSession.cookie)).find((room) => room.id === roomId)?.joined,
    undefined,
    'leaving removes the channel from the sidebar collection',
  );

  const afterLeave = await directoryOf(context, adminSession.cookie);
  const listed = afterLeave.channels.find((room) => room.id === roomId);
  assert.ok(listed, 'the private channel returns to the admin Directory after leaving');
  assert.equal(listed.joined, false);
  assert.equal(listed.memberCount, 1);

  const rejoined = await request(context, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    cookie: adminSession.cookie,
  });
  assert.equal(rejoined.status, 200, 'an admin can rejoin a private channel from the Directory');
  assert.equal((rejoined.body as { room: Room }).room.joined, true);
  assert.equal(
    (await directoryOf(context, adminSession.cookie)).channels.find((room) => room.id === roomId)
      ?.joined,
    true,
  );
});

test('the Directory route is an SPA page and a created channel reaches every socket', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice', { displayName: 'Alice', role: 'admin' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const page = await fetch(`${context.baseUrl}/directory`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="directory-pane"/);

  const socket = await connectSocket(context, bobSession.cookie);
  t.after(() => closeSocket(socket));
  const created = waitForEvent(socket, (event) => event.type === 'rooms_changed');
  const response = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { name: 'new-channel', displayName: 'New Channel', isPrivate: false },
  });
  assert.equal(response.status, 201);
  await created;
  assert.equal((await directoryOf(context, bobSession.cookie)).hasNew, true);
});

