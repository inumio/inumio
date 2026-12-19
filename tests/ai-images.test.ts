import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import { repoRoot } from '../src/server/config.js';
import { findRichLinks } from '../src/shared/richtext.js';
import { fetchGuardedImage, type ImageTransport } from '../src/ai/image-fetch.js';
import { createUpload, insertMessage } from '../src/server/store.js';
import { markAiBot } from '../src/server/bot-identity.js';
import type { Message } from '../src/shared/types.js';

const png = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', '3hearts.png'));
const catjam = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', 'catjam.gif'));
const ONE_PIXEL_URL = 'https://203.0.113.10/image.png';

async function mockEngine(options: { rejectAssistantImages?: boolean } = {}): Promise<{
  baseUrl: string;
  requests: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        requests.push(payload as Record<string, unknown>);
        const assistantImage = (payload.messages ?? []).some(
          (message) =>
            message.role === 'assistant' &&
            Array.isArray(message.content) &&
            message.content.some(
              (part) => (part as { type?: string }).type === 'image_url',
            ),
        );
        if (assistantImage && options.rejectAssistantImages) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message: 'Image in assistant message is not supported',
                type: 'invalid_request_error',
                code: 'invalid_request_error',
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'acme ready' }, finish_reason: 'stop' }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function aiConfig(baseUrl: string) {
  return {
    enabled: true,
    baseUrl,
    apiKey: 'test-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: '',
    searchEnabled: false,
    mcpToken: '',
  };
}

function imageTransport(
  calls: Array<{ url: string; address: string }>,
  respond: ImageTransport = async () => ({
    status: 200,
    headers: { 'content-type': 'image/png' },
    body: png,
  }),
): ImageTransport {
  return async (input) => {
    calls.push({ url: input.url.href, address: input.address });
    return respond(input);
  };
}

async function uploadEmoji(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  name: string,
  aliases: string[],
): Promise<void> {
  const response = await fetch(`${context.baseUrl}/api/admin/emoji`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'image/gif',
      'X-Inumio-Emoji-Name': name,
      'X-Inumio-Emoji-Aliases': aliases.join(','),
    },
    body: catjam as unknown as BodyInit,
  });
  assert.equal(response.status, 201);
}

async function uploadRoomImage(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  filename: string,
  mime = 'image/png',
  bytes: Uint8Array = png,
): Promise<string> {
  const response = await fetch(`${context.baseUrl}/api/rooms/${roomId}/uploads`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': mime,
      'X-File-Name': filename,
    },
    body: bytes as unknown as BodyInit,
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { upload: { id: string } };
  return body.upload.id;
}

