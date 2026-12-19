import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import { getPlaygroundImageForUser } from '../src/image-playground/store.js';
import { getImagePlaygroundSettings } from '../src/image-playground/settings.js';
import { imageWorkflowSettings } from '../src/image-playground/workflows.js';
import { sampleRecentImages } from '../src/image-playground/sampling.js';
import type {
  ImagePlaygroundAdminPayload,
  ImagePlaygroundBootstrap,
  ImagePlaygroundGallery,
  ImagePlaygroundImage,
} from '../src/shared/image-playground.js';
import type { Message } from '../src/shared/types.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==';

async function mockComfy(): Promise<{
  baseUrl: string;
  prompts: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const prompts: Array<Record<string, any>> = [];
  const png = Buffer.from(PNG_BASE64, 'base64');
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      if (req.method === 'POST' && req.url === '/prompt') {
        prompts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'image-job' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/history/image-job') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            'image-job': {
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
  requests: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, any>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'text-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'This is a normal text reply.' }, finish_reason: 'stop' }],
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

async function configureImage(
  context: Awaited<ReturnType<typeof createTestApp>>,
  adminCookie: string,
  comfyUrl: string,
  galleryMax = 24,
): Promise<void> {
  const response = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: adminCookie,
    body: { enabled: true, comfyUrl, galleryMax },
  });
  assert.equal(response.status, 200);
}

