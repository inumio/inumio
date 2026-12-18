import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { InstalledRelease } from '../src/updater/transaction.js';
import type { ReleaseManifest } from '../src/updater/release.js';
import { SpawnMigrationCommands } from '../src/updater/migration-adapter.js';
import { SystemdServiceControl } from '../src/updater/service-control.js';

interface AppServer {
  url: string;
  close: () => Promise<void>;
}

async function startFakeApp(
  gatePath: string,
  gateHonored: { value: boolean },
): Promise<AppServer> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      const body = JSON.stringify({ ok: true, version: '0.3.0' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
      return;
    }
    if (req.url === '/api/rooms') {
      const gated = gateHonored.value && fs.existsSync(gatePath);
      res.writeHead(gated ? 503 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(gated ? { code: 'updating' } : { error: 'authentication required' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake app has no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test('the systemd adapter proves both health and gate acknowledgment before holding traffic', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-service-'));
  const gatePath = path.join(dir, 'run', 'gate');
  const app = await startFakeApp(gatePath, { value: true });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const commands: string[][] = [];
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    gatePath,
    healthBaseUrl: app.url,
    gateTimeoutMs: 300,
    pollMs: 10,
    runSystemctl: async (args) => {
      commands.push(args);
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  await control.holdTraffic();
  assert.equal(fs.existsSync(gatePath), true);
  assert.equal(fs.readFileSync(gatePath, 'utf8'), 'updating\n');
  await control.releaseTraffic();
  assert.equal(fs.existsSync(gatePath), false);
  await control.stop();
  await control.start();
  assert.deepEqual(commands, [['stop', 'inumio.service'], ['start', 'inumio.service']]);
});

test('the adapter hands the public port to the maintenance front around an application stop', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-service-maintenance-'));
  const gatePath = path.join(dir, 'gate');
  const app = await startFakeApp(gatePath, { value: true });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const commands: string[][] = [];
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    maintenanceUnit: 'inumio-maintenance.service',
    gatePath,
    healthBaseUrl: app.url,
    gateTimeoutMs: 300,
    pollMs: 10,
    runSystemctl: async (args) => {
      commands.push(args);
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  await control.stop();
  await control.start();
  assert.deepEqual(commands, [
    ['stop', 'inumio.service'],
    ['start', 'inumio-maintenance.service'],
    ['stop', 'inumio-maintenance.service'],
    ['start', 'inumio.service'],
  ]);
});

test('the adapter requires the maintenance front files in managed releases', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-maintenance-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'release');
  fs.mkdirSync(path.join(root, 'dist', 'updater'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'updater', 'maintenance-main.js'), '// front\n');
  fs.writeFileSync(path.join(root, 'public', 'updating.html'), '<!doctype html>\n');
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    maintenanceUnit: 'inumio-maintenance.service',
    gatePath: path.join(dir, 'gate'),
    healthBaseUrl: 'http://127.0.0.1:1',
  });
  await control.validateRelease({
    appDir: root,
    manifest: { version: '0.4.0' } as ReleaseManifest,
    manifestSha256: 'a'.repeat(64),
  });
  fs.rmSync(path.join(root, 'public', 'updating.html'));
  await assert.rejects(
    control.validateRelease({
      appDir: root,
      manifest: { version: '0.4.0' } as ReleaseManifest,
      manifestSha256: 'a'.repeat(64),
    }),
    /missing the maintenance front file/,
  );
});

test('the adapter removes a gate it created when the app does not acknowledge it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-service-ignore-'));
  const gatePath = path.join(dir, 'gate');
  const app = await startFakeApp(gatePath, { value: false });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    gatePath,
    healthBaseUrl: app.url,
    gateTimeoutMs: 100,
    pollMs: 10,
    runSystemctl: async () => ({ status: 0, stdout: '', stderr: '' }),
  });
  await assert.rejects(control.holdTraffic(), /did not acknowledge the update gate/);
  assert.equal(fs.existsSync(gatePath), false);
});

