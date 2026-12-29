import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { repoRoot } from '../src/server/config.js';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';

async function upload(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  filename: string,
  mime: string,
  bytes: Uint8Array,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${context.baseUrl}/api/rooms/${roomId}/uploads`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': mime,
      'X-File-Name': encodeURIComponent(filename),
      ...headers,
    },
    body: bytes as unknown as BodyInit,
  });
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

async function uploadContent(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  id: string,
): Promise<{ contentType: string | null; bytes: Buffer }> {
  const response = await fetch(`${context.baseUrl}/uploads/${id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  return {
    contentType: response.headers.get('content-type'),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
}

test('admin chat media settings gate upload categories and max embed size', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const initial = await request(context, '/api/admin/chat/media', { cookie: session.cookie });
  assert.equal(initial.status, 200);
  const initialBody = initial.body as {
    settings: { maxEmbedBytes: number; maxUploadBytes: number };
    maxUploadBytes: number;
  };
  assert.equal(initialBody.settings.maxEmbedBytes, 5 * 1024 * 1024);
  assert.equal(initialBody.settings.maxUploadBytes, 10 * 1024 * 1024);
  assert.equal((initialBody.settings as { optimizeImages?: boolean }).optimizeImages, false);
  assert.equal(initialBody.maxUploadBytes, 100 * 1024 * 1024);

  const saved = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: {
      allowImages: false,
      allowVideo: false,
      allowText: true,
      maxEmbedBytes: 1024,
    },
  });
  assert.equal(saved.status, 200);
  assert.equal((saved.body as { settings: { allowImages: boolean } }).settings.allowImages, false);

  const image = await upload(context, session.cookie, room.id, 'photo.png', 'image/png', new Uint8Array([1]));
  assert.equal(image.status, 415);
  const video = await upload(context, session.cookie, room.id, 'clip.mp4', 'video/mp4', new Uint8Array([1]));
  assert.equal(video.status, 415);
  const other = await upload(context, session.cookie, room.id, 'doc.pdf', 'application/pdf', new Uint8Array([1]));
  assert.equal(other.status, 415);
  const text = await upload(context, session.cookie, room.id, 'note.txt', 'text/plain', new Uint8Array([1]));
  assert.equal(text.status, 201);

  const bad = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxEmbedBytes: -1 },
  });
  assert.equal(bad.status, 400);
});

test('Optimize Image Upload Size controls stored images and treats in-app camera captures as photographs', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));
  const source = await graphicPng(2100, 1200);

  const initial = await request(context, '/api/admin/chat/media', { cookie: session.cookie });
  assert.equal(
    (initial.body as { settings: { optimizeImages: boolean } }).settings.optimizeImages,
    false,
  );

  const plain = await upload(
    context,
    session.cookie,
    room.id,
    'screen.png',
    'image/png',
    source,
  );
  assert.equal(plain.status, 201);
  const plainBody = (await plain.json()) as {
    upload: { id: string; filename: string; mime: string; size: number };
  };
  assert.equal(plainBody.upload.filename, 'screen.png');
  assert.equal(plainBody.upload.mime, 'image/png');
  assert.deepEqual((await uploadContent(context, session.cookie, plainBody.upload.id)).bytes, source);

  const saved = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { optimizeImages: true },
  });
  assert.equal(saved.status, 200);
  assert.equal(
    (saved.body as { settings: { optimizeImages: boolean } }).settings.optimizeImages,
    true,
  );

  // A graphic with no camera metadata is converted but not reduced: line art and
  // screenshots keep their pixels.
  const graphic = await upload(
    context,
    session.cookie,
    room.id,
    'screen.png',
    'image/png',
    source,
  );
  assert.equal(graphic.status, 201);
  const graphicBody = (await graphic.json()) as {
    upload: { id: string; filename: string; mime: string; size: number };
  };
  assert.equal(graphicBody.upload.filename, 'screen.webp');
  assert.equal(graphicBody.upload.mime, 'image/webp');
  assert.ok(graphicBody.upload.size < source.length);
  const graphicContent = await uploadContent(context, session.cookie, graphicBody.upload.id);
  assert.equal(graphicContent.contentType, 'image/webp');
  const graphicMetadata = await sharp(graphicContent.bytes).metadata();
  assert.equal(graphicMetadata.width, 2100);
  assert.equal(graphicMetadata.height, 1200);

  // A capture from the in-app camera is explicitly photographic even when the
  // captured file has no camera EXIF.
  const capture = await upload(
    context,
    session.cookie,
    room.id,
    'camera-photo.png',
    'image/png',
    source,
    { 'X-Image-Origin': 'camera' },
  );
  assert.equal(capture.status, 201);
  const captureBody = (await capture.json()) as {
    upload: { id: string; filename: string; mime: string };
  };
  assert.equal(captureBody.upload.filename, 'camera-photo.webp');
  assert.equal(captureBody.upload.mime, 'image/webp');
  const captureMetadata = await sharp(
    (await uploadContent(context, session.cookie, captureBody.upload.id)).bytes,
  ).metadata();
  assert.equal(captureMetadata.width, 2048);
  assert.ok((captureMetadata.height ?? 0) <= 2048);

  const tiny = await sharp({
    create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
  const unchanged = await upload(context, session.cookie, room.id, 'tiny.png', 'image/png', tiny);
  assert.equal(unchanged.status, 201);
  const unchangedBody = (await unchanged.json()) as {
    upload: { filename: string; mime: string };
  };
  assert.equal(unchangedBody.upload.filename, 'tiny.png');
  assert.equal(unchangedBody.upload.mime, 'image/png');

  const reloaded = await request(context, '/api/admin/chat/media', { cookie: session.cookie });
  assert.equal(
    (reloaded.body as { settings: { optimizeImages: boolean } }).settings.optimizeImages,
    true,
  );

  const bad = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { optimizeImages: 'yes' },
  });
  assert.equal(bad.status, 400);
});

