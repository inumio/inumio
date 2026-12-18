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
} from './helpers.js';
import type { Message } from '../src/shared/types.js';

test('R11: only the author can edit or delete a message', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'original wording' },
  });
  const message = (posted.body as { message: Message }).message;

  const bobEdit = await request(context, `/api/messages/${message.id}`, {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { body: 'hijacked' },
  });
  assert.equal(bobEdit.status, 404);

  const bobDelete = await request(context, `/api/messages/${message.id}`, {
    method: 'DELETE',
    cookie: bobSession.cookie,
  });
  assert.equal(bobDelete.status, 404);

  const edited = await request(context, `/api/messages/${message.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { body: 'edited wording' },
  });
  assert.equal(edited.status, 200);
  const editedMessage = (edited.body as { message: Message }).message;
  assert.equal(editedMessage.body, 'edited wording');
  assert.ok(editedMessage.editedAt);

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  const listed = (history.body as { messages: Message[] }).messages;
  assert.equal(listed.find((entry) => entry.id === message.id)?.body, 'edited wording');

  const deleted = await request(context, `/api/messages/${message.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(deleted.status, 200);

  const after = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: bobSession.cookie,
  });
  assert.equal(
    (after.body as { messages: Message[] }).messages.some((entry) => entry.id === message.id),
    false,
  );

  const editDeleted = await request(context, `/api/messages/${message.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { body: 'too late' },
  });
  assert.equal(editDeleted.status, 404);
});


test('edits and deletes are broadcast to the other client', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  const aliceSocket = await connectSocket(context, aliceSession.cookie);
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(aliceSocket);
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });
  await subscribe(aliceSocket, room.id);
  await subscribe(bobSocket, room.id);

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'before' },
  });
  const message = (posted.body as { message: Message }).message;

  const updatedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'message_updated' && event.message?.id === message.id,
  );
  await request(context, `/api/messages/${message.id}`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { body: 'after' },
  });
  const updated = await updatedEvent;
  assert.equal(updated.message?.body, 'after');
  assert.ok(updated.message?.editedAt);

  const deletedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'message_deleted' && event.messageId === message.id,
  );
  await request(context, `/api/messages/${message.id}`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  const deleted = await deletedEvent;
  assert.equal(deleted.messageId, message.id);
  assert.equal(deleted.roomId, room.id);
});

test('admins can moderate, and an upload can be removed while keeping its text', async (t) => {
  const context = await createTestApp();
  const alice = await makeUser(context, 'alice');
  const carol = await makeUser(context, 'carol');
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [alice, carol, admin]);
  const aliceSession = await login(context, 'alice');
  const carolSession = await login(context, 'carol');
  const adminSession = await login(context, 'root');
  t.after(() => destroyTestApp(context));

  async function uploadAndPost(caption: string): Promise<Message> {
    const uploaded = await fetch(`${context.baseUrl}/api/rooms/${room.id}/uploads`, {
      method: 'POST',
      headers: {
        Cookie: aliceSession.cookie,
        'Content-Type': 'image/png',
        'X-File-Name': encodeURIComponent('benjamin.png'),
      },
      body: new Uint8Array([137, 80, 78, 71]) as unknown as BodyInit,
    });
    assert.equal(uploaded.status, 201);
    const upload = (await uploaded.json()) as { upload: { id: string } };
    const posted = await request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie: aliceSession.cookie,
      body: { body: caption, uploadId: upload.upload.id },
    });
    assert.equal(posted.status, 201);
    return (posted.body as { message: Message }).message;
  }

  const message = await uploadAndPost('My cat named Benjamin');
  assert.ok(message.attachment);

  const detachByOther = await request(context, `/api/messages/${message.id}/attachment`, {
    method: 'DELETE',
    cookie: carolSession.cookie,
  });
  assert.equal(detachByOther.status, 404);

  const detached = await request(context, `/api/messages/${message.id}/attachment`, {
    method: 'DELETE',
    cookie: aliceSession.cookie,
  });
  assert.equal(detached.status, 200);
  const detachedMessage = (detached.body as { message: Message }).message;
  assert.equal(detachedMessage.body, 'My cat named Benjamin');
  assert.equal(detachedMessage.attachment, null);

  const adminMessage = await uploadAndPost('Moderated cat');
  const adminDetach = await request(context, `/api/messages/${adminMessage.id}/attachment`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(adminDetach.status, 200);
  assert.equal((adminDetach.body as { message: Message }).message.body, 'Moderated cat');

  const adminDelete = await request(context, `/api/messages/${adminMessage.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(adminDelete.status, 200);
});
