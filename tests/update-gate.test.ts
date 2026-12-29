import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { loadConfig, repoRoot } from '../src/server/config.js';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
} from './helpers.js';

test('the update gate blocks APIs, pages and new sockets while keeping health available', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-gate-'));
  const gatePath = path.join(dir, 'gate');
  const context = await createTestApp({ updateGatePath: gatePath }, { gatePollMs: 25 });
  t.after(async () => {
    await destroyTestApp(context);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await makeUser(context, 'member');
  const cookie = (await login(context, 'member')).cookie;
  assert.equal((await request(context, '/api/rooms', { cookie })).status, 200);

  const socket = await connectSocket(context, cookie);
  const closed = new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('existing socket was not closed by the gate')), 2000);
    socket.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });

  fs.writeFileSync(gatePath, 'update in progress\n');
  const close = await closed;
  assert.equal(close.code, 4004);
  assert.equal(close.reason, 'updating');

  const health = await fetch(`${context.baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json() as { ok: boolean }).ok, true);

  const api = await request(context, '/api/rooms', { cookie });
  assert.equal(api.status, 503);
  assert.equal((api.body as { code?: string }).code, 'updating');
  assert.equal(api.headers.get('retry-after'), '5');
  assert.equal(api.headers.get('cache-control'), 'no-store');

  const page = await fetch(`${context.baseUrl}/`, { headers: { Accept: 'text/html' } });
  assert.equal(page.status, 503);
  assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
  assert.equal(page.headers.get('refresh'), '5');
  assert.equal(page.headers.get('retry-after'), '5');
  assert.match(page.headers.get('content-security-policy') ?? '', /style-src 'unsafe-inline'/);
  const body = await page.text();
  assert.match(body, /Inumio is updating/);
  assert.match(body, /messages and files are safe/);
  assert.match(
    body,
    /<img class="mark" src="\/brand\/inumio-mark-512\.png" alt="" width="34" height="34">/,
  );
  assert.match(body, /<script src="\/layout-boot\.js"><\/script>/);
  assert.equal(
    /<script(?![^>]*src="\/layout-boot\.js")/.test(body),
    false,
    'the maintenance page carries only the static layout boot script',
  );

  const mark = await fetch(`${context.baseUrl}/brand/inumio-mark-512.png`, {
    headers: { Accept: 'image/png' },
  });
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/png');
  assert.equal(mark.headers.get('cache-control'), 'no-store');
  assert.deepEqual(
    Buffer.from(await mark.arrayBuffer()),
    fs.readFileSync(path.join(repoRoot, 'public', 'brand', 'inumio-mark-512.png')),
  );
  for (const [route, file] of [
    ['/favicon.ico', 'favicon.ico'],
    ['/brand/favicon-32x32.png', 'brand/favicon-32x32.png'],
    ['/brand/apple-touch-icon.png', 'brand/apple-touch-icon.png'],
  ] as const) {
    const icon = await fetch(`${context.baseUrl}${route}`, { headers: { Accept: 'image/png' } });
    assert.equal(icon.status, 200, route);
    assert.equal(icon.headers.get('cache-control'), 'no-store', route);
    assert.deepEqual(
      Buffer.from(await icon.arrayBuffer()),
      fs.readFileSync(path.join(repoRoot, 'public', file)),
      route,
    );
  }

  const plain = await fetch(`${context.baseUrl}/styles.css`, { headers: { Accept: 'text/css' } });
  assert.equal(plain.status, 503);
  assert.match(plain.headers.get('content-type') ?? '', /^text\/plain/);

  const socketStatus = await new Promise<number>((resolve, reject) => {
    const blocked = new WebSocket(`${context.baseUrl.replace(/^http/, 'ws')}/ws`, {
      headers: { Cookie: cookie },
    });
    const timer = setTimeout(() => {
      blocked.terminate();
      reject(new Error('socket upgrade timed out'));
    }, 2000);
    blocked.once('unexpected-response', (_request, response) => {
      clearTimeout(timer);
      const status = response.statusCode ?? 0;
      response.resume();
      blocked.terminate();
      resolve(status);
    });
    blocked.once('open', () => {
      clearTimeout(timer);
      blocked.close();
      reject(new Error('socket opened while the gate was active'));
    });
    blocked.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  assert.equal(socketStatus, 503);

  fs.rmSync(gatePath);
  const resumed = await request(context, '/api/rooms', { cookie });
  assert.equal(resumed.status, 200);
  const again = await connectSocket(context, cookie);
  again.close();
});

test('the gate configuration comes only from the installation environment', () => {
  const previous = process.env.INUMIO_UPDATE_GATE;
  try {
    delete process.env.INUMIO_UPDATE_GATE;
    assert.equal(loadConfig().updateGatePath, undefined);
    process.env.INUMIO_UPDATE_GATE = '/run/inumio-updater/gate';
    assert.equal(loadConfig().updateGatePath, '/run/inumio-updater/gate');
  } finally {
    if (previous === undefined) delete process.env.INUMIO_UPDATE_GATE;
    else process.env.INUMIO_UPDATE_GATE = previous;
  }
});
