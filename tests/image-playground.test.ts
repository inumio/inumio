import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
import {
  createPlaygroundImage,
  getPlaygroundImageForUser,
} from '../src/image-playground/store.js';
import {
  checkImageService,
  getImagePlaygroundSettings,
} from '../src/image-playground/settings.js';
import {
  generateImage,
  ImageGenerationError,
} from '../src/image-playground/generate.js';
import {
  DEFAULT_WORKFLOW_PROFILE,
  SEED_MAX,
  effectiveWorkflowSettings,
} from '../src/image-playground/profile.js';
import { defaultWorkflowTemplate } from '../src/image-playground/templates.js';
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

async function mockComfy(pngOverride?: Buffer): Promise<{
  baseUrl: string;
  prompts: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const prompts: Array<Record<string, any>> = [];
  const png = pngOverride ?? Buffer.from(PNG_BASE64, 'base64');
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

async function graphicPng(width: number, height: number): Promise<Buffer> {
  let shapes = '';
  for (let index = 0; index < 40; index += 1) {
    const shade = index % 3 === 0 ? '#2b5c8f' : index % 3 === 1 ? '#6b7280' : '#9aa5b1';
    shapes += `<rect x="80" y="${40 + index * 28}" width="${800 + ((index * 137) % 900)}" height="8" rx="4" fill="${shade}"/>`;
  }
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f4f6fa"/>${shapes}</svg>`,
  );
  return sharp(svg).png().toBuffer();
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
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${context.baseUrl}${image.imageUrl}`, {
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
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
  assert.equal(owned.headers.get('cache-control'), 'private, no-cache');
  assert.equal(owned.headers.get('x-content-type-options'), 'nosniff');
  const ownedEtag = owned.headers.get('etag');
  assert.ok(ownedEtag, 'private gallery images carry an ETag');
  assert.deepEqual([...Buffer.from(await owned.arrayBuffer()).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const ownedAgain = await content(context, aliceSession.cookie, image, {
    'If-None-Match': ownedEtag!,
  });
  assert.equal(ownedAgain.status, 304);
  assert.equal((await ownedAgain.arrayBuffer()).byteLength, 0);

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

test('Image Playground generations follow Optimize Image Upload Size', async (t) => {
  const generatedPng = await graphicPng(2048, 1024);
  const comfy = await mockComfy(generatedPng);
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  await makeUser(context, 'root', { role: 'admin' });
  await makeUser(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const adminSession = await login(context, 'root');
  const aliceSession = await login(context, 'alice');
  await configureImage(context, adminSession.cookie, comfy.baseUrl);

  const plain = await generate(context, aliceSession.cookie, 'a plain generation', 123);
  assert.equal(plain.filename, 'image-123.png');
  const plainBody = await content(context, aliceSession.cookie, plain);
  assert.equal(plainBody.headers.get('content-type'), 'image/png');

  const setting = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { optimizeImages: true },
  });
  assert.equal(setting.status, 200);

  const optimized = await generate(context, aliceSession.cookie, 'an optimized generation', 456);
  assert.equal(optimized.filename, 'image-456.webp');
  assert.equal(optimized.width, 2048);
  assert.equal(optimized.height, 1024);
  assert.ok(optimized.fileSize < generatedPng.length);

  const optimizedResponse = await content(context, aliceSession.cookie, optimized);
  assert.equal(optimizedResponse.status, 200);
  assert.equal(optimizedResponse.headers.get('content-type'), 'image/webp');
  const optimizedBytes = Buffer.from(await optimizedResponse.arrayBuffer());
  const metadata = await sharp(optimizedBytes).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 2048);
  assert.equal(metadata.height, 1024);

  const download = await fetch(`${context.baseUrl}${optimized.imageUrl}?download=1`, {
    headers: { Cookie: aliceSession.cookie },
  });
  assert.equal(download.status, 200);
  assert.match(
    download.headers.get('content-disposition') ?? '',
    /^attachment; filename\*=UTF-8''image-456\.webp$/,
  );

  const saved = await save(context, aliceSession.cookie, optimized.id);
  assert.equal(saved.filename, 'image-456.webp');
  assert.equal((await content(context, aliceSession.cookie, saved)).headers.get('content-type'), 'image/webp');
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
  const fullBody = full.body as {
    error: string;
    code?: string;
    galleryCount?: number;
    galleryMax?: number;
    pruneCount?: number;
    oldest?: ImagePlaygroundImage;
  };
  assert.equal(fullBody.code, 'gallery_full');
  assert.match(fullBody.error, /over the limit/i);
  assert.equal(fullBody.galleryCount, 2);
  assert.equal(fullBody.galleryMax, 1);
  assert.equal(fullBody.pruneCount, 2);
  assert.equal(fullBody.oldest?.id, first.id);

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
  const stillFullBody = stillFull.body as {
    code?: string;
    pruneCount?: number;
    oldest?: ImagePlaygroundImage;
  };
  assert.equal(stillFullBody.code, 'gallery_full');
  assert.equal(stillFullBody.pruneCount, 1);
  assert.equal(stillFullBody.oldest?.id, second.id);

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

test('saving at the cap offers the oldest image and prunes only after confirmation', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  await makeUser(context, 'root', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const admin = await login(context, 'root');
  const aliceSession = await login(context, 'alice');
  await configureImage(context, admin.cookie, comfy.baseUrl, 2);

  const first = await generate(context, aliceSession.cookie, 'one');
  await save(context, aliceSession.cookie, first.id);
  const second = await generate(context, aliceSession.cookie, 'two');
  await save(context, aliceSession.cookie, second.id);
  const third = await generate(context, aliceSession.cookie, 'three');

  const offer = await request(context, `/api/image-playground/images/${third.id}/save`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(offer.status, 409, JSON.stringify(offer.body));
  const offerBody = offer.body as {
    code?: string;
    galleryCount?: number;
    galleryMax?: number;
    pruneCount?: number;
    oldest?: ImagePlaygroundImage;
  };
  assert.equal(offerBody.code, 'gallery_full');
  assert.equal(offerBody.galleryCount, 2);
  assert.equal(offerBody.galleryMax, 2);
  assert.equal(offerBody.pruneCount, 1);
  assert.equal(offerBody.oldest?.id, first.id);
  assert.equal(offerBody.oldest?.prompt, 'one');
  assert.equal(offerBody.oldest?.community, null);
  assert.equal(fs.existsSync(fileFor(context, first.id)), true, 'the offer must not prune');

  const confirmed = await request(
    context,
    `/api/image-playground/images/${third.id}/save?pruneOldest=1`,
    { method: 'POST', cookie: aliceSession.cookie },
  );
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const confirmedBody = confirmed.body as {
    alreadySaved: boolean;
    prunedCount: number;
    image: ImagePlaygroundImage;
  };
  assert.equal(confirmedBody.image.id, third.id);
  assert.equal(confirmedBody.alreadySaved, false);
  assert.equal(confirmedBody.prunedCount, 1);
  assert.equal(fs.existsSync(fileFor(context, first.id)), false);
  assert.equal(fs.existsSync(fileFor(context, second.id)), true);
  assert.equal(fs.existsSync(fileFor(context, third.id)), true);

  const kept = await request(context, '/api/image-playground/gallery', {
    cookie: aliceSession.cookie,
  });
  const keptBody = kept.body as ImagePlaygroundGallery;
  assert.equal(keptBody.galleryCount, 2);
  assert.deepEqual(keptBody.images.map((image) => image.id), [third.id, second.id]);

  // An administrator who raises the limit makes a save succeed without a prune.
  const raised = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 3 },
  });
  assert.equal(raised.status, 200);
  const fourth = await generate(context, aliceSession.cookie, 'four');
  const noPrune = await request(
    context,
    `/api/image-playground/images/${fourth.id}/save?pruneOldest=1`,
    { method: 'POST', cookie: aliceSession.cookie },
  );
  assert.equal(noPrune.status, 200, JSON.stringify(noPrune.body));
  assert.equal((noPrune.body as { prunedCount: number }).prunedCount, 0);
  assert.equal(fs.existsSync(fileFor(context, second.id)), true);

  // Lowering the limit below the saved count requires pruning enough rows to make room.
  const lowered = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 1 },
  });
  assert.equal(lowered.status, 200);
  const fifth = await generate(context, aliceSession.cookie, 'five');
  const overLimit = await request(context, `/api/image-playground/images/${fifth.id}/save`, {
    method: 'POST',
    cookie: aliceSession.cookie,
  });
  assert.equal(overLimit.status, 409);
  const overLimitBody = overLimit.body as {
    code?: string;
    pruneCount?: number;
    oldest?: ImagePlaygroundImage;
  };
  assert.equal(overLimitBody.code, 'gallery_full');
  assert.equal(overLimitBody.pruneCount, 3);
  assert.equal(overLimitBody.oldest?.id, second.id);

  const pruned = await request(
    context,
    `/api/image-playground/images/${fifth.id}/save?pruneOldest=1`,
    { method: 'POST', cookie: aliceSession.cookie },
  );
  assert.equal(pruned.status, 200, JSON.stringify(pruned.body));
  assert.equal((pruned.body as { prunedCount: number }).prunedCount, 3);
  assert.equal(fs.existsSync(fileFor(context, second.id)), false);
  assert.equal(fs.existsSync(fileFor(context, third.id)), false);
  assert.equal(fs.existsSync(fileFor(context, fourth.id)), false);
  assert.equal(fs.existsSync(fileFor(context, fifth.id)), true);
  const finalGallery = await request(context, '/api/image-playground/gallery', {
    cookie: aliceSession.cookie,
  });
  const finalBody = finalGallery.body as ImagePlaygroundGallery;
  assert.equal(finalBody.galleryCount, 1);
  assert.deepEqual(finalBody.images.map((image) => image.id), [fifth.id]);
});

test('pruning the oldest image also removes its Community Gallery contribution', async (t) => {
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
  await configureImage(context, admin.cookie, comfy.baseUrl, 1);

  const first = await generate(context, alice.cookie, 'oldest shared');
  await save(context, alice.cookie, first.id);
  const shared = await request(context, '/api/community-gallery/share', {
    method: 'POST',
    cookie: alice.cookie,
    body: { imageId: first.id },
  });
  assert.equal(shared.status, 200, JSON.stringify(shared.body));
  const contributionId = (shared.body as { contributionId: string }).contributionId;

  const second = await generate(context, alice.cookie, 'replacement');
  const offer = await request(context, `/api/image-playground/images/${second.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(offer.status, 409);
  const offerBody = offer.body as { oldest?: ImagePlaygroundImage };
  assert.equal(offerBody.oldest?.id, first.id);
  assert.equal(offerBody.oldest?.community?.state, 'published');

  const confirmed = await request(
    context,
    `/api/image-playground/images/${second.id}/save?pruneOldest=1`,
    { method: 'POST', cookie: alice.cookie },
  );
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal((confirmed.body as { prunedCount: number }).prunedCount, 1);
  assert.equal(count(context, 'community_gallery_items'), 0);
  assert.equal(fs.existsSync(fileFor(context, first.id)), false);
  assert.equal((await content(context, alice.cookie, first)).status, 404);
  const listing = await request(context, '/api/community-gallery', { cookie: alice.cookie });
  assert.equal((listing.body as { items: unknown[] }).items.length, 0);
  const publicContent = await fetch(
    `${context.baseUrl}/api/community-gallery/items/${contributionId}/content`,
    { headers: { Cookie: alice.cookie } },
  );
  assert.equal(publicContent.status, 404);
  const gallery = await request(context, '/api/image-playground/gallery', {
    cookie: alice.cookie,
  });
  assert.deepEqual(
    (gallery.body as ImagePlaygroundGallery).images.map((image) => image.id),
    [second.id],
  );
});

