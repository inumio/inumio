import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { checkMigrations, openDatabase } from '../src/server/db.js';
import { installReleaseTree } from '../src/updater/install-release.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import { verifySnapshot } from '../src/updater/snapshot.js';
import { RollbackTransaction } from '../src/updater/rollback.js';
import {
  UpdateTransaction,
  type InstalledRelease,
  type UpdateLayout,
  type UpdateMigrationCommands,
  type UpdateServiceControl,
} from '../src/updater/transaction.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

const MIGRATION_ONE = 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);\n';
const MIGRATION_TWO = 'ALTER TABLE notes ADD COLUMN color TEXT;\n';
const MIGRATION_BAD = 'ALTER TABLE missing_table ADD COLUMN color TEXT;\n';
const MIGRATION_THREE = 'CREATE INDEX notes_body_idx ON notes (body);\n';

function signingKey(): {
  keyId: string;
  privateKey: crypto.KeyObject;
  trusted: UpdateTrustedKey;
} {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: keyIdForPublicKey(pair.publicKey),
    privateKey: pair.privateKey,
    trusted: {
      keyId: keyIdForPublicKey(pair.publicKey),
      role: 'release',
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    },
  };
}

interface BuiltRelease {
  root: string;
  manifestSha256: string;
}

function buildRelease(
  version: string,
  releaseId: string,
  migrations: Array<{ file: string; sql: string }>,
  directFrom: string[],
  key: ReturnType<typeof signingKey>,
): BuiltRelease {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-release-'));
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.mkdirSync(path.join(root, 'migrations'));
  fs.mkdirSync(path.join(root, 'dist', 'server'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'inumio', version }));
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(root, 'dist', 'server', 'index.js'), `// ${version}\n`);
  for (const migration of migrations) {
    fs.writeFileSync(path.join(root, 'migrations', migration.file), migration.sql);
  }
  const sealed = sealReleaseTree(root, {
    releaseId,
    channel: 'stable',
    runtimeNode: '22.23.2',
    upgradeDirectFrom: directFrom,
    signer: { keyId: key.keyId, privateKey: key.privateKey },
  });
  return { root, manifestSha256: sealed.manifestSha256 };
}

class FakeService implements UpdateServiceControl {
  running: string | undefined;
  trafficHeld = false;
  events: string[] = [];
  failHold = false;
  failStartVersion: string | undefined;
  failHealthVersion: string | undefined;

  constructor(private readonly currentLink: string) {}

  private currentVersion(): string {
    const current = fs.realpathSync(this.currentLink);
    return (JSON.parse(fs.readFileSync(path.join(current, 'package.json'), 'utf8')) as { version: string }).version;
  }

  async holdTraffic(): Promise<void> {
    if (this.failHold) throw new Error('gate unavailable');
    this.events.push('hold');
    this.trafficHeld = true;
  }

  async stop(): Promise<void> {
    this.events.push('stop');
    this.running = undefined;
  }

  async start(): Promise<void> {
    this.events.push('start');
    if (!this.trafficHeld) throw new Error('start attempted without holding traffic');
    const version = this.currentVersion();
    if (this.failStartVersion === version) throw new Error(`${version} failed to start`);
    this.running = version;
  }

  async waitForVersion(version: string): Promise<void> {
    this.events.push(`health:${version}`);
    if (this.failHealthVersion === version) throw new Error(`${version} did not become healthy`);
    if (this.running !== version) throw new Error(`running version is ${this.running}`);
  }

  async releaseTraffic(): Promise<void> {
    this.events.push('release');
    this.trafficHeld = false;
  }
}

interface Fixture {
  root: string;
  layout: UpdateLayout;
  key: ReturnType<typeof signingKey>;
  currentRelease: BuiltRelease;
  service: FakeService;
  migrations: UpdateMigrationCommands;
  snapshotsDir: string;
  jobId: string;
  target(rootOverride?: string): Promise<BuiltRelease>;
  cleanup(): void;
}

