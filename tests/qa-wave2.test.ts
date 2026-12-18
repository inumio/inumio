import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  type TestContext,
} from './helpers.js';
import { repoRoot } from '../src/server/config.js';
import { isBotMentioned } from '../src/ai/gate.js';
import {
  MESSAGE_MAX,
  messageCharacterCount,
  messageLengthProblem,
} from '../src/shared/messages.js';

function pngBytes(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = index % 256;
    png.data[index + 1] = 80;
    png.data[index + 2] = 160;
    png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function uploadEmoji(
  context: TestContext,
  cookie: string,
  input: { name: string; aliases?: string[]; bytes: Uint8Array; contentType?: string },
): Promise<{
  status: number;
  body: { emoji?: { width: number | null; height: number | null; mime: string }; error?: string };
}> {
  const response = await fetch(`${context.baseUrl}/api/admin/emoji`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': input.contentType ?? 'image/png',
      'X-Inumio-Emoji-Name': input.name,
      'X-Inumio-Emoji-Aliases': (input.aliases ?? []).join(','),
    },
    body: input.bytes as unknown as BodyInit,
  });
  const body = (await response.json().catch(() => ({}))) as {
    emoji?: { width: number | null; height: number | null; mime: string };
    error?: string;
  };
  return { status: response.status, body };
}

async function uploadFile(
  context: TestContext,
  cookie: string,
  roomId: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
): Promise<{ id: string; url: string; size: number }> {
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
  const body = (await response.json()) as {
    upload: { id: string; url: string; size: number };
  };
  return body.upload;
}

test('F-06 PNG emoji metadata uses the IHDR 32-bit dimensions', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  const adminSession = await login(context, 'root');

  for (const [width, height] of [
    [1, 1],
    [100, 50],
    [64, 64],
    [1024, 1024],
  ] as const) {
    const uploaded = await uploadEmoji(context, adminSession.cookie, {
      name: `png${width}x${height}`,
      bytes: pngBytes(width, height),
      contentType: 'image/png',
    });
    assert.equal(uploaded.status, 201);
    assert.equal(uploaded.body.emoji?.width, width, `width for ${width}x${height}`);
    assert.equal(uploaded.body.emoji?.height, height, `height for ${width}x${height}`);
    assert.equal(uploaded.body.emoji?.mime, 'image/png');
  }

  const jpeg = await sharp({
    create: { width: 120, height: 80, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .jpeg()
    .toBuffer();
  const jpegUpload = await uploadEmoji(context, adminSession.cookie, {
    name: 'jpegdim',
    bytes: jpeg,
    contentType: 'image/jpeg',
  });
  assert.equal(jpegUpload.body.emoji?.width, 120);
  assert.equal(jpegUpload.body.emoji?.height, 80);

  const webp = await sharp({
    create: { width: 70, height: 30, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .webp()
    .toBuffer();
  const webpUpload = await uploadEmoji(context, adminSession.cookie, {
    name: 'webpdim',
    bytes: webp,
    contentType: 'image/webp',
  });
  assert.equal(webpUpload.body.emoji?.width, 70);
  assert.equal(webpUpload.body.emoji?.height, 30);

  const gif = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', 'catjam.gif'));
  const gifMeta = await sharp(gif).metadata();
  const gifUpload = await uploadEmoji(context, adminSession.cookie, {
    name: 'gifdim',
    bytes: gif,
    contentType: 'image/gif',
  });
  assert.equal(gifUpload.body.emoji?.width, gifMeta.width);
  assert.equal(gifUpload.body.emoji?.height, gifMeta.height);
});

test('F-19 custom emoji names and aliases cannot shadow standard shortcodes', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  const adminSession = await login(context, 'root');

  const nameCollision = await uploadEmoji(context, adminSession.cookie, {
    name: 'smile',
    bytes: pngBytes(16, 16),
  });
  assert.equal(nameCollision.status, 409);
  assert.match(nameCollision.body.error ?? '', /standard emoji/);
  const aliasCollision = await uploadEmoji(context, adminSession.cookie, {
    name: 'not-a-standard',
    aliases: ['heart'],
    bytes: pngBytes(16, 16),
  });
  assert.equal(aliasCollision.status, 409);
  assert.match(aliasCollision.body.error ?? '', /standard emoji/);

  const valid = await uploadEmoji(context, adminSession.cookie, {
    name: 'qacat',
    aliases: ['qa_kitty', 'qameow'],
    bytes: pngBytes(16, 16),
  });
  assert.equal(valid.status, 201);
});

test('F-07 message length rules count UTF-16 units and block at 8001', async (t) => {
  assert.equal(messageCharacterCount('  hello  '), 5);
  assert.equal(messageLengthProblem('x'.repeat(MESSAGE_MAX)), null);
  assert.match(messageLengthProblem('x'.repeat(MESSAGE_MAX + 1)) ?? '', /at most 8000/);
  assert.equal(messageCharacterCount('😀'.repeat(4000)), 8000);
  assert.match(messageLengthProblem('😀'.repeat(4001)) ?? '', /at most 8000/);

  const context = await createTestApp({
    messageRateLimit: { limit: 100, windowMs: 10_000 },
  });
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'length-room', 'Length Room', [alice]);
  const session = await login(context, 'alice');

  const tooLong = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'x'.repeat(8001) },
  });
  assert.equal(tooLong.status, 413);
  const allowed = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'x'.repeat(8000) },
  });
  assert.equal(allowed.status, 201);
  const message = (allowed.body as { message: { id: string } }).message;
  const edited = await request(context, `/api/messages/${message.id}`, {
    method: 'PATCH',
    cookie: session.cookie,
    body: { body: 'x'.repeat(8001) },
  });
  assert.equal(edited.status, 413);
});