function imageRequest(requests: Array<Record<string, unknown>>): {
  batch: Array<
    { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
  >;
  imageParts: Array<{ type: 'image_url'; image_url: { url: string } }>;
} {
  const payload = requests[0] as { messages: Array<{ content: unknown }> };
  const content = payload.messages.map((message) => message.content);
  const found = content.find(Array.isArray) as
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >
    | undefined;
  const batch =
    found ??
    ([] as Array<
      { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
    >);
  return {
    batch,
    imageParts: batch.filter(
      (part): part is { type: 'image_url'; image_url: { url: string } } =>
        part.type === 'image_url',
    ),
  };
}

test('vision resolves custom emoji names and aliases, skips standard emoji, and orders attachments, emoji then URLs', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    { visionFetch: imageTransport(calls) },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  await uploadEmoji(context, session.cookie, ':CatJam:', ['whitecat']);
  const attachmentId = await uploadRoomImage(context, session.cookie, room.id, 'attachment.png');
  const ai = (context.app as unknown as { config: { ai: { uploadsDir: string } } }).config.ai;
  ai.uploadsDir = context.dir + '/uploads';

  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: {
      body: `:catjam: :whitecat: :smile: ${ONE_PIXEL_URL}`,
      uploadIds: [attachmentId],
    },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what do these show?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const { batch, imageParts } = imageRequest(engine.requests);
  assert.equal(imageParts.length, 4);
  assert.deepEqual(
    batch.map((part) => (part.type === 'text' ? part.text : '[image]')),
    [
      'admin: :catjam: :whitecat: :smile: https://203.0.113.10/image.png',
      'Image 1 — attachment.png',
      '[image]',
      'Image 2 — :catjam:',
      '[image]',
      'Image 3 — :whitecat:',
      '[image]',
      `Image 4 — ${ONE_PIXEL_URL}`,
      '[image]',
    ],
  );
  assert.equal(calls.length, 1, 'the URL is fetched once');
  assert.equal(calls[0]?.address, '203.0.113.10');
  assert.equal(batch.some((part) => part.type === 'text' && part.text.includes(':smile:') && part.text.startsWith('Image')), false);
});

test('vision converts WebP attachments and URLs before forwarding them to the engine', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const webp = await sharp(png).webp().toBuffer();
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    {
      visionFetch: imageTransport(calls, async () => ({
        status: 200,
        headers: { 'content-type': 'image/webp' },
        body: webp,
      })),
    },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const attachmentId = await uploadRoomImage(
    context,
    session.cookie,
    room.id,
    'attachment.webp',
    'image/webp',
    webp,
  );
  const ai = (context.app as unknown as { config: { ai: { uploadsDir: string } } }).config.ai;
  ai.uploadsDir = context.dir + '/uploads';
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: `what is this? ${ONE_PIXEL_URL}`, uploadIds: [attachmentId] },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what do these show?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const { batch, imageParts } = imageRequest(engine.requests);
  assert.equal(imageParts.length, 2);
  assert.ok(
    imageParts.every((part) => /^data:image\/(png|jpeg);base64,/.test(part.image_url.url)),
    'WebP bytes are converted to a format the engine can load',
  );
  assert.ok(imageParts.every((part) => !part.image_url.url.startsWith('data:image/webp')));
  assert.deepEqual(
    batch.map((part) => (part.type === 'text' ? part.text : '[image]')),
    [
      `admin: what is this? ${ONE_PIXEL_URL}`,
      'Image 1 — attachment.webp',
      '[image]',
      `Image 2 — ${ONE_PIXEL_URL}`,
      '[image]',
    ],
  );
  assert.equal(calls.length, 1);
});

test('an unreadable WebP is skipped instead of poisoning the reply', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const webp = await sharp(png).webp().toBuffer();
  const broken = Buffer.concat([webp.subarray(0, 12), Buffer.from('not a webp body')]);
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    {
      visionFetch: imageTransport(calls, async () => ({
        status: 200,
        headers: { 'content-type': 'image/webp' },
        body: broken,
      })),
    },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: `look at ${ONE_PIXEL_URL} please` },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what is in the image?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const body = asked.body as { messages: Message[] };
  assert.equal(body.messages.length, 2, 'the user turn and the bot reply both land');
  assert.equal(body.messages[1]?.author.username, 'inumio');
  assert.equal(imageRequest(engine.requests).imageParts.length, 0);
  assert.equal(calls.length, 1);
});