function makeFixture(options: {
  targetMigrations?: Array<{ file: string; sql: string }>;
  directFrom?: string[];
  targetVersion?: string;
  unitLine?: string;
} = {}): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-transaction-'));
  const releasesDir = path.join(root, 'releases');
  fs.mkdirSync(releasesDir);
  const currentLink = path.join(root, 'current');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir);
  const dbPath = path.join(dataDir, 'inumio.sqlite');
  const uploadsDir = path.join(dataDir, 'uploads');
  const environmentFile = path.join(configDir, 'inumio.env');
  const serviceUnitFile = path.join(configDir, 'inumio.service');
  const aiEnvironmentFile = path.join(dataDir, 'ai.env');
  const key = signingKey();
  const currentRelease = buildRelease('0.3.0', 'release-current', [{ file: '001_init.sql', sql: MIGRATION_ONE }], [], key);
  const currentInstalled = installReleaseTree(currentRelease.root, {
    releasesDir,
    trustedKeys: [key.trusted],
  });
  fs.symlinkSync(currentInstalled.releaseDir, currentLink);
  fs.writeFileSync(environmentFile, 'INUMIO_MIGRATION_MODE="verify"\n');
  fs.writeFileSync(
    serviceUnitFile,
    options.unitLine ??
      `[Service]\nWorkingDirectory=${currentLink}\nExecStart=${currentLink}/runtime/node ${currentLink}/dist/server/index.js\n`,
  );
  fs.writeFileSync(aiEnvironmentFile, 'AI_Enabled=false\n');
  fs.writeFileSync(path.join(uploadsDir, 'message.txt'), 'before update\n');
  const opened = openDatabase(dbPath, path.join(currentInstalled.releaseDir, 'migrations'));
  opened.db.exec("INSERT INTO notes (body) VALUES ('before update')");
  opened.db.close();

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
  const service = new FakeService(currentLink);
  service.running = '0.3.0';
  const migrationsDirOf = (target: InstalledRelease): string => path.join(target.appDir, 'migrations');
  const migrations: UpdateMigrationCommands = {
    async preflight(dbPath, target) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return { pending: checkMigrations(db, migrationsDirOf(target)).pending.map((item) => item.version) };
      } finally {
        db.close();
      }
    },
    async migrate(dbPath, target) {
      const openedTarget = openDatabase(dbPath, migrationsDirOf(target));
      const applied = openedTarget.applied.map((item) => item.version);
      openedTarget.db.close();
      return { applied };
    },
    async verify(dbPath, target) {
      const verified = openDatabase(dbPath, migrationsDirOf(target), { mode: 'verify' });
      verified.db.close();
    },
  };
  const targetMigrations = options.targetMigrations ?? [
    { file: '001_init.sql', sql: MIGRATION_ONE },
    { file: '002_add_color.sql', sql: MIGRATION_TWO },
  ];
  return {
    root,
    layout,
    key,
    currentRelease,
    service,
    migrations,
    snapshotsDir: path.join(root, 'snapshots'),
    jobId: 'job-1',
    target: async (rootOverride?: string): Promise<BuiltRelease> =>
      buildRelease(
        options.targetVersion ?? '0.4.0',
        'release-target',
        targetMigrations,
        options.directFrom ?? ['0.3.0'],
        key,
      ),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function engine(fixture: Fixture, onStage?: (stage: string) => void): UpdateTransaction {
  return new UpdateTransaction({
    layout: fixture.layout,
    trustedKeys: [fixture.key.trusted],
    service: fixture.service,
    migrations: fixture.migrations,
    ...(onStage ? { onStage: (stage) => onStage(stage) } : {}),
  });
}

test('a direct update installs, migrates, switches, verifies and keeps a restore point', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const stages: string[] = [];
  const result = await engine(fixture, (stage) => stages.push(stage)).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) return;
  assert.equal(result.fromVersion, '0.3.0');
  assert.equal(result.toVersion, '0.4.0');
  assert.equal(result.toReleaseId, 'release-target');
  assert.equal(fs.lstatSync(fixture.layout.currentLink).isSymbolicLink(), true);
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-target');
  assert.equal(fixture.service.running, '0.4.0');
  assert.equal(fixture.service.trafficHeld, false);
  assert.deepEqual(fixture.service.events, ['hold', 'stop', 'start', 'health:0.4.0', 'release']);
  assert.deepEqual(stages, ['validate', 'install', 'preflight', 'hold-traffic', 'stop', 'snapshot', 'migrate', 'switch', 'start', 'health', 'admit', 'complete']);

  const db = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    const row = db.prepare('SELECT body, color FROM notes').get() as { body: string; color: string | null };
    assert.equal(row.body, 'before update');
    assert.equal(row.color, null);
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  } finally {
    db.close();
  }
  assert.equal(fs.readFileSync(path.join(fixture.layout.uploadsDir, 'message.txt'), 'utf8'), 'before update\n');
  assert.equal(fs.existsSync(result.snapshot.directory), true);
  const restore = verifySnapshot(result.snapshot.directory);
  assert.equal(restore.context.fromVersion, '0.3.0');
  assert.equal(restore.context.toVersion, '0.4.0');
  assert.equal(fs.statSync(result.snapshot.directory).mode & 0o077, 0);
});

