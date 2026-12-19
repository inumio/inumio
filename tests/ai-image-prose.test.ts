import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createTestApp, destroyTestApp, login, makeRoom, makeUser, request } from './helpers.js';
import { imagePromptFromProse } from '../src/ai/image-prose.js';
import type { Message } from '../src/shared/types.js';

function imageRequest(body: string): string | undefined {
  return imagePromptFromProse(body, ['Inumio', 'inumio']);
}

test('prose picture requests are parsed without turning questions into prompts', () => {
  assert.equal(
    imageRequest('Inumio, make a picture of a gray cat on a bicycle. Make it realistic'),
    'a gray cat on a bicycle. Make it realistic',
  );
  assert.equal(imageRequest('@inumio draw me a sailboat'), 'a sailboat');
  assert.equal(imageRequest('I want a picture of a dog'), 'a dog');
  assert.equal(imageRequest('Can you create an image of a red apple?'), 'a red apple');
  assert.equal(imageRequest('Inumio, create an image showing a cat on a bicycle'), 'a cat on a bicycle');
  assert.equal(imageRequest('Inumio, paint me as a cat'), 'me as a cat');

  // Instructions and descriptions stay text answers.
  assert.equal(imageRequest('How do I make a picture of a car?'), undefined);
  assert.equal(imageRequest('Tell me how to draw a cat'), undefined);
  assert.equal(imageRequest('@inumio show me how to make an image'), undefined);
  assert.equal(imageRequest('Inumio, draw a picture'), undefined);
  assert.equal(imageRequest('Inumio, draw a picture of'), undefined);
  assert.equal(imageRequest('@inumio draw conclusions from the numbers'), undefined);
  assert.equal(imageRequest('@inumio render assistance'), undefined);
  assert.equal(imageRequest('@inumio draw me'), undefined);
});

async function mockComfy(): Promise<{
  baseUrl: string;
  prompts: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const prompts: Array<Record<string, any>> = [];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==',
    'base64',
  );
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/prompt') {
        prompts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'job-1' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/history/job-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            'job-1': {
              status: { status_str: 'success' },
              outputs: { '8': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
            },
          }),
        );
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/view')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    prompts,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function mockEngine(): Promise<{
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
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'a text answer' }, finish_reason: 'stop' }],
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

async function waitForAttachment(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  timeoutMs = 4000,
): Promise<Message | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const history = await request(context, `/api/rooms/${roomId}/messages`, { cookie });
    const found = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio' && Boolean(message.attachment),
    );
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

test('a picture asked for in prose posts the image without an engine completion', async (t) => {
  const comfy = await mockComfy();
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: comfy.baseUrl,
      imageEnabled: true,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
    await comfy.close();
  });

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'Inumio, make a picture of a gray cat on a bicycle. Make it realistic' },
  });
  assert.equal(posted.status, 201);
  const reply = await waitForAttachment(context, session.cookie, room.id);
  assert.ok(reply, 'the prose picture request did not post an image');
  assert.equal(reply.attachment?.mime, 'image/png');
  assert.equal(reply.body, 'a gray cat on a bicycle. Make it realistic');
  assert.equal(engine.requests.length, 0, 'the image bridge called the text engine');
  assert.equal(comfy.prompts.length, 1);
  assert.equal(
    comfy.prompts[0]?.prompt['3'].inputs.text,
    'a gray cat on a bicycle. Make it realistic',
  );

  // The forced ask lane takes the same bridge.
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'I want a picture of a red apple' },
  });
  assert.equal(asked.status, 200);
  const body = asked.body as {
    messages: Message[];
    attachment?: { mime: string };
  };
  assert.equal(body.messages[1]?.author.username, 'inumio');
  assert.equal(body.messages[1]?.attachment?.mime, 'image/png');
  assert.equal(body.attachment?.mime, 'image/png');
  assert.equal(engine.requests.length, 0);
  assert.equal(comfy.prompts.length, 2);
  assert.equal(comfy.prompts[1]?.prompt['3'].inputs.text, 'a red apple');
});

test('AI_Image_Prose_Enabled off leaves a prose picture request on the text lane', async (t) => {
  const comfy = await mockComfy();
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: comfy.baseUrl,
      imageEnabled: true,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
    await comfy.close();
  });

  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Image_Prose_Enabled: false } },
  });
  assert.equal(saved.status, 200);

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio draw me a sailboat' },
  });
  assert.equal(posted.status, 201);
  const deadline = Date.now() + 3000;
  let reply: Message | undefined;
  while (Date.now() < deadline && !reply) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const history = await request(context, `/api/rooms/${room.id}/messages`, { cookie: session.cookie });
    reply = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio',
    );
  }
  assert.ok(reply, 'the bot did not fall back to a text answer');
  assert.equal(reply.attachment, null);
  assert.equal(reply.body, 'a text answer');
  assert.equal(engine.requests.length, 1);
  assert.equal(comfy.prompts.length, 0);
});
