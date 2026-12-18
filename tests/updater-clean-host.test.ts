import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { installReleaseTree } from '../src/updater/install-release.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import { SpawnMigrationCommands } from '../src/updater/migration-adapter.js';
import { SystemdServiceControl } from '../src/updater/service-control.js';
import { UpdateTransaction, type InstalledRelease, type UpdateLayout } from '../src/updater/transaction.js';
import { RollbackTransaction } from '../src/updater/rollback.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

const APP = `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const version = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version;
const port = Number(process.env.PORT);
const gate = process.env.INUMIO_UPDATE_GATE ?? '';
const server = http.createServer((request, response) => {
  if (request.url === '/api/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, version }));
    return;
  }
  if (request.url === '/api/rooms') {
    const updating = gate.length > 0 && fs.existsSync(gate);
    response.writeHead(updating ? 503 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify(updating ? { code: 'updating' } : { error: 'authentication required' }));
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(port, '127.0.0.1');
const shutdown = () => {
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;

const RUNNER = `
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const argv = process.argv.slice(2);
const command = argv[0];
const dbFile = argv[argv.indexOf('--db') + 1];
const migrationsDir = argv[argv.indexOf('--migrations') + 1];
const definitions = fs.readdirSync(migrationsDir)
  .filter((file) => /^[0-9]+_.*\\.sql$/.test(file))
  .sort()
  .map((file) => {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    return { version: Number(/^([0-9]+)_/.exec(file)[1]), file, sha256: crypto.createHash('sha256').update(sql).digest('hex'), sql };
  });
const db = new DatabaseSync(dbFile, { readOnly: command === 'preflight' || command === 'verify' });
let output;
try {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  const applied = table ? db.prepare('SELECT version, file, sha256 FROM schema_migrations').all() : [];
  const byVersion = new Map(definitions.map((definition) => [definition.version, definition]));
  for (const row of applied) {
    const definition = byVersion.get(row.version);
    if (!definition || definition.sha256 !== row.sha256 || definition.file !== row.file) {
      throw new Error('schema migration ledger does not match this release');
    }
  }
  const pending = definitions.filter((definition) => !applied.some((row) => row.version === definition.version));
  if (command === 'preflight') {
    output = { ok: true, pending: pending.map((definition) => definition.version) };
  } else if (command === 'verify') {
    if (pending.length > 0) throw new Error('schema is not at the target version');
    output = { ok: true };
  } else if (command === 'migrate') {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, file TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL)');
    const appliedVersions = [];
    for (const definition of pending) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(definition.sql);
        db.prepare('INSERT INTO schema_migrations (version, file, sha256, applied_at) VALUES (?, ?, ?, ?)')
          .run(definition.version, definition.file, definition.sha256, new Date().toISOString());
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      appliedVersions.push(definition.version);
    }
    output = { ok: true, applied: appliedVersions };
  } else {
    throw new Error('unknown runner command');
  }
} catch (error) {
  output = { ok: false, error: error instanceof Error ? error.message : String(error) };
  process.exitCode = 1;
} finally {
  db.close();
}
process.stdout.write(JSON.stringify(output) + '\\n');
`;

const MIGRATION_ONE = 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);\n';
const MIGRATION_TWO = 'ALTER TABLE notes ADD COLUMN color TEXT;\n';

function shell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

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

interface ReleaseFixture {
  source: string;
  version: string;
  releaseId: string;
  manifestSha256: string;
}

function buildRelease(
  root: string,
  version: string,
  releaseId: string,
  directFrom: string[],
  migrations: Array<{ file: string; sql: string }>,
  signingKey: { keyId: string; privateKey: crypto.KeyObject },
): ReleaseFixture {
  const source = path.join(root, 'build', releaseId);
  fs.mkdirSync(path.join(source, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(source, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(source, 'dist', 'updater'), { recursive: true });
  fs.mkdirSync(path.join(source, 'migrations'));
  fs.writeFileSync(
    path.join(source, 'package.json'),
    `${JSON.stringify({ name: 'inumio', version, type: 'module' })}\n`,
  );
  fs.writeFileSync(
    path.join(source, 'runtime', 'node'),
    `#!/bin/sh\nexec ${shell(process.execPath)} \"$@\"\n`,
  );
  fs.chmodSync(path.join(source, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(source, 'dist', 'server', 'index.js'), APP);
  fs.writeFileSync(path.join(source, 'dist', 'updater', 'runner.js'), RUNNER);
  for (const migration of migrations) {
    fs.writeFileSync(path.join(source, 'migrations', migration.file), migration.sql);
  }
  const sealed = sealReleaseTree(source, {
    releaseId,
    channel: 'stable',
    runtimeNode: '22.23.2',
    upgradeDirectFrom: directFrom,
    signer: signingKey,
  });
  return { source, version, releaseId, manifestSha256: sealed.manifestSha256 };
}