test('a failed migration restores the data, current link, old version and traffic gate', async (t) => {
  const fixture = makeFixture({
    targetMigrations: [
      { file: '001_init.sql', sql: MIGRATION_ONE },
      { file: '002_bad.sql', sql: MIGRATION_BAD },
    ],
  });
  t.after(fixture.cleanup);
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.rolledBack, true, result.rollbackError);
  assert.equal(result.stage, 'migrate');
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-current');
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fixture.service.trafficHeld, false);
  assert.equal(fs.existsSync(result.snapshot?.directory ?? ''), true);
  const db = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    assert.deepEqual(
      (db.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((row) => row.name),
      ['id', 'body'],
    );
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n, 1);
  } finally {
    db.close();
  }
});

test('a new version that does not become healthy is rolled back before traffic is released', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  fixture.service.failHealthVersion = '0.4.0';
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.rolledBack, true, result.rollbackError);
  assert.equal(result.stage, 'health');
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-current');
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fixture.service.trafficHeld, false);
  assert.deepEqual(fixture.service.events, [
    'hold',
    'stop',
    'start',
    'health:0.4.0',
    'stop',
    'start',
    'health:0.3.0',
    'release',
  ]);
});

test('a start failure also restores the old release and releases traffic', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  fixture.service.failStartVersion = '0.4.0';
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.rolledBack, true, result.rollbackError);
  assert.equal(result.stage, 'start');
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fixture.service.trafficHeld, false);
});

test('a target release that declares the installed version can jump a thirteen-release gap', async (t) => {
  const fixture = makeFixture({ targetVersion: '0.16.0' });
  t.after(fixture.cleanup);
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) return;
  assert.equal(result.fromVersion, '0.3.0');
  assert.equal(result.toVersion, '0.16.0');
  assert.equal(fixture.service.running, '0.16.0');
  assert.equal(fixture.service.trafficHeld, false);
});

test('a bridge chain installs and migrates intermediates under one gate and one restore point', async (t) => {
  const fixture = makeFixture({
    targetVersion: '0.5.0',
    directFrom: ['0.4.0'],
    targetMigrations: [
      { file: '001_init.sql', sql: MIGRATION_ONE },
      { file: '002_add_color.sql', sql: MIGRATION_TWO },
      { file: '003_index.sql', sql: MIGRATION_THREE },
    ],
  });
  t.after(fixture.cleanup);
  const bridge = buildRelease(
    '0.4.0',
    'release-bridge',
    [
      { file: '001_init.sql', sql: MIGRATION_ONE },
      { file: '002_add_color.sql', sql: MIGRATION_TWO },
    ],
    ['0.3.0'],
    fixture.key,
  );
  t.after(() => fs.rmSync(bridge.root, { recursive: true, force: true }));
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
    intermediate: [{ treeRoot: bridge.root, expectedManifestSha256: bridge.manifestSha256 }],
  });
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) return;
  assert.equal(result.fromVersion, '0.3.0');
  assert.equal(result.toVersion, '0.5.0');
  assert.equal(fixture.service.running, '0.5.0');
  assert.equal(fixture.service.events.filter((event) => event === 'hold').length, 1);
  assert.equal(fixture.service.events.filter((event) => event === 'start').length, 1);
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-target');
  const db = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    assert.deepEqual(
      (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((row) => row.version),
      [1, 2, 3],
    );
    const index = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'notes_body_idx'").get() as { name: string } | undefined;
    assert.equal(index?.name, 'notes_body_idx');
  } finally {
    db.close();
  }
  const snapshot = verifySnapshot(result.snapshot.directory, {
    expectedManifestSha256: result.snapshot.manifestSha256,
  });
  assert.equal(snapshot.context.kind, 'update');
  assert.equal(snapshot.context.toVersion, '0.5.0');
});