test('a cap change between the offer and confirmation re-prompts instead of pruning', async (t) => {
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
  const first = await generate(context, alice.cookie, 'first');
  await save(context, alice.cookie, first.id);
  const second = await generate(context, alice.cookie, 'second');
  await save(context, alice.cookie, second.id);
  const third = await generate(context, alice.cookie, 'third');

  const offer = await request(context, `/api/image-playground/images/${third.id}/save`, {
    method: 'POST',
    cookie: alice.cookie,
  });
  assert.equal(offer.status, 409);
  const offerBody = offer.body as { pruneCount?: number; oldest?: ImagePlaygroundImage };
  assert.equal(offerBody.pruneCount, 1);
  assert.equal(offerBody.oldest?.id, first.id);

  const lowered = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 1 },
  });
  assert.equal(lowered.status, 200);

  const stale = await request(
    context,
    `/api/image-playground/images/${third.id}/save?pruneOldest=1&pruneCount=1&oldestId=${first.id}`,
    { method: 'POST', cookie: alice.cookie },
  );
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  const staleBody = stale.body as { code?: string; pruneCount?: number; oldest?: ImagePlaygroundImage };
  assert.equal(staleBody.code, 'gallery_full');
  assert.equal(staleBody.pruneCount, 2);
  assert.equal(staleBody.oldest?.id, first.id);
  assert.equal(fs.existsSync(fileFor(context, first.id)), true);
  assert.equal(fs.existsSync(fileFor(context, second.id)), true);

  const fresh = await request(
    context,
    `/api/image-playground/images/${third.id}/save?pruneOldest=1&pruneCount=2&oldestId=${first.id}`,
    { method: 'POST', cookie: alice.cookie },
  );
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal((fresh.body as { prunedCount: number }).prunedCount, 2);
  assert.equal(fs.existsSync(fileFor(context, first.id)), false);
  assert.equal(fs.existsSync(fileFor(context, second.id)), false);
  const gallery = await request(context, '/api/image-playground/gallery', {
    cookie: alice.cookie,
  });
  const galleryBody = gallery.body as ImagePlaygroundGallery;
  assert.equal(galleryBody.galleryCount, 1);
  assert.deepEqual(galleryBody.images.map((image) => image.id), [third.id]);
});