test('guarded image fetch refuses unsafe schemes, userinfo, private/link-local addresses, non-rasters, oversize and timeout', async () => {
  const calls: Array<{ url: string; address: string }> = [];
  const transport = imageTransport(calls);
  const refused = async (url: string, reason: RegExp): Promise<void> => {
    await assert.rejects(fetchGuardedImage(url, 20_000, { transport }), reason);
  };
  await refused('ftp://203.0.113.10/x.png', /scheme not allowed/);
  await refused('file:///etc/passwd', /scheme not allowed/);
  await refused('https://user:pass@203.0.113.10/x.png', /userinfo not allowed/);
  for (const url of [
    'http://127.0.0.1/x.png',
    'http://192.168.1.1/x.png',
    'http://172.16.0.1/x.png',
    'http://192.168.1.1/x.png',
    'http://169.254.169.254/x.png',
    'http://0.0.0.0/x.png',
    'http://224.0.0.1/x.png',
    'http://[::1]/x.png',
    'http://[fc00::1]/x.png',
    'http://[fe80::1]/x.png',
    'http://[::ffff:127.0.0.1]/x.png',
  ]) {
    await refused(url, /blocked address/);
  }
  assert.equal(calls.length, 0, 'no transport call is made for a refused URL');

  const redirect = await fetchGuardedImage('http://203.0.113.10/redirect.png', 20_000, {
    transport: async (input) => {
      calls.push({ url: input.url.href, address: input.address });
      return {
        status: 302,
        headers: { location: 'http://127.0.0.1/private.png' },
        body: new Uint8Array(),
      };
    },
  }).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.match(String(redirect), /blocked address/);
  assert.equal(calls.length, 1, 'the redirect target is validated before a second request');

  const html = await fetchGuardedImage('http://203.0.113.10/page', 20_000, {
    transport: async (input) => {
      calls.push({ url: input.url.href, address: input.address });
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: new TextEncoder().encode('<!doctype html><script>alert(1)</script>'),
      };
    },
  }).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.match(String(html), /not a raster image/);

  const svg = await fetchGuardedImage('http://203.0.113.10/image.svg', 20_000, {
    transport: async (input) => {
      calls.push({ url: input.url.href, address: input.address });
      return {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
        body: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      };
    },
  }).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.match(String(svg), /not a raster image/);

  const oversize = await fetchGuardedImage('http://203.0.113.10/large.png', 100, {
    transport: async (input) => {
      calls.push({ url: input.url.href, address: input.address });
      return {
        status: 200,
        headers: { 'content-type': 'image/png' },
        body: png,
      };
    },
  }).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.match(String(oversize), /too large/);

  const timedOut = await fetchGuardedImage('http://203.0.113.10/slow.png', 20_000, {
    transport: async () => new Promise(() => {}),
    timeoutMs: 20,
  }).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.match(String(timedOut), /timeout/);

  const ok = await fetchGuardedImage('http://203.0.113.10/ok.png', 20_000, { transport });
  assert.equal(ok.mime, 'image/png');
  assert.equal(ok.bytes.length, png.length);
});

test('vision fetches a repeated URL once, stops at the cap and does not fetch beyond it', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    { visionFetch: imageTransport(calls) },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });
  const limited = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Vision_Max_Images: 2 } },
  });
  assert.equal(limited.status, 200);
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: {
      body: 'https://203.0.113.10/a.png https://203.0.113.10/a.png https://203.0.113.10/b.png',
    },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what are these?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const { imageParts } = imageRequest(engine.requests);
  assert.equal(imageParts.length, 2, 'the image cap is enforced');
  assert.equal(calls.length, 1, 'the repeated URL is fetched only once');
  assert.equal(calls[0]?.url, 'https://203.0.113.10/a.png');
});

