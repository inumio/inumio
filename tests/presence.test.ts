import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  waitForEvent,
} from './helpers.js';
import type { PublicUser, UserState } from '../src/shared/types.js';

const FAST_IDLE = { presenceIdleMs: 400, presenceSweepMs: 20 };

function statesFrom(body: unknown): UserState[] {
  return (body as { states: UserState[] }).states;
}

function stateOf(states: UserState[], user: PublicUser): UserState {
  const found = states.find((state) => state.userId === user.id);
  assert.ok(found, `missing state for ${user.username}`);
  return found;
}

test('presence snapshots follow socket lifecycle and activity', async (t) => {
  const context = await createTestApp({}, FAST_IDLE);
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const bobStates = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(bobStates, bob).status, 'online');
  assert.equal(stateOf(bobStates, alice).status, 'offline');

  const aliceSeenOnline = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'online',
    4000,
  );
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const online = await aliceSeenOnline;
  assert.equal(online.state?.displayName, 'Alice');
  assert.equal(online.state?.manualStatus, 'online');
  assert.ok(online.state?.lastActiveAt);

  const snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: aliceSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).status, 'online');
  assert.equal(stateOf(snapshot, bob).status, 'online');

  const aliceSeenOffline = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'offline',
    4000,
  );
  await closeSocket(aliceSocket);
  const offline = await aliceSeenOffline;
  assert.equal(offline.state?.status, 'offline');

  const after = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(after, alice).status, 'offline');
});

test('five idle minutes become Away and activity returns to Online', async (t) => {
  const context = await createTestApp({}, FAST_IDLE);
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const away = await waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'away',
    5000,
  );
  assert.equal(away.state?.manualStatus, 'online');

  const backOnline = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'online',
    4000,
  );
  aliceSocket.send(JSON.stringify({ type: 'activity' }));
  await backOnline;
  const snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).status, 'online');
});

test('manual status and profile changes are persisted and announced', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const awaySeen = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'away',
  );
  const away = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { status: 'away' },
  });
  assert.equal(away.status, 200);
  const awayState = (away.body as { state: UserState }).state;
  assert.equal(awayState.status, 'away');
  assert.equal(awayState.manualStatus, 'away');
  await awaySeen;

  // Activity does not erase an explicit Away choice.
  aliceSocket.send(JSON.stringify({ type: 'activity' }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const stillAway = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(stillAway, alice).status, 'away');

  const onlineSeen = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'online',
  );
  const online = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { status: 'online' },
  });
  assert.equal(online.status, 200);
  await onlineSeen;

  const offlineSeen = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'offline',
  );
  const offline = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { status: 'offline' },
  });
  assert.equal(offline.status, 200);
  assert.equal((offline.body as { state: UserState }).state.status, 'offline');
  await offlineSeen;

  const profileSeen = waitForEvent(
    bobSocket,
    (event) =>
      event.type === 'presence' &&
      event.state?.userId === alice.id &&
      event.state.statusText === 'Deep work',
  );
  const profile = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: {
      displayName: 'Alice Cooper',
      avatarColor: '#2de0a5',
      statusText: 'Deep work',
      status: 'online',
    },
  });
  assert.equal(profile.status, 200);
  const profileBody = profile.body as { user: PublicUser; state: UserState };
  assert.equal(profileBody.user.displayName, 'Alice Cooper');
  assert.equal(profileBody.user.avatarColor, '#2DE0A5');
  assert.equal(profileBody.state.statusText, 'Deep work');
  await profileSeen;

  const me = await request(context, '/api/me', { cookie: aliceSession.cookie });
  const meBody = me.body as { user: PublicUser; state: UserState };
  assert.equal(meBody.user.displayName, 'Alice Cooper');
  assert.equal(meBody.state.statusText, 'Deep work');
  assert.equal(meBody.state.manualStatus, 'online');
  assert.equal(meBody.state.status, 'online');

  const snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).displayName, 'Alice Cooper');
  assert.equal(stateOf(snapshot, alice).statusText, 'Deep work');

});

test('the account route validates input and only changes the caller', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const anonymous = await request(context, '/api/me', {
    method: 'PATCH',
    body: { displayName: 'Nobody' },
  });
  assert.equal(anonymous.status, 401);

  const empty = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { displayName: '   ' },
  });
  assert.equal(empty.status, 400);

  const noFields = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: {},
  });
  assert.equal(noFields.status, 400);

  const badColor = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { avatarColor: 'blue' },
  });
  assert.equal(badColor.status, 400);

  const badStatus = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { status: 'busy' },
  });
  assert.equal(badStatus.status, 400);

  const longStatus = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { statusText: 'x'.repeat(121) },
  });
  assert.equal(longStatus.status, 400);

  const bobChange = await request(context, '/api/me', {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { displayName: 'Bobby' },
  });
  assert.equal(bobChange.status, 200);
  assert.equal((bobChange.body as { user: PublicUser }).user.displayName, 'Bobby');

  const aliceMe = await request(context, '/api/me', { cookie: aliceSession.cookie });
  assert.equal((aliceMe.body as { user: PublicUser }).user.displayName, 'Alice');
  assert.equal((aliceMe.body as { user: PublicUser }).user.id, alice.id);
  assert.notEqual((aliceMe.body as { user: PublicUser }).user.id, bob.id);
});

test('logging out closes that session socket and marks the user offline', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const offlineSeen = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'offline',
    4000,
  );
  const logout = await request(context, '/api/auth/logout', {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(logout.status, 200);
  await offlineSeen;

  const snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).status, 'offline');
  assert.equal((await request(context, '/api/me', { cookie: aliceSession.cookie })).status, 401);
});

test('another live session keeps a user online after one session signs out', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const first = await login(context, 'alice');
  const second = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const firstSocket = await connectSocket(context, first.cookie);
  const secondSocket = await connectSocket(context, second.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(firstSocket);
    await closeSocket(secondSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  const logout = await request(context, '/api/auth/logout', { method: 'POST', cookie: first.cookie });
  assert.equal(logout.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 150));
  let snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).status, 'online', 'the second session still holds presence');

  const offlineSeen = waitForEvent(
    bobSocket,
    (event) => event.type === 'presence' && event.state?.userId === alice.id && event.state.status === 'offline',
    4000,
  );
  await closeSocket(secondSocket);
  await offlineSeen;
  snapshot = statesFrom(
    (await request(context, '/api/presence', { cookie: bobSession.cookie })).body,
  );
  assert.equal(stateOf(snapshot, alice).status, 'offline');
});