test('a zero gallery limit disables saving without pruning', async (t) => {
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
  await configureImage(context, admin.cookie, comfy.baseUrl, 1);
  const first = await generate(context, alice.cookie, 'kept');
  await save(context, alice.cookie, first.id);

  const zero = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: admin.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 0 },
  });
  assert.equal(zero.status, 200);
  const second = await generate(context, alice.cookie, 'blocked');
  for (const suffix of ['', '?pruneOldest=1']) {
    const attempt = await request(
      context,
      `/api/image-playground/images/${second.id}/save${suffix}`,
      { method: 'POST', cookie: alice.cookie },
    );
    assert.equal(attempt.status, 409, JSON.stringify(attempt.body));
    const body = attempt.body as { code?: string; error?: string };
    assert.equal(body.code, 'gallery_save_disabled');
    assert.match(body.error ?? '', /saving is disabled/i);
  }
  assert.equal(fs.existsSync(fileFor(context, first.id)), true);
  assert.equal(fs.existsSync(fileFor(context, second.id)), true);
  const gallery = await request(context, '/api/image-playground/gallery', {
    cookie: alice.cookie,
  });
  assert.equal((gallery.body as ImagePlaygroundGallery).galleryCount, 1);
});

test('connection checks use a short reason instead of a JavaScript error name', async () => {
  const refused = await checkImageService(
    'http://image-service.test',
    (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch,
  );
  assert.equal(refused.verdict, 'invalid');
  assert.match(refused.detail, /connection was refused/i);
  assert.doesNotMatch(refused.detail, /TypeError|fetch failed/);

  const timedOut = await checkImageService(
    'http://image-service.test',
    (async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    }) as unknown as typeof fetch,
  );
  assert.equal(timedOut.verdict, 'invalid');
  assert.match(timedOut.detail, /connection timed out/i);
  assert.doesNotMatch(timedOut.detail, /TimeoutError/);

  const badPort = await checkImageService(
    'http://image-service.test',
    (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: new Error('bad port') });
    }) as unknown as typeof fetch,
  );
  assert.equal(badPort.verdict, 'invalid');
  assert.match(badPort.detail, /port is not allowed/i);
  assert.doesNotMatch(badPort.detail, /TypeError|bad port/i);
});