test('the assistant\'s own image replies are not forwarded as assistant image parts', async (t) => {
  const engine = await mockEngine({ rejectAssistantImages: true });
  const context = await createTestApp({ ai: aiConfig(engine.baseUrl) });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const bot = await makeUser(context, 'inumio', { displayName: 'Inumio' });
  markAiBot(context.app.db, bot.id);
  const room = makeRoom(context, 'general', 'General', [admin, bot]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });
  // The test app's AI config is replaced by the mock; point vision at the test uploads dir.
  const ai = (context.app as unknown as { config: { ai: { uploadsDir: string } } }).config.ai;
  ai.uploadsDir = context.dir + '/uploads';

  // Only one image slot: the assistant's older picture must not use it up.
  const limited = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Vision_Max_Images: 1 } },
  });
  assert.equal(limited.status, 200);

  const humanUpload = await uploadRoomImage(context, session.cookie, room.id, 'human.png');
  const humanPost = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'what is this?', uploadIds: [humanUpload] },
  });
  assert.equal(humanPost.status, 201);

  fs.writeFileSync(path.join(context.dir, 'uploads', 'bot-image.png'), png);
  const botUpload = createUpload(context.app.db, {
    roomId: room.id,
    userId: bot.id,
    filename: 'inumio-1.png',
    mime: 'image/png',
    size: png.length,
    storedName: 'bot-image.png',
  });
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: bot.id,
    body: 'a cat I drew',
    uploadIds: [botUpload.id],
  });

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'say OK' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));

  const payload = engine.requests[0] as {
    messages: Array<{ role: string; content: unknown }>;
  };
  const assistant = payload.messages.find((message) => message.role === 'assistant');
  assert.ok(assistant, 'the bot\'s earlier reply is still in the transcript');
  assert.equal(typeof assistant.content, 'string', 'no image parts on an assistant message');
  assert.match(assistant.content as string, /a cat I drew/);
  const imageMessages = payload.messages.filter((message) => Array.isArray(message.content));
  assert.equal(imageMessages.length, 1);
  assert.equal(imageMessages[0]?.role, 'user');
  const imageParts = (imageMessages[0]?.content as Array<{ type?: string }>).filter(
    (part) => part.type === 'image_url',
  );
  assert.equal(imageParts.length, 1, 'the human image is forwarded within the cap');
  assert.match(JSON.stringify(payload.messages), /Image 1 — human\.png/);
});

test('bot and system messages are not scanned for image URLs, and vision off starts no fetch', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    { visionFetch: imageTransport(calls) },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const bot = await makeUser(context, 'inumio', { displayName: 'Inumio' });
  markAiBot(context.app.db, bot.id);
  const system = await makeUser(context, 'system', { displayName: 'System' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  insertMessage(context.app.db, {
    roomId: room.id,
    userId: bot.id,
    body: 'https://203.0.113.10/bot.png',
  });
  insertMessage(context.app.db, {
    roomId: room.id,
    userId: system.id,
    body: 'https://203.0.113.10/system.png',
  });
  const first = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'anything here?' },
  });
  assert.equal(first.status, 200);
  assert.equal(calls.length, 0, 'bot and system bodies are not scanned');
  const firstRequest = imageRequest(engine.requests);
  assert.equal(firstRequest.imageParts.length, 0);

  const off = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Vision_Enabled: false } },
  });
  assert.equal(off.status, 200);
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'https://203.0.113.10/human.png' },
  });
  const second = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'and now?' },
  });
  assert.equal(second.status, 200);
  assert.equal(calls.length, 0, 'vision off starts no fetch');
});

test('a failed image URL fetch is skipped and the reply still succeeds', async (t) => {
  const engine = await mockEngine();
  const calls: Array<{ url: string; address: string }> = [];
  const context = await createTestApp(
    { ai: aiConfig(engine.baseUrl) },
    {
      visionFetch: imageTransport(calls, async () => {
        throw new Error('network down');
      }),
    },
  );
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'look at https://203.0.113.10/broken.png please' },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what is in the image?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const body = asked.body as { messages: Message[] };
  assert.equal(body.messages.length, 2, 'the user turn and the bot reply both land');
  assert.equal(body.messages[1]?.author.username, 'inumio');
  assert.equal(calls.length, 1);
  const { imageParts } = imageRequest(engine.requests);
  assert.equal(imageParts.length, 0, 'the failed image is skipped');
});

test('shared richtext exposes link offsets for image URL resolution', () => {
  const body = '`see https://203.0.113.10/a.png and [b](https://203.0.113.10/b.png)`';
  const links = findRichLinks(body);
  assert.deepEqual(
    links.map((link) => ({ href: link.href, start: link.start, end: link.end })),
    [
      { href: 'https://203.0.113.10/a.png', start: 5, end: 31 },
      { href: 'https://203.0.113.10/b.png', start: 36, end: 67 },
    ],
  );
});