class FixtureService {
  private child: ChildProcess | undefined;
  private stopping: Promise<void> | undefined;

  constructor(
    private readonly currentLink: string,
    private readonly port: number,
    private readonly gatePath: string,
  ) {}

  async start(): Promise<void> {
    if (this.child) return;
    const current = fs.realpathSync(this.currentLink);
    this.child = spawn(process.execPath, [path.join(current, 'dist', 'server', 'index.js')], {
      cwd: current,
      env: {
        ...process.env,
        PORT: String(this.port),
        INUMIO_UPDATE_GATE: this.gatePath,
      },
      stdio: 'ignore',
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    this.stopping = new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done();
      }, 4_000);
      child.once('exit', done);
      child.kill('SIGTERM');
    });
    await this.stopping;
    this.stopping = undefined;
  }

  async close(): Promise<void> {
    await this.stop();
  }
}

test('real service and migration adapters update, then restore, a clean synthetic host', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-clean-host-'));
  const port = await freePort();
  const releasesDir = path.join(root, 'releases');
  const currentLink = path.join(root, 'current');
  const dataDir = path.join(root, 'data');
  const uploadsDir = path.join(dataDir, 'uploads');
  const configDir = path.join(root, 'config');
  const dbPath = path.join(dataDir, 'inumio.sqlite');
  const environmentFile = path.join(configDir, 'inumio.env');
  const serviceUnitFile = path.join(configDir, 'inumio.service');
  const aiEnvironmentFile = path.join(dataDir, 'ai.env');
  const gatePath = path.join(root, 'run', 'gate');
  const snapshotsDir = path.join(root, 'snapshots');
  fs.mkdirSync(releasesDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.dirname(gatePath), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, 'old.txt'), 'old upload\n');
  fs.writeFileSync(aiEnvironmentFile, 'AI_Enabled=false\n');
  fs.writeFileSync(
    environmentFile,
    `PORT=${port}\nDB_PATH=${dbPath}\nUPLOADS_DIR=${uploadsDir}\nINUMIO_UPDATE_GATE=${gatePath}\n`,
  );
  fs.writeFileSync(
    serviceUnitFile,
    `[Service]\nWorkingDirectory=${currentLink}\nEnvironmentFile=${environmentFile}\nExecStart=${currentLink}/runtime/node ${currentLink}/dist/server/index.js\n`,
  );
  const pair = crypto.generateKeyPairSync('ed25519');
  const trusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(pair.publicKey),
    role: 'release',
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const signingKey = { keyId: trusted.keyId, privateKey: pair.privateKey };
  const a = buildRelease(root, '0.3.0', 'release-a', [], [{ file: '001_init.sql', sql: MIGRATION_ONE }], signingKey);
  const b = buildRelease(
    root,
    '0.4.0',
    'release-b',
    ['0.3.0'],
    [
      { file: '001_init.sql', sql: MIGRATION_ONE },
      { file: '002_add_color.sql', sql: MIGRATION_TWO },
    ],
    signingKey,
  );
  const aInstalled = installReleaseTree(a.source, { releasesDir, trustedKeys: [trusted] });
  fs.symlinkSync(aInstalled.releaseDir, currentLink);
  const currentA: InstalledRelease = {
    appDir: aInstalled.releaseDir,
    manifest: aInstalled.manifest,
    manifestSha256: aInstalled.manifestSha256,
  };
  const layout: UpdateLayout = {
    instance: 'inumio',
    currentLink,
    releasesDir,
    databasePath: dbPath,
    uploadsDir,
    environmentFile,
    serviceUnitFile,
    aiEnvironmentFile,
  };
  const migrations = new SpawnMigrationCommands();
  const manager = new FixtureService(currentLink, port, gatePath);
  t.after(async () => {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await migrations.migrate(dbPath, currentA);
  const service = new SystemdServiceControl({
    unit: 'inumio.service',
    gatePath,
    healthBaseUrl: `http://127.0.0.1:${port}`,
    runSystemctl: async (args) => {
      if (args[0] === 'start') await manager.start();
      else if (args[0] === 'stop') await manager.stop();
      return { status: 0, stdout: '', stderr: '' };
    },
    gateTimeoutMs: 4_000,
    healthTimeoutMs: 8_000,
    pollMs: 25,
  });
  await manager.start();
  await service.waitForVersion('0.3.0');

  const applied = await new UpdateTransaction({
    layout,
    trustedKeys: [trusted],
    service,
    migrations,
  }).apply({
    treeRoot: b.source,
    expectedManifestSha256: b.manifestSha256,
    jobId: 'clean-update',
    snapshotsDir,
  });
  assert.equal(applied.ok, true, applied.ok ? '' : applied.message);
  if (!applied.ok) return;
  assert.equal(path.basename(fs.realpathSync(currentLink)), 'release-b');
  await service.waitForVersion('0.4.0');
  assert.equal(fs.existsSync(gatePath), false);
  assert.equal(fs.existsSync(path.join(snapshotsDir, 'clean-update', 'manifest.json')), true);
  assert.equal(fs.readFileSync(path.join(uploadsDir, 'old.txt'), 'utf8'), 'old upload\n');

  const db = new (await import('node:sqlite')).DatabaseSync(dbPath);
  try {
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.deepEqual(
      (db.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((row) => row.name),
      ['id', 'body', 'color'],
    );
    assert.deepEqual(
      (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((row) => row.version),
      [1, 2],
    );
    db.exec("INSERT INTO notes (body, color) VALUES ('after update', 'red')");
  } finally {
    db.close();
  }
  fs.writeFileSync(path.join(uploadsDir, 'new.txt'), 'new upload\n');

  const restored = await new RollbackTransaction({
    layout,
    trustedKeys: [trusted],
    service,
  }).apply({
    jobId: 'clean-rollback',
    snapshotJobId: 'clean-update',
    snapshotDirectory: applied.snapshot.directory,
    expectedSnapshotManifestSha256: applied.snapshot.manifestSha256,
    snapshotsDir,
  });
  assert.equal(restored.ok, true, restored.ok ? '' : restored.message);
  if (!restored.ok) return;
  assert.equal(path.basename(fs.realpathSync(currentLink)), 'release-a');
  await service.waitForVersion('0.3.0');
  assert.equal(fs.existsSync(gatePath), false);
  assert.equal(fs.existsSync(path.join(snapshotsDir, 'clean-rollback', 'manifest.json')), true);
  assert.equal(fs.readFileSync(path.join(uploadsDir, 'old.txt'), 'utf8'), 'old upload\n');
  assert.equal(fs.existsSync(path.join(uploadsDir, 'new.txt')), false);
  const restoredDb = new (await import('node:sqlite')).DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.deepEqual(
      (restoredDb.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((row) => row.name),
      ['id', 'body'],
    );
    assert.deepEqual(
      (restoredDb.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((row) => row.version),
      [1],
    );
  } finally {
    restoredDb.close();
  }
});