test('a generation network failure is reported as a short image-service message', async () => {
  await assert.rejects(
    generateImage({
      baseUrl: 'http://image-service.test',
      prompt: 'a quiet harbour',
      seed: 1,
      template: defaultWorkflowTemplate(),
      settings: effectiveWorkflowSettings(DEFAULT_WORKFLOW_PROFILE, defaultWorkflowTemplate()),
      fetchImpl: (async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      }) as unknown as typeof fetch,
    }),
    (error: unknown) => {
      assert.ok(error instanceof ImageGenerationError);
      assert.match(error.message, /could not be reached/i);
      assert.match(error.message, /connection was refused/i);
      assert.doesNotMatch(error.message, /TypeError|fetch failed/);
      return true;
    },
  );
});

test('expired previews are swept without waiting for an image request', async (t) => {
  const context = await createTestApp({}, { imagePreviewSweepMs: 20 });
  const alice = await makeUser(context, 'alice');
  t.after(() => destroyTestApp(context));
  const id = crypto.randomUUID();
  const storedName = `${id}.png`;
  const bytes = Buffer.from(PNG_BASE64, 'base64');
  const file = path.join(context.dir, 'uploads', 'image-playground', storedName);
  fs.writeFileSync(file, bytes);
  const expired = new Date(Date.now() - 60_000).toISOString();
  createPlaygroundImage(context.app.db, {
    id,
    userId: alice.id,
    prompt: 'expired preview',
    seed: 7,
    storedName,
    filename: 'image-7.png',
    mime: 'image/png',
    fileSize: bytes.length,
    width: 1,
    height: 1,
    workflowName: 'workflow',
    workflowLabel: 'Workflow',
    modelName: 'model',
    generationSettings: '{}',
    createdAt: expired,
    expiresAt: expired,
  });
  const deadline = Date.now() + 2000;
  while (fs.existsSync(file) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(file), false);
  assert.equal(getPlaygroundImageForUser(context.app.db, alice.id, id), undefined);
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
  assert.match(html, /id="image-playground-prune-modal"/);
  assert.match(html, /id="image-playground-prune-confirm"[^>]*>Remove oldest and save</);
  assert.match(html, /id="image-playground-prompt-toggle"/);
  assert.match(html, /id="image-playground-prompt-copy"[^>]*>Copy prompt</);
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

  const profile = DEFAULT_WORKFLOW_PROFILE;
  assert.equal(profile.id, 'realvisxl-v5-1024');
  assert.equal(profile.checkpoint, 'RealVisXL_V5.0_fp16.safetensors');
  assert.equal(profile.width, 1024);
  assert.equal(profile.height, 1024);
  assert.equal(profile.steps, 30);
  assert.equal(profile.cfg, 7);
  assert.equal(SEED_MAX, 2_147_483_647);
});
