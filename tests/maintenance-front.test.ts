import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { repoRoot } from '../src/server/config.js';

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('no port'));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForFront(url: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    try {
      const response = await fetch(url, { headers: { accept: 'text/html' }, redirect: 'manual' });
      if (response.status === 503) return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() >= deadline) throw new Error('the maintenance front did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('the maintenance front serves only the maintenance surface on the public port', async (t) => {
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/updater/maintenance-main.ts'],
    {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  t.after(() => {
    child.kill('SIGTERM');
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForFront(`${base}/`);

  const page = await fetch(`${base}/channel/announcements`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  assert.equal(page.status, 503);
  assert.equal(page.headers.get('refresh'), '5');
  assert.equal(page.headers.get('retry-after'), '5');
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /Inumio is updating/);
  assert.match(html, /Chat is briefly unavailable/);
  assert.match(
    html,
    /<img class="mark" src="\/brand\/inumio-mark-512\.png" alt="" width="34" height="34">/,
  );

  const mark = await fetch(`${base}/brand/inumio-mark-512.png`, {
    headers: { accept: 'image/png' },
  });
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/png');
  assert.equal(mark.headers.get('cache-control'), 'no-store');
  assert.deepEqual(
    Buffer.from(await mark.arrayBuffer()),
    fs.readFileSync(path.join(repoRoot, 'public', 'brand', 'inumio-mark-512.png')),
  );

  const rooms = await fetch(`${base}/api/rooms`, { redirect: 'manual' });
  assert.equal(rooms.status, 503);
  assert.deepEqual(await rooms.json(), {
    error: 'Inumio is updating. Try again shortly.',
    code: 'updating',
  });

  const health = await fetch(`${base}/api/health`, { redirect: 'manual' });
  assert.equal(health.status, 503);
  const healthPayload = (await health.json()) as { code?: string; ok?: boolean; updating?: boolean };
  assert.equal(healthPayload.code, 'updating');
  assert.notEqual(healthPayload.ok, true);
  assert.notEqual(healthPayload.updating, true);

  const plain = await fetch(`${base}/anything`, { headers: { accept: 'application/json' } });
  assert.equal(plain.status, 503);
  assert.match(await plain.text(), /Inumio is updating/);

  const upgrade = await new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write('GET /socket.io/ HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    socket.on('close', () => resolve(data));
  });
  assert.match(upgrade, /^HTTP\/1\.1 503 Service Unavailable/);
});
