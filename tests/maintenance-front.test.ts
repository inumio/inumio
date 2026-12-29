import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { repoRoot } from '../src/server/config.js';
import { reusePort } from '../src/server/listen.js';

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

function countListeners(port: number): number {
  let count = 0;
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 4 || fields[3] !== '0A') continue;
      const local = fields[1] ?? '';
      const separator = local.lastIndexOf(':');
      if (separator >= 0 && Number.parseInt(local.slice(separator + 1), 16) === port) count += 1;
    }
  }
  return count;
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

async function waitForHealth(url: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json', connection: 'close' },
      });
      if (response.status === 200) return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() >= deadline) throw new Error('the application did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 4_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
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
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  const html = await page.text();
  assert.match(html, /Inumio is updating/);
  assert.match(html, /Chat is briefly unavailable/);
  assert.match(
    html,
    /<img class="mark" src="\/brand\/inumio-mark-512\.png" alt="" width="34" height="34">/,
  );
  for (const tag of [
    '<link rel="icon" href="/favicon.ico" sizes="any">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32x32.png">',
    '<link rel="apple-touch-icon" sizes="180x180" href="/brand/apple-touch-icon.png">',
  ]) {
    assert.ok(html.includes(tag), `the maintenance page carries ${tag}`);
  }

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

  for (const [route, type, file] of [
    ['/layout-boot.js', /javascript/, 'layout-boot.js'],
    ['/aperture.css', /text\/css/, 'aperture.css'],
    ['/favicon.ico', /image\/x-icon/, 'favicon.ico'],
    ['/brand/favicon-32x32.png', /image\/png/, 'brand/favicon-32x32.png'],
    ['/brand/apple-touch-icon.png', /image\/png/, 'brand/apple-touch-icon.png'],
  ] as const) {
    const asset = await fetch(`${base}${route}`, { headers: { accept: type.source } });
    assert.equal(asset.status, 200, route);
    assert.match(asset.headers.get('content-type') ?? '', type, route);
    assert.equal(asset.headers.get('cache-control'), 'no-store', route);
    assert.deepEqual(
      Buffer.from(await asset.arrayBuffer()),
      fs.readFileSync(path.join(repoRoot, 'public', file)),
      route,
    );
  }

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

test(
  'the maintenance front shares the public port with another SO_REUSEPORT listener',
  { skip: !reusePort },
  async (t) => {
    const port = await freePort();
    const holder = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve, reject) => {
      holder.once('error', reject);
      holder.listen({ port, host: '127.0.0.1', reusePort }, () => {
        holder.off('error', reject);
        resolve();
      });
    });
    const child: ChildProcess = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/updater/maintenance-main.ts'],
      {
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          if (child.exitCode !== null) resolve();
          else child.once('exit', () => resolve());
        });
      }
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    });

    const deadline = Date.now() + 8_000;
    while (countListeners(port) < 2) {
      if (child.exitCode !== null) {
        throw new Error(`the maintenance front exited with code ${child.exitCode}`);
      }
      if (Date.now() >= deadline) {
        throw new Error('the maintenance front did not join the shared public port');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(countListeners(port), 2);
  },
);

test(
  'the application entry shares the public port with the maintenance front',
  { skip: !reusePort },
  async (t) => {
    const port = await freePort();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-public-port-'));
    const app = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/server/index.ts'],
      {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: String(port),
          DB_PATH: path.join(dir, 'inumio.sqlite'),
          UPLOADS_DIR: path.join(dir, 'uploads'),
          INUMIO_RESTART_MODE: 'exit',
          NODE_ENV: 'development',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    t.after(async () => {
      await stopChild(app);
      fs.rmSync(dir, { recursive: true, force: true });
    });
    await waitForHealth(`http://127.0.0.1:${port}/api/health`);
    assert.equal(countListeners(port), 1);

    const maintenance: ChildProcess = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/updater/maintenance-main.ts'],
      {
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    t.after(async () => {
      await stopChild(maintenance);
    });

    const deadline = Date.now() + 8_000;
    while (countListeners(port) < 2) {
      if (app.exitCode !== null) throw new Error(`the application exited with code ${app.exitCode}`);
      if (maintenance.exitCode !== null) {
        throw new Error(`the maintenance front exited with code ${maintenance.exitCode}`);
      }
      if (Date.now() >= deadline) {
        throw new Error('the application and maintenance front did not share the public port');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(countListeners(port), 2);
  },
);