async function generate(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  prompt: string,
  seed?: number,
): Promise<ImagePlaygroundImage> {
  const body: { prompt: string; seed?: number } = { prompt };
  if (seed !== undefined) body.seed = seed;
  const response = await request(context, '/api/image-playground/generate', {
    method: 'POST',
    cookie,
    body,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return (response.body as { image: ImagePlaygroundImage }).image;
}

async function save(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  id: string,
): Promise<ImagePlaygroundImage> {
  const response = await request(context, `/api/image-playground/images/${id}/save`, {
    method: 'POST',
    cookie,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return (response.body as { image: ImagePlaygroundImage }).image;
}

function fileFor(
  context: Awaited<ReturnType<typeof createTestApp>>,
  id: string,
): string {
  return path.join(context.dir, 'uploads', 'image-playground', `${id}.png`);
}

async function content(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string | undefined,
  image: ImagePlaygroundImage,
): Promise<Response> {
  return fetch(`${context.baseUrl}${image.imageUrl}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

function count(context: Awaited<ReturnType<typeof createTestApp>>, table: string): number {
  const row = context.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

test('generation uses the independent ComfyUI workflow and creates no chat records', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const adminSession = await login(context, 'root');
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  // AI stays off and the user has no room membership. Image generation must not need either.
  await configureImage(context, adminSession.cookie, comfy.baseUrl);

  const bootstrap = await request(context, '/api/image-playground', {
    cookie: aliceSession.cookie,
  });
  assert.equal(bootstrap.status, 200);
  const page = bootstrap.body as ImagePlaygroundBootstrap;
  assert.equal(page.generationAvailable, true);
  assert.equal(page.unavailableReason, null);
  assert.equal(page.galleryMax, 24);
  assert.equal(page.galleryCount, 0);
  assert.equal(page.workflow.name, 'realvisxl-v5-1024');
  assert.equal(page.workflow.modelName, 'RealVisXL_V5.0_fp16.safetensors');

  const before = { messages: count(context, 'messages'), uploads: count(context, 'uploads') };
  const image = await generate(context, aliceSession.cookie, 'a small island at dusk', 123456);
  assert.equal(image.seed, 123456);
  assert.equal(image.prompt, 'a small island at dusk');
  assert.equal(image.savedAt, null);
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  assert.equal(image.workflowName, 'realvisxl-v5-1024');
  assert.equal(image.modelName, 'RealVisXL_V5.0_fp16.safetensors');
  assert.equal(comfy.prompts.length, 1);
  const graph = comfy.prompts[0]?.prompt as Record<string, any>;
  assert.equal(graph['3'].inputs.text, 'a small island at dusk');
  assert.equal(graph['6'].inputs.seed, 123456);
  assert.equal(count(context, 'messages'), before.messages);
  assert.equal(count(context, 'uploads'), before.uploads);
  assert.equal(count(context, 'image_playground_images'), 1);

  const owned = await content(context, aliceSession.cookie, image);
  assert.equal(owned.status, 200);
  assert.equal(owned.headers.get('content-type'), 'image/png');
  assert.equal(owned.headers.get('cache-control'), 'private, no-store');
  assert.equal(owned.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual([...Buffer.from(await owned.arrayBuffer()).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  const download = await fetch(`${context.baseUrl}${image.imageUrl}?download=1`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(download.status, 200);
  assert.match(
    download.headers.get('content-disposition') ?? '',
    /^attachment; filename\*=UTF-8''image-123456\.png$/,
  );

  assert.equal((await content(context, undefined, image)).status, 401);
  assert.equal((await content(context, bobSession.cookie, image)).status, 404);
  assert.equal((await content(context, adminSession.cookie, image)).status, 404);
  const bobSave = await request(context, `/api/image-playground/images/${image.id}/save`, {
    method: 'POST',
    cookie: bobSession.cookie,
  });
  assert.equal(bobSave.status, 404);
  const bobGallery = await request(context, '/api/image-playground/gallery', {
    cookie: bobSession.cookie,
  });
  assert.equal((bobGallery.body as ImagePlaygroundGallery).images.length, 0);

  const saved = await save(context, aliceSession.cookie, image.id);
  assert.ok(saved.savedAt);
  assert.equal(saved.expiresAt, null);
  const gallery = await request(context, '/api/image-playground/gallery', {
    cookie: aliceSession.cookie,
  });
  assert.equal(gallery.status, 200);
  const galleryBody = gallery.body as ImagePlaygroundGallery;
  assert.equal(galleryBody.galleryCount, 1);
  assert.equal(galleryBody.images[0]?.id, image.id);

  const disabled = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: false, comfyUrl: comfy.baseUrl, galleryMax: 24 },
  });
  assert.equal(disabled.status, 200);
  const off = await request(context, '/api/image-playground', {
    cookie: aliceSession.cookie,
  });
  const offPage = off.body as ImagePlaygroundBootstrap;
  assert.equal(offPage.generationAvailable, false);
  assert.equal(offPage.unavailableReason, 'disabled');
  assert.equal(offPage.galleryCount, 1);
  assert.equal(offPage.recent[0]?.id, image.id);
  const refused = await request(context, '/api/image-playground/generate', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { prompt: 'must not run' },
  });
  assert.equal(refused.status, 503);
  assert.equal(comfy.prompts.length, 1);
  assert.equal((await content(context, aliceSession.cookie, image)).status, 200);
});

test('an omitted seed is random, invalid seeds are rejected, and a new preview replaces the old one', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  await makeUser(context, 'root', { role: 'admin' });
  await makeUser(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const admin = await login(context, 'root');
  const alice = await login(context, 'alice');
  await configureImage(context, admin.cookie, comfy.baseUrl);

  const first = await generate(context, alice.cookie, 'a quiet harbour');
  assert.ok(first.seed >= 0 && first.seed <= 2_147_483_647);
  const randomGraph = comfy.prompts[0]?.prompt as Record<string, any>;
  assert.equal(randomGraph['6'].inputs.seed, first.seed);

  const rejected = await request(context, '/api/image-playground/generate', {
    method: 'POST',
    cookie: alice.cookie,
    body: { prompt: 'bad seed', seed: 2_147_483_648 },
  });
  assert.equal(rejected.status, 400);
  assert.equal(comfy.prompts.length, 1);

  assert.ok(fs.existsSync(fileFor(context, first.id)));
  const second = await generate(context, alice.cookie, 'a second harbour', 0);
  assert.equal(second.seed, 0);
  assert.equal(fs.existsSync(fileFor(context, first.id)), false);
  assert.equal((await content(context, alice.cookie, first)).status, 404);
  assert.equal((await content(context, alice.cookie, second)).status, 200);
});

test('saving is idempotent, the gallery quota is enforced, and lowering it keeps existing images', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  await makeUser(context, 'root', { role: 'admin' });
  await makeUser(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const admin = await login(context, 'root');
  const alice = await login(context, 'alice');
  await configureImage(context, admin.cookie, comfy.baseUrl, 2);

  const first = await generate(context, alice.cookie, 'one');
  await save(context, alice.cookie, first.id);
  const again = await request(context, `/api/image-playground/images/${first.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(again.status, 200);
  assert.equal((again.body as { alreadySaved: boolean }).alreadySaved, true);
  assert.equal(count(context, 'image_playground_images'), 1);

  const second = await generate(context, alice.cookie, 'two');
  await save(context, alice.cookie, second.id);
  const lowered = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 1 },
  });
  assert.equal(lowered.status, 200);
  const retained = await request(context, '/api/image-playground/gallery', {
    cookie: alice.cookie,
  });
  const retainedBody = retained.body as ImagePlaygroundGallery;
  assert.equal(retainedBody.galleryCount, 2);
  assert.equal(retainedBody.galleryMax, 1);

  const third = await generate(context, alice.cookie, 'three');
  const full = await request(context, `/api/image-playground/images/${third.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(full.status, 409);
  assert.match((full.body as { error: string }).error, /gallery is full/i);

  const removed = await request(context, `/api/image-playground/images/${first.id}`, {
    method: 'DELETE',
    cookie: alice.cookie,
  });
  assert.equal(removed.status, 200);
  assert.equal(fs.existsSync(fileFor(context, first.id)), false);
  const stillFull = await request(context, `/api/image-playground/images/${third.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(stillFull.status, 409);

  const removedSecond = await request(context, `/api/image-playground/images/${second.id}`, {
    method: 'DELETE',
    cookie: alice.cookie,
  });
  assert.equal(removedSecond.status, 200);
  const madeRoom = await request(context, `/api/image-playground/images/${third.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(madeRoom.status, 200);
  const finalGallery = await request(context, '/api/image-playground/gallery', {
    cookie: alice.cookie,
  });
  const finalBody = finalGallery.body as ImagePlaygroundGallery;
  assert.equal(finalBody.galleryCount, 1);
  assert.deepEqual(finalBody.images.map((image) => image.id), [third.id]);
});

test('admin settings own the workflow view, migrate legacy AI image values, and validate input', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  await makeUser(context, 'root', { role: 'admin' });
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const admin = await login(context, 'root');
  const now = new Date().toISOString();
  context.app.db
    .prepare('INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, NULL)')
    .run(
      'ai',
      JSON.stringify({
        AI_Image_Enabled: true,
        AI_Image_Base_URL: 'http://legacy-comfy.test:8188/',
        AI_Image_Prose_Enabled: true,
      }),
      now,
    );

  const legacy = await request(context, '/api/admin/image-playground', {
    cookie: admin.cookie,
  });
  assert.equal(legacy.status, 200);
  const legacyBody = legacy.body as ImagePlaygroundAdminPayload;
  assert.equal(legacyBody.settings.enabled, true);
  assert.equal(legacyBody.settings.comfyUrl, 'http://legacy-comfy.test:8188');
  assert.equal(legacyBody.settings.galleryMax, 24);
  assert.equal(legacyBody.workflow.name, 'realvisxl-v5-1024');
  assert.equal(legacyBody.workflow.modelName, 'RealVisXL_V5.0_fp16.safetensors');
  assert.equal(legacyBody.workflow.steps, 30);
  assert.equal(legacyBody.workflow.cfg, 7);
  assert.equal(legacyBody.workflow.samplerName, 'dpmpp_2m');
  assert.equal(legacyBody.workflow.outputFormat, 'PNG');

  const aiSettings = await request(context, '/api/admin/ai/settings', { cookie: admin.cookie });
  const aiBody = aiSettings.body as {
    sections: string[];
    settings: Array<{ id: string }>;
    values: Record<string, unknown>;
  };
  assert.equal(aiBody.settings.some((setting) => setting.id.startsWith('AI_Image')), false);
  assert.equal(aiBody.sections.includes('Image generation'), false);
  assert.equal(Object.keys(aiBody.values).some((id) => id.startsWith('AI_Image')), false);
  const status = await request(context, '/api/ai/status', { cookie: admin.cookie });
  assert.equal('imageEnabled' in (status.body as { status: Record<string, unknown> }).status, false);
  assert.equal('imageBaseUrl' in (status.body as { status: Record<string, unknown> }).status, false);

  const invalidMax = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 201 },
  });
  assert.equal(invalidMax.status, 400);
  const invalidUrl = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: 'not a url', galleryMax: 10 },
  });
  assert.equal(invalidUrl.status, 400);

  const saved = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 7 },
  });
  assert.equal(saved.status, 200);
  const check = await request(context, '/api/admin/image-playground/check', {
    method: 'POST',
    cookie: admin.cookie,
    body: { comfyUrl: comfy.baseUrl },
  });
  assert.equal(check.status, 200);
  assert.equal((check.body as { check: { verdict: string } }).check.verdict, 'valid');

  const defaults = { enabled: false, comfyUrl: '' };
  assert.deepEqual(getImagePlaygroundSettings(context.app.db, defaults), {
    enabled: true,
    comfyUrl: comfy.baseUrl,
    galleryMax: 7,
  });
  // The old AI values are a fallback only; the independent record now wins.
  const legacyIgnored = getImagePlaygroundSettings(context.app.db, {
    enabled: false,
    comfyUrl: 'http://another.test',
  });
  assert.equal(legacyIgnored.comfyUrl, comfy.baseUrl);
  assert.equal(legacyIgnored.enabled, true);
});

test('the assistant and chat never invoke image generation', async (t) => {
  const comfy = await mockComfy();
  const engine = await mockEngine();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
    await engine.close();
  });
  const adminSession = await login(context, 'root');
  const aliceSession = await login(context, 'alice');
  await configureImage(context, adminSession.cookie, comfy.baseUrl);
  const ai = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { values: { AI_Enabled: true, AI_Base_URL: engine.baseUrl, AI_Default_Enabled: true } },
  });
  assert.equal(ai.status, 200);

  const oldRoute = await request(context, '/api/ai/image', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'a red apple' },
  });
  assert.equal(oldRoute.status, 404);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'Inumio, make a picture of a sailboat' },
  });
  assert.equal(asked.status, 200);
  assert.equal(engine.requests.length, 1);
  assert.equal(comfy.prompts.length, 0);
  assert.equal((asked.body as { messages: Message[] }).messages.length, 2);
  assert.equal((asked.body as { messages: Message[] }).messages.some((message) => message.attachment), false);

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '@inumio draw me a sailboat' },
  });
  assert.equal(posted.status, 201);
  let botReply: Message | undefined;
  for (let attempt = 0; attempt < 80 && !botReply; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    const history = await request(context, `/api/rooms/${room.id}/messages`, {
      cookie: aliceSession.cookie,
    });
    botReply = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio',
    );
  }
  assert.ok(botReply, 'the assistant did not answer the mention');
  assert.equal(botReply.author.username, 'inumio');
  assert.ok(!botReply.attachment);
  assert.equal(comfy.prompts.length, 0);
  assert.ok(engine.requests.length >= 2);
  for (const payload of engine.requests) {
    const tools = (payload.tools ?? []) as Array<{ name?: string }>;
    assert.equal(
      tools.some((tool) => /image|comfy|picture|photo|draw/i.test(tool.name ?? '')),
      false,
    );
  }
});

test('expired previews and account deletion remove both rows and private files', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const adminSession = await login(context, 'root');
  const aliceSession = await login(context, 'alice');
  await configureImage(context, adminSession.cookie, comfy.baseUrl);

  const expired = await generate(context, aliceSession.cookie, 'will expire');
  context.app.db
    .prepare('UPDATE image_playground_images SET expires_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 1000).toISOString(), expired.id);
  const expiredContent = await content(context, aliceSession.cookie, expired);
  assert.equal(expiredContent.status, 410);
  assert.equal(fs.existsSync(fileFor(context, expired.id)), false);
  assert.equal(getPlaygroundImageForUser(context.app.db, alice.id, expired.id), undefined);

  const kept = await generate(context, aliceSession.cookie, 'will be deleted with the account');
  await save(context, aliceSession.cookie, kept.id);
  assert.ok(fs.existsSync(fileFor(context, kept.id)));
  const deleted = await request(context, `/api/admin/users/${alice.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal(fs.existsSync(fileFor(context, kept.id)), false);
  const rows = context.app.db
    .prepare('SELECT COUNT(*) AS n FROM image_playground_images WHERE user_id = ?')
    .get(alice.id) as { n: number };
  assert.equal(rows.n, 0);
});

test('the Image Playground page route serves the app shell', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const page = await fetch(`${context.baseUrl}/image-playground`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="image-playground-pane"/);
  assert.match(html, /id="image-playground-button"/);
});

test('the randomized recent selection always includes the newest and stays inside the recent window', () => {
  const recent = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const picked = sampleRecentImages(recent, 4, 5, () => 0.99);
  assert.equal(picked.length, 4);
  assert.equal(new Set(picked).size, 4);
  assert.ok(picked.includes(1), 'the newest image is always included');
  assert.ok(picked.every((value) => value <= 5), 'only recent candidates are considered');
  const small = sampleRecentImages([1, 2], 8, 30, () => 0.5);
  assert.deepEqual(small.sort(), [1, 2]);
  assert.equal(sampleRecentImages([], 8, 30).length, 0);

  const metadata = imageWorkflowSettings();
  assert.equal(metadata.name, 'realvisxl-v5-1024');
  assert.equal(metadata.width, 1024);
  assert.equal(metadata.height, 1024);
  assert.equal(metadata.steps, 30);
  assert.equal(metadata.cfg, 7);
  assert.equal(metadata.seedMax, 2_147_483_647);
});