test('incompatible upgrade policy and a unit without the stable link stop before traffic is held', async (t) => {
  const fixture = makeFixture({ directFrom: ['0.2.0'] });
  t.after(fixture.cleanup);
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const rejected = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(rejected.ok, false);
  if (rejected.ok) return;
  assert.equal(rejected.stage, 'validate');
  assert.deepEqual(fixture.service.events, []);
  assert.equal(fixture.service.running, '0.3.0');

  const noLink = makeFixture({ unitLine: 'ExecStart=/opt/other' });
  t.after(noLink.cleanup);
  const targetTwo = await noLink.target();
  t.after(() => fs.rmSync(targetTwo.root, { recursive: true, force: true }));
  const rejectedTwo = await engine(noLink).apply({
    treeRoot: targetTwo.root,
    expectedManifestSha256: targetTwo.manifestSha256,
    jobId: noLink.jobId,
    snapshotsDir: noLink.snapshotsDir,
  });
  assert.equal(rejectedTwo.ok, false);
  if (rejectedTwo.ok) return;
  assert.equal(rejectedTwo.stage, 'validate');
  assert.match(rejectedTwo.message, /service unit/);
});

test('a preflight refusal does not stop the running release', async (t) => {
  const fixture = makeFixture({
    targetMigrations: [
      { file: '001_init.sql', sql: `${MIGRATION_ONE}-- target changed one\n` },
      { file: '002_add_color.sql', sql: MIGRATION_TWO },
    ],
  });
  t.after(fixture.cleanup);
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.stage, 'preflight');
  assert.equal(fixture.service.running, '0.3.0');
  assert.deepEqual(fixture.service.events, []);
});


async function applyTarget(fixture: Fixture): Promise<{
  target: BuiltRelease;
  outcome: Awaited<ReturnType<UpdateTransaction['apply']>>;
}> {
  const target = await fixture.target();
  const outcome = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
  });
  return { target, outcome };
}

function rollbackEngine(fixture: Fixture, onStage?: (stage: string) => void): RollbackTransaction {
  return new RollbackTransaction({
    layout: fixture.layout,
    trustedKeys: [fixture.key.trusted],
    service: fixture.service,
    ...(onStage ? { onStage: (stage) => onStage(stage) } : {}),
  });
}