test('the adapter refuses to overwrite an existing gate and reports systemctl failures', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-service-stale-'));
  const gatePath = path.join(dir, 'gate');
  const app = await startFakeApp(gatePath, { value: true });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(gatePath, 'stale\n');
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    gatePath,
    healthBaseUrl: app.url,
    gateTimeoutMs: 100,
    pollMs: 10,
    runSystemctl: async () => ({ status: 1, stdout: '', stderr: 'unit is masked' }),
  });
  await assert.rejects(control.holdTraffic(), /already present/);
  assert.equal(fs.readFileSync(gatePath, 'utf8'), 'stale\n');
  await assert.rejects(control.stop(), /unit is masked/);
  await assert.rejects(control.start(), /unit is masked/);
});

test('the adapter waits for the exact application version and times out on an older one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-service-version-'));
  const gatePath = path.join(dir, 'gate');
  const app = await startFakeApp(gatePath, { value: true });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const control = new SystemdServiceControl({
    unit: 'inumio.service',
    gatePath,
    healthBaseUrl: app.url,
    gateTimeoutMs: 200,
    healthTimeoutMs: 120,
    pollMs: 10,
    runSystemctl: async () => ({ status: 0, stdout: '', stderr: '' }),
  });
  await assert.rejects(control.waitForVersion('0.4.0'), /did not become healthy as version 0\.4\.0/);
  await control.waitForVersion('0.3.0');
});

function migrationTarget(): { root: string; target: InstalledRelease } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-runner-target-'));
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.mkdirSync(path.join(root, 'dist', 'updater'), { recursive: true });
  fs.mkdirSync(path.join(root, 'migrations'));
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(root, 'dist', 'updater', 'runner.js'), '// runner\n');
  return {
    root,
    target: {
      appDir: root,
      manifest: {} as ReleaseManifest,
      manifestSha256: '0'.repeat(64),
    },
  };
}

test('the migration adapter executes the target release runner as the application account', async () => {
  const { root, target } = migrationTarget();
  try {
    const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    const adapter = new SpawnMigrationCommands({
      runProcess: async (command, args, options) => {
        calls.push({ command, args, env: options.env });
        const mode = args[args.indexOf('--disable-warning=ExperimentalWarning') + 2];
        if (mode === 'preflight') return { status: 0, stdout: '{"ok":true,"pending":[2]}\n', stderr: '' };
        if (mode === 'migrate') return { status: 0, stdout: '{"ok":true,"applied":[2]}\n', stderr: '' };
        return { status: 0, stdout: '{"ok":true}\n', stderr: '' };
      },
    });
    assert.deepEqual(await adapter.preflight('/tmp/db.sqlite', target), { pending: [2] });
    assert.deepEqual(await adapter.migrate('/tmp/db.sqlite', target), { applied: [2] });
    await adapter.verify('/tmp/db.sqlite', target);
    assert.equal(calls.length, 3);
    assert.equal(calls[0]!.command, path.join(root, 'runtime', 'node'));
    assert.deepEqual(calls[0]!.args.slice(0, 3), ['--disable-warning=ExperimentalWarning', path.join(root, 'dist', 'updater', 'runner.js'), 'preflight']);
    assert.equal(calls[0]!.args.includes('--migrations'), true);
    assert.equal(calls[0]!.env.PATH?.includes('/usr/bin'), true);
    assert.equal('INUMIO_AI_KEY' in calls[0]!.env, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the migration adapter requires the target runtime and runner and reports failed JSON', async () => {
  const { root, target } = migrationTarget();
  try {
    const failed = new SpawnMigrationCommands({
      runProcess: async () => ({ status: 1, stdout: '{"ok":false,"error":"constraint failed"}\n', stderr: '' }),
    });
    await assert.rejects(failed.verify('/tmp/db.sqlite', target), /constraint failed/);
    const unreadable = new SpawnMigrationCommands({
      runProcess: async () => ({ status: 0, stdout: 'not json', stderr: '' }),
    });
    await assert.rejects(unreadable.verify('/tmp/db.sqlite', target), /unreadable output/);
    fs.rmSync(path.join(root, 'dist', 'updater', 'runner.js'));
    await assert.rejects(failed.verify('/tmp/db.sqlite', target), /no runner/);
    assert.throws(() => new SpawnMigrationCommands({ serviceUid: 0, serviceGid: 0 }), /must not run as root/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