test('Max upload size is independent of Max embed size and bounded by the server ceiling', async (t) => {
  const context = await createTestApp({ maxUploadBytes: 256 });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const aboveCeiling = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxUploadBytes: 257 },
  });
  assert.equal(aboveCeiling.status, 400);

  const saved = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxUploadBytes: 256, maxEmbedBytes: 64 },
  });
  assert.equal(saved.status, 200);
  const savedSettings = (saved.body as { settings: { maxUploadBytes: number; maxEmbedBytes: number } }).settings;
  assert.equal(savedSettings.maxUploadBytes, 256);
  assert.equal(savedSettings.maxEmbedBytes, 64);

  const image = await upload(
    context,
    session.cookie,
    room.id,
    'photo.png',
    'image/png',
    new Uint8Array(100),
  );
  assert.equal(image.status, 201);
  const text = await upload(
    context,
    session.cookie,
    room.id,
    'notes.txt',
    'text/plain',
    new Uint8Array(256),
  );
  assert.equal(text.status, 201);
  const oversizedVideo = await upload(
    context,
    session.cookie,
    room.id,
    'clip.mp4',
    'video/mp4',
    new Uint8Array(257),
  );
  assert.equal(oversizedVideo.status, 413);

  const embedAboveUpload = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxUploadBytes: 256, maxEmbedBytes: 257 },
  });
  assert.equal(embedAboveUpload.status, 400);

  const disabled = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxEmbedBytes: 0 },
  });
  assert.equal(disabled.status, 200);
  assert.equal(
    (disabled.body as { settings: { maxUploadBytes: number } }).settings.maxUploadBytes,
    256,
  );
  const imageAfterDisable = await upload(
    context,
    session.cookie,
    room.id,
    'after.png',
    'image/png',
    new Uint8Array(200),
  );
  assert.equal(imageAfterDisable.status, 201);

  const lowered = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxUploadBytes: 128, maxEmbedBytes: 0 },
  });
  assert.equal(lowered.status, 200);
  const imageAfterLowering = await upload(
    context,
    session.cookie,
    room.id,
    'lowered.png',
    'image/png',
    new Uint8Array(129),
  );
  assert.equal(imageAfterLowering.status, 413);
});

test('a 50 MB workspace upload limit accepts a file above the old 10 MB default', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));

  const saved = await request(context, '/api/admin/chat/media', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { maxUploadBytes: 50 * 1024 * 1024, maxEmbedBytes: 50 * 1024 * 1024 },
  });
  assert.equal(saved.status, 200);

  const video = await upload(
    context,
    session.cookie,
    room.id,
    'clip.mp4',
    'video/mp4',
    new Uint8Array(10 * 1024 * 1024 + 1),
  );
  assert.equal(video.status, 201);
});

test('legacy Max embed settings keep a matching upload limit', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));
  context.app.db
    .prepare(
      'INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
    )
    .run(
      'chat_media',
      JSON.stringify({
        allowImages: true,
        allowVideo: true,
        allowText: true,
        maxEmbedBytes: 50 * 1024 * 1024,
      }),
      new Date().toISOString(),
      admin.id,
    );

  const response = await request(context, '/api/admin/chat/media', { cookie: session.cookie });
  assert.equal(response.status, 200);
  const settings = (response.body as {
    settings: { maxUploadBytes: number; maxEmbedBytes: number; optimizeImages: boolean };
  }).settings;
  assert.equal(settings.maxUploadBytes, 50 * 1024 * 1024);
  assert.equal(settings.maxEmbedBytes, 50 * 1024 * 1024);
  assert.equal(settings.optimizeImages, false);
});

test('admin chat media exposes separate Max upload and Max embed controls', () => {
  const markup = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
  const chatStart = markup.indexOf('id="admin-chat"');
  const chatEnd = markup.indexOf('id="admin-emoji"');
  assert.ok(chatStart > 0 && chatEnd > chatStart);
  const section = markup.slice(chatStart, chatEnd);
  const upload = section.indexOf('id="chat-max-upload"');
  const embed = section.indexOf('id="chat-max-embed"');
  const optimize = section.indexOf('id="chat-optimize-images"');
  assert.ok(upload > 0 && embed > upload);
  assert.match(section, /Max upload size \(MB\)/);
  assert.match(section, /Max embed size \(MB\)/);
  assert.ok(optimize > embed);
  assert.match(section, /Optimize Image Upload Size/);
  assert.match(section, /new Image Playground generations/);
});

test('the admin client loads and saves Optimize Image Upload Size', () => {
  const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
  assert.match(client, /const chatOptimizeImages = \$<HTMLInputElement>\('#chat-optimize-images'\);/);
  assert.match(client, /chatOptimizeImages\.checked = settings\.optimizeImages;/);
  assert.match(client, /optimizeImages: chatOptimizeImages\.checked,/);
});