test('a manual rollback restores the previous release and data and keeps a safety snapshot', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const { target, outcome } = await applyTarget(fixture);
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
  if (!outcome.ok) return;

  const db = new DatabaseSync(fixture.layout.databasePath);
  try {
    db.exec("INSERT INTO notes (body, color) VALUES ('after update', 'red')");
  } finally {
    db.close();
  }
  fs.writeFileSync(path.join(fixture.layout.uploadsDir, 'after-update.txt'), 'new data\n');
  const stages: string[] = [];
  const result = await rollbackEngine(fixture, (stage) => stages.push(stage)).apply({
    jobId: 'rollback-1',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: outcome.snapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) return;
  assert.equal(result.fromVersion, '0.4.0');
  assert.equal(result.toVersion, '0.3.0');
  assert.equal(result.safetySnapshot.id, 'rollback-1');
  assert.deepEqual(stages, [
    'validate',
    'hold-traffic',
    'stop',
    'safety-snapshot',
    'restore',
    'switch',
    'start',
    'health',
    'admit',
    'complete',
  ]);
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-current');
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fixture.service.trafficHeld, false);

  const restored = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    const columns = (restored.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((row) => row.name);
    assert.deepEqual(columns, ['id', 'body']);
    assert.deepEqual(
      (restored.prepare('SELECT body FROM notes').all() as Array<Record<string, unknown>>).map((row) => ({ ...row })),
      [{ body: 'before update' }],
    );
  } finally {
    restored.close();
  }
  assert.equal(fs.readFileSync(path.join(fixture.layout.uploadsDir, 'message.txt'), 'utf8'), 'before update\n');
  assert.equal(fs.existsSync(path.join(fixture.layout.uploadsDir, 'after-update.txt')), false);

  const safetyManifest = verifySnapshot(result.safetySnapshot.directory, {
    expectedManifestSha256: result.safetySnapshot.manifestSha256,
  });
  assert.equal(safetyManifest.context.kind, 'manual-rollback-safety');
  assert.equal(safetyManifest.context.fromVersion, '0.4.0');
  const safetyDb = new DatabaseSync(path.join(result.safetySnapshot.directory, 'database.sqlite'), { readOnly: true });
  try {
    assert.deepEqual(
      (safetyDb.prepare('SELECT body, color FROM notes').all() as Array<Record<string, unknown>>).map((row) => ({ ...row })),
      [
        { body: 'before update', color: null },
        { body: 'after update', color: 'red' },
      ],
    );
  } finally {
    safetyDb.close();
  }

  const again = await rollbackEngine(fixture).apply({
    jobId: 'rollback-2',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: outcome.snapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(again.ok, false);
  if (again.ok) return;
  assert.equal(again.stage, 'validate');
  assert.equal(again.restoredCurrent, true);
  assert.equal(fixture.service.running, '0.3.0');
});

test('a rollback installs the recorded release when it was pruned from the release store', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const { target, outcome } = await applyTarget(fixture);
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
  if (!outcome.ok) return;
  const oldDirectory = path.join(fixture.layout.releasesDir, 'release-current');
  fs.rmSync(oldDirectory, { recursive: true, force: true });
  assert.equal(fs.existsSync(oldDirectory), false);

  const result = await rollbackEngine(fixture).apply({
    jobId: 'rollback-acquire',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: outcome.snapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
    release: {
      treeRoot: fixture.currentRelease.root,
      expectedManifestSha256: fixture.currentRelease.manifestSha256,
    },
  });
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  assert.equal(fs.existsSync(oldDirectory), true);
  assert.equal(fixture.service.running, '0.3.0');
});

test('a retained rollback safety copy can be reinstated as a separate deliberate restore', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const { target, outcome } = await applyTarget(fixture);
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
  if (!outcome.ok) return;
  const db = new DatabaseSync(fixture.layout.databasePath);
  try {
    db.exec("INSERT INTO notes (body, color) VALUES ('after update', 'red')");
  } finally {
    db.close();
  }
  fs.writeFileSync(path.join(fixture.layout.uploadsDir, 'after-update.txt'), 'new data\n');
  const rollback = await rollbackEngine(fixture).apply({
    jobId: 'rollback-1',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: outcome.snapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(rollback.ok, true, rollback.ok ? '' : rollback.message);
  if (!rollback.ok) return;
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fs.existsSync(path.join(fixture.layout.uploadsDir, 'after-update.txt')), false);

  const reinstated = await rollbackEngine(fixture).apply({
    jobId: 'reinstatement-1',
    snapshotJobId: 'rollback-1',
    snapshotDirectory: rollback.safetySnapshot.directory,
    expectedSnapshotManifestSha256: rollback.safetySnapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(reinstated.ok, true, reinstated.ok ? '' : reinstated.message);
  if (!reinstated.ok) return;
  assert.equal(reinstated.fromVersion, '0.3.0');
  assert.equal(reinstated.toVersion, '0.4.0');
  assert.equal(fixture.service.running, '0.4.0');
  assert.equal(fixture.service.trafficHeld, false);
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-target');
  assert.equal(fs.readFileSync(path.join(fixture.layout.uploadsDir, 'after-update.txt'), 'utf8'), 'new data\n');
  const currentDb = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    assert.deepEqual(
      (currentDb.prepare('SELECT body, color FROM notes').all() as Array<Record<string, unknown>>).map((row) => ({ ...row })),
      [
        { body: 'before update', color: null },
        { body: 'after update', color: 'red' },
      ],
    );
  } finally {
    currentDb.close();
  }
  const newSafety = verifySnapshot(reinstated.safetySnapshot.directory, {
    expectedManifestSha256: reinstated.safetySnapshot.manifestSha256,
  });
  assert.equal(newSafety.context.kind, 'manual-rollback-safety');
  assert.equal(newSafety.context.fromVersion, '0.3.0');
  assert.equal(newSafety.context.toVersion, '0.4.0');
  assert.equal(newSafety.context.sourceSnapshotJobId, 'rollback-1');
});

test('a failed rollback start restores the version and data that existed before the restore', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const { target, outcome } = await applyTarget(fixture);
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
  if (!outcome.ok) return;
  const db = new DatabaseSync(fixture.layout.databasePath);
  try {
    db.exec("INSERT INTO notes (body, color) VALUES ('after update', 'red')");
  } finally {
    db.close();
  }
  fixture.service.failStartVersion = '0.3.0';
  const result = await rollbackEngine(fixture).apply({
    jobId: 'rollback-fail',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: outcome.snapshot.manifestSha256,
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.stage, 'start');
  assert.equal(result.restoredCurrent, true, result.rollbackError);
  assert.equal(result.recoveryRequired, false);
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-target');
  assert.equal(fixture.service.running, '0.4.0');
  assert.equal(fixture.service.trafficHeld, false);
  const currentDb = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    assert.deepEqual(
      (currentDb.prepare('SELECT body, color FROM notes').all() as Array<Record<string, unknown>>).map((row) => ({ ...row })),
      [
        { body: 'before update', color: null },
        { body: 'after update', color: 'red' },
      ],
    );
  } finally {
    currentDb.close();
  }
});