test('F-08 empty max-embed is refused while explicit 0 is a saved choice', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  const adminSession = await login(context, 'root');

  for (const value of ['', 'five', '5', null]) {
    const invalid = await request(context, '/api/admin/chat/media', {
      method: 'PATCH',
      cookie: adminSession.cookie,
      body: { allowImages: true, allowVideo: true, allowText: true, maxEmbedBytes: value },
    });
    assert.equal(invalid.status, 400, `value ${String(value)} should be refused`);
  }
  const zero = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { allowImages: true, allowVideo: true, allowText: true, maxEmbedBytes: 0 },
  });
  assert.equal(zero.status, 200);
  assert.equal((zero.body as { settings: { maxEmbedBytes: number } }).settings.maxEmbedBytes, 0);
  const fiveMb = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { maxEmbedBytes: 5 * 1024 * 1024 },
  });
  assert.equal(fiveMb.status, 200);
  assert.equal(
    (fiveMb.body as { settings: { maxEmbedBytes: number } }).settings.maxEmbedBytes,
    5 * 1024 * 1024,
  );
});

test('F-20 bot identity settings validate length, control characters and alias shape', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'root', { role: 'admin' });
  const adminSession = await login(context, 'root');

  const invalid: Array<{ label: string; values: Record<string, unknown>; field: string }> = [
    { label: 'empty bot name', values: { AI_Bot_Display_Name: '' }, field: 'AI_Bot_Display_Name' },
    {
      label: 'long bot name',
      values: { AI_Bot_Display_Name: 'a'.repeat(81) },
      field: 'AI_Bot_Display_Name',
    },
    {
      label: 'control char bot name',
      values: { AI_Bot_Display_Name: 'bad\u0001name' },
      field: 'AI_Bot_Display_Name',
    },
    {
      label: 'too many aliases',
      values: {
        AI_Bot_Mention_Aliases: Array.from({ length: 13 }, (_, index) => `alias${index}`).join(
          ', ',
        ),
      },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'bad alias punctuation',
      values: { AI_Bot_Mention_Aliases: 'bad alias!' },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'long alias',
      values: { AI_Bot_Mention_Aliases: 'a'.repeat(200) },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'duplicate alias',
      values: { AI_Bot_Mention_Aliases: 'qbot, QBot' },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'alias equals bot username',
      values: { AI_Bot_Mention_Aliases: 'Inumio' },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'alias equals per-message alias',
      values: { AI_Bot_Mention_Aliases: 'helper', AI_Bot_Alias: 'HELPER' },
      field: 'AI_Bot_Mention_Aliases',
    },
    {
      label: 'long bot alias',
      values: { AI_Bot_Alias: 'a'.repeat(81) },
      field: 'AI_Bot_Alias',
    },
    {
      label: 'control char bot alias',
      values: { AI_Bot_Alias: 'bad\u0007alias' },
      field: 'AI_Bot_Alias',
    },
  ];
  for (const entry of invalid) {
    const response = await request(context, '/api/admin/ai/settings', {
      method: 'PATCH',
      cookie: adminSession.cookie,
      body: { values: entry.values },
    });
    assert.equal(response.status, 400, entry.label);
    assert.match((response.body as { error?: string }).error ?? '', new RegExp(entry.field), entry.label);
  }

  const valid = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: {
      values: {
        AI_Bot_Display_Name: 'Q Bot',
        AI_Bot_Mention_Aliases: ' qbot , helper\n sidekick ',
        AI_Bot_Alias: '',
      },
    },
  });
  assert.equal(valid.status, 200);
  const values = (valid.body as { values: Record<string, string> }).values;
  assert.equal(values.AI_Bot_Display_Name, 'Q Bot');
  assert.equal(values.AI_Bot_Mention_Aliases, 'qbot, helper, sidekick');
  assert.equal(values.AI_Bot_Alias, '');

  const bot = {
    id: 'bot',
    username: 'inumio',
    displayName: 'Q Bot',
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };
  assert.equal(isBotMentioned('hey @qbot are you there?', bot, values.AI_Bot_Mention_Aliases ?? ''), true);
  assert.equal(isBotMentioned('hey @helper are you there?', bot, values.AI_Bot_Mention_Aliases ?? ''), true);
  assert.equal(isBotMentioned('hey @qbotx are you there?', bot, values.AI_Bot_Mention_Aliases ?? ''), false);
});

