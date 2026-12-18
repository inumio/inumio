import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  TEST_PASSWORD,
} from './helpers.js';
import type { Room } from '../src/shared/types.js';

test('R12/R13: admin routes check roles inside the handler', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Ada' });
  const member = await makeUser(context, 'member', { role: 'member', displayName: 'Mia' });
  const room = makeRoom(context, 'existing', 'Existing', [admin, member]);
  const adminSession = await login(context, 'admin');
  const memberSession = await login(context, 'member');
  t.after(() => destroyTestApp(context));

  const anonymous = await request(context, '/api/admin/users');
  assert.equal(anonymous.status, 401);

  const memberList = await request(context, '/api/admin/users', { cookie: memberSession.cookie });
  assert.equal(memberList.status, 403);

  const memberCreate = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: memberSession.cookie,
    body: { name: 'nope', displayName: 'Nope' },
  });
  assert.equal(memberCreate.status, 403);

  const memberInvite = await request(context, `/api/admin/rooms/${room.id}/members`, {
    method: 'POST',
    cookie: memberSession.cookie,
    body: { userId: admin.id },
  });
  assert.equal(memberInvite.status, 403);

  const users = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(users.status, 200);
  assert.equal((users.body as { users: unknown[] }).users.length, 2);

  const createdRoom = await request(context, '/api/admin/rooms', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      name: 'project-x',
      displayName: 'Project X',
      topic: 'L1 admin room',
      isPrivate: true,
    },
  });
  assert.equal(createdRoom.status, 201);
  const newRoom = (createdRoom.body as { room: Room }).room;
  assert.equal(newRoom.name, 'project-x');
  assert.equal(newRoom.topic, 'L1 admin room');

  const memberRoomsBefore = await request(context, '/api/rooms', { cookie: memberSession.cookie });
  assert.equal(
    (memberRoomsBefore.body as { rooms: Room[] }).rooms.some((entry) => entry.id === newRoom.id),
    false,
  );

  const invited = await request(context, `/api/admin/rooms/${newRoom.id}/members`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { userId: member.id },
  });
  assert.equal(invited.status, 200);

  const memberRoomsAfter = await request(context, '/api/rooms', { cookie: memberSession.cookie });
  assert.equal(
    (memberRoomsAfter.body as { rooms: Room[] }).rooms.some((entry) => entry.id === newRoom.id),
    true,
  );

  const removed = await request(context, `/api/admin/rooms/${newRoom.id}/members/${member.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(removed.status, 200);

  const memberRoomsRemoved = await request(context, '/api/rooms', { cookie: memberSession.cookie });
  assert.equal(
    (memberRoomsRemoved.body as { rooms: Room[] }).rooms.some((entry) => entry.id === newRoom.id),
    false,
  );

  const renamed = await request(context, `/api/admin/rooms/${newRoom.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { displayName: 'Project X2', topic: null },
  });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as { room: Room }).room.displayName, 'Project X2');

  const deleted = await request(context, `/api/admin/rooms/${newRoom.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  const adminRooms = await request(context, '/api/admin/rooms', { cookie: adminSession.cookie });
  assert.equal(
    (adminRooms.body as { rooms: Room[] }).rooms.some((entry) => entry.id === newRoom.id),
    false,
  );

  const newUserPassword = 'new-user-password-123';
  const createdUser = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'newbie',
      displayName: 'New Bie',
      password: newUserPassword,
      role: 'member',
    },
  });
  assert.equal(createdUser.status, 201);
  const newUser = (createdUser.body as { user: { username: string } }).user;
  assert.equal(newUser.username, 'newbie');
  const newbieSession = await login(context, 'newbie', newUserPassword);
  assert.equal(newbieSession.user.role, 'member');

  const duplicate = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'NEWBIE',
      displayName: 'New Bie',
      password: newUserPassword,
      role: 'member',
    },
  });
  assert.equal(duplicate.status, 409);

  const reservedName = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {
      username: 'INUMIO',
      displayName: 'Not The Agent',
      password: newUserPassword,
      role: 'member',
    },
  });
  assert.equal(reservedName.status, 400);
  assert.match(
    (reservedName.body as { error?: string }).error ?? '',
    /reserved for the workspace assistant/,
  );

  const weak = await request(context, '/api/admin/users', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { username: 'weak', displayName: 'Weak', password: 'short' },
  });
  assert.equal(weak.status, 400);

  const lastAdmin = await request(context, `/api/admin/users/${admin.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { role: 'member' },
  });
  assert.equal(lastAdmin.status, 400);

  const promote = await request(context, `/api/admin/users/${member.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { role: 'admin', displayName: 'Mia Admin' },
  });
  assert.equal(promote.status, 200);
  assert.equal((promote.body as { user: { role: string } }).user.role, 'admin');

  const demote = await request(context, `/api/admin/users/${admin.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { role: 'member' },
  });
  assert.equal(demote.status, 200);

  // The old admin cookie is still a valid session but is no longer an admin.
  const afterDemote = await request(context, '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(afterDemote.status, 403);

  const passwordStillWorks = await login(context, 'admin', TEST_PASSWORD);
  assert.equal(passwordStillWorks.user.username, 'admin');
});