test('rollback refuses a snapshot digest that no longer matches its recorded restore point', async (t) => {
  const fixture = makeFixture();
  t.after(fixture.cleanup);
  const { target, outcome } = await applyTarget(fixture);
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
  if (!outcome.ok) return;
  const before = fixture.service.events.length;
  const result = await rollbackEngine(fixture).apply({
    jobId: 'rollback-bad-digest',
    snapshotJobId: fixture.jobId,
    snapshotDirectory: outcome.snapshot.directory,
    expectedSnapshotManifestSha256: '0'.repeat(64),
    snapshotsDir: fixture.snapshotsDir,
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.stage, 'validate');
  assert.equal(result.restoredCurrent, true);
  assert.equal(result.recoveryRequired, false);
  assert.equal(fixture.service.running, '0.4.0');
  assert.equal(fixture.service.events.length, before);
});


test('a failed bridge migration restores the pre-bridge state and current release', async (t) => {
  const fixture = makeFixture({
    targetVersion: '0.5.0',
    directFrom: ['0.4.0'],
  });
  t.after(fixture.cleanup);
  const bridge = buildRelease(
    '0.4.0',
    'release-bridge-bad',
    [
      { file: '001_init.sql', sql: MIGRATION_ONE },
      { file: '002_bad.sql', sql: MIGRATION_BAD },
    ],
    ['0.3.0'],
    fixture.key,
  );
  t.after(() => fs.rmSync(bridge.root, { recursive: true, force: true }));
  const target = await fixture.target();
  t.after(() => fs.rmSync(target.root, { recursive: true, force: true }));
  const result = await engine(fixture).apply({
    treeRoot: target.root,
    expectedManifestSha256: target.manifestSha256,
    jobId: fixture.jobId,
    snapshotsDir: fixture.snapshotsDir,
    intermediate: [{ treeRoot: bridge.root, expectedManifestSha256: bridge.manifestSha256 }],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.rolledBack, true, result.rollbackError);
  assert.equal(result.stage, 'migrate');
  assert.equal(path.basename(fs.realpathSync(fixture.layout.currentLink)), 'release-current');
  assert.equal(fixture.service.running, '0.3.0');
  assert.equal(fixture.service.trafficHeld, false);
  const db = new DatabaseSync(fixture.layout.databasePath, { readOnly: true });
  try {
    const columns = (db.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((row) => row.name);
    assert.deepEqual(columns, ['id', 'body']);
    assert.deepEqual(
      (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((row) => row.version),
      [1],
    );
  } finally {
    db.close();
  }
});