test('F-12 abandoned uploads stay hidden, readable only by uploader, and expire on the TTL', async (t) => {
  const context = await createTestApp({ pendingUploadTtlMs: 60_000 });
  t.after(() => destroyTestApp(context));
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'upload-room', 'Upload Room', [alice, bob], { isPrivate: false });
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');

  const orphan = await uploadFile(
    context,
    aliceSession.cookie,
    room.id,
    'orphan.txt',
    'text/plain',
    Buffer.from('orphan'),
  );
  const listed = await request(context, `/api/rooms/${room.id}/files`, {
    cookie: bobSession.cookie,
  });
  assert.equal(listed.status, 200);
  const surface = listed.body as {
    files: Array<{ id: string }>;
    channelBytes: number;
  };
  assert.equal(surface.files.length, 0);
  assert.equal(surface.channelBytes, 0);
  assert.equal(
    (
      await fetch(`${context.baseUrl}/uploads/${orphan.id}`, {
        headers: { Cookie: aliceSession.cookie },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await fetch(`${context.baseUrl}/uploads/${orphan.id}`, {
        headers: { Cookie: bobSession.cookie },
      })
    ).status,
    404,
  );

  const attachedFile = await uploadFile(
    context,
    aliceSession.cookie,
    room.id,
    'attached.txt',
    'text/plain',
    Buffer.from('attached'),
  );
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'caption', uploadIds: [attachedFile.id] },
  });
  assert.equal(posted.status, 201);

  const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  context.app.db
    .prepare('UPDATE uploads SET created_at = ? WHERE id IN (?, ?)')
    .run(old, orphan.id, attachedFile.id);
  const afterList = await request(context, `/api/rooms/${room.id}/files`, {
    cookie: aliceSession.cookie,
  });
  const afterSurface = afterList.body as {
    files: Array<{ id: string; messageId: string | null }>;
    channelBytes: number;
  };
  assert.deepEqual(
    afterSurface.files.map((file) => file.id),
    [attachedFile.id],
  );
  assert.equal(afterSurface.channelBytes, attachedFile.size);
  assert.equal(
    (
      await fetch(`${context.baseUrl}/uploads/${orphan.id}`, {
        headers: { Cookie: aliceSession.cookie },
      })
    ).status,
    404,
  );
  const orphanRow = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM uploads WHERE id = ?')
    .get(orphan.id) as { n: number };
  assert.equal(orphanRow.n, 0);
});
