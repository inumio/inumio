import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { repoRoot } from '../src/server/config.js';
import { openDatabase } from '../src/server/db.js';
import {
  createSnapshot,
  restoreSnapshot,
  SnapshotError,
  verifySnapshot,
  type SnapshotResult,
} from '../src/updater/snapshot.js';

interface Fixture {
  root: string;
  dbPath: string;
  uploads: string;
  environment: string;
  snapshotDir: string;
  snapshot: SnapshotResult;
}

function setTime(file: string, value: number): void {
  fs.utimesSync(file, new Date(value), new Date(value));
}

async function makeFixture(): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-snapshot-'));
  const dbPath = path.join(root, 'inumio.sqlite');
  const uploads = path.join(root, 'uploads');
  const environment = path.join(root, 'inumio.env');
  fs.mkdirSync(path.join(uploads, 'nested'), { recursive: true });
  fs.mkdirSync(path.join(uploads, 'empty-dir'));
  fs.writeFileSync(path.join(uploads, 'a.txt'), 'first upload\n');
  fs.writeFileSync(path.join(uploads, 'nested', 'b.bin'), Buffer.from([0, 1, 2, 3, 255]));
  fs.writeFileSync(environment, 'SECRET=not-a-real-secret\n');
  fs.chmodSync(path.join(uploads, 'a.txt'), 0o640);
  fs.chmodSync(path.join(uploads, 'nested', 'b.bin'), 0o600);
  fs.chmodSync(environment, 0o600);
  setTime(path.join(uploads, 'a.txt'), 1_700_000_000_000);
  setTime(environment, 1_700_000_000_000);
  const opened = openDatabase(dbPath, path.join(repoRoot, 'migrations'));
  opened.db.exec('CREATE TABLE snapshot_probe (value TEXT NOT NULL)');
  opened.db.exec("INSERT INTO snapshot_probe VALUES ('before')");
  opened.db.close();
  const snapshotDir = path.join(root, 'restore-points', 'one');
  const snapshot = await createSnapshot({
    destination: snapshotDir,
    id: 'restore-point-one',
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    context: { reason: 'pre-update', applicationVersion: '0.3.0-test' },
    databasePath: dbPath,
    directories: [{ name: 'uploads', path: uploads }],
    files: [{ name: 'environment', path: environment }],
  });
  return { root, dbPath, uploads, environment, snapshotDir, snapshot };
}

async function cleanup(fixture: Fixture): Promise<void> {
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

test('a snapshot captures the database and every file with checked metadata', async () => {
  const fixture = await makeFixture();
  try {
    const { manifest } = fixture.snapshot;
    assert.equal(manifest.formatVersion, 1);
    assert.equal(manifest.id, 'restore-point-one');
    assert.equal(manifest.context.reason, 'pre-update');
    assert.equal(manifest.database.sha256.length, 64);
    assert.equal(manifest.database.uid, fs.statSync(fixture.dbPath).uid);
    assert.equal(manifest.database.gid, fs.statSync(fixture.dbPath).gid);
    assert.equal(manifest.files[0]!.uid, fs.statSync(fixture.environment).uid);
    assert.equal(manifest.files[0]!.gid, fs.statSync(fixture.environment).gid);
    assert.match(fixture.snapshot.manifestSha256, /^[0-9a-f]{64}$/);
    assert.equal(manifest.directories.length, 1);
    assert.equal(
      manifest.directories[0]!.entries.filter((entry) => entry.type === 'file').length,
      2,
    );
    assert.ok(manifest.directories[0]!.entries.some((entry) => entry.type === 'directory' && entry.path === 'empty-dir'));
    assert.equal(manifest.files[0]!.name, 'environment');

    const manifestText = fs.readFileSync(path.join(fixture.snapshotDir, 'manifest.json'), 'utf8');
    assert.equal(manifestText.includes(fixture.root), false, 'the snapshot must not store source paths');
    assert.equal((fs.statSync(path.join(fixture.snapshotDir, 'database.sqlite')).mode & 0o777), 0o600);
    assert.equal((fs.statSync(path.join(fixture.snapshotDir, 'files', 'environment')).mode & 0o777), 0o600);
    assert.equal(
      (fs.statSync(path.join(fixture.snapshotDir, 'data', 'uploads', 'a.txt')).mode & 0o777),
      0o600,
    );

    const verified = verifySnapshot(fixture.snapshotDir, {
      expectedManifestSha256: fixture.snapshot.manifestSha256,
    });
    assert.equal(verified.id, manifest.id);
    assert.throws(
      () => verifySnapshot(fixture.snapshotDir, { expectedManifestSha256: '0'.repeat(64) }),
      /recorded digest/,
    );

    const databaseHeader = Buffer.alloc(20);
    const descriptor = fs.openSync(path.join(fixture.snapshotDir, 'database.sqlite'), 'r');
    fs.readSync(descriptor, databaseHeader, 0, 20, 0);
    fs.closeSync(descriptor);
    assert.equal(databaseHeader[18], 1, 'the snapshot database must not depend on a WAL sidecar');
  } finally {
    await cleanup(fixture);
  }
});

test('restore replaces database, files and sidecars and leaves no restore fragments', async () => {
  const fixture = await makeFixture();
  try {
    // Mutate every captured source after the snapshot.
    const opened = openDatabase(fixture.dbPath, path.join(repoRoot, 'migrations'));
    opened.db.exec("UPDATE snapshot_probe SET value = 'after'");
    opened.db.close();
    fs.writeFileSync(fixture.dbPath + '-wal', Buffer.from('stale wal'));
    fs.writeFileSync(fixture.dbPath + '-shm', Buffer.from('stale shm'));
    fs.writeFileSync(fixture.dbPath + '-journal', Buffer.from('stale journal'));
    fs.writeFileSync(fixture.environment, 'CHANGED=1\n');
    fs.writeFileSync(path.join(fixture.uploads, 'a.txt'), 'changed\n');
    fs.rmSync(path.join(fixture.uploads, 'nested', 'b.bin'));
    fs.rmSync(path.join(fixture.uploads, 'empty-dir'), { recursive: true });
    fs.writeFileSync(path.join(fixture.uploads, 'stray.txt'), 'stray\n');

    const result = restoreSnapshot(fixture.snapshotDir, {
      databasePath: fixture.dbPath,
      directories: { uploads: fixture.uploads },
      files: { environment: fixture.environment },
    });
    assert.equal(result.snapshotId, 'restore-point-one');
    assert.equal(result.restoredDirectories, 1);
    assert.equal(result.restoredFiles, 2);
    assert.equal(fs.readFileSync(path.join(fixture.uploads, 'a.txt'), 'utf8'), 'first upload\n');
    assert.deepEqual(fs.readFileSync(path.join(fixture.uploads, 'nested', 'b.bin')), Buffer.from([0, 1, 2, 3, 255]));
    assert.equal(fs.existsSync(path.join(fixture.uploads, 'stray.txt')), false);
    assert.equal(fs.existsSync(fixture.dbPath + '-wal'), false);
    assert.equal(fs.existsSync(fixture.dbPath + '-shm'), false);
    assert.equal(fs.existsSync(fixture.dbPath + '-journal'), false);
    assert.equal(fs.readFileSync(fixture.environment, 'utf8'), 'SECRET=not-a-real-secret\n');
    assert.equal(fs.statSync(fixture.dbPath).mode & 0o777, fixture.snapshot.manifest.database.mode);
    assert.equal(fs.statSync(path.join(fixture.uploads, 'a.txt')).mode & 0o777, 0o640);
    assert.equal(fs.statSync(path.join(fixture.environment)).mode & 0o777, 0o600);
    assert.ok(Math.abs(fs.statSync(path.join(fixture.uploads, 'a.txt')).mtimeMs - 1_700_000_000_000) < 2);

    const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
    try {
      const row = db.prepare('SELECT value FROM snapshot_probe').get() as { value: string };
      assert.equal(row.value, 'before');
      assert.equal((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'delete');
    } finally {
      db.close();
    }
    assert.equal(
      fs.readdirSync(fixture.root).filter((name) => name.includes('.restore-')).length,
      0,
    );
    assert.equal(verifySnapshot(fixture.snapshotDir).id, 'restore-point-one');
  } finally {
    await cleanup(fixture);
  }
});

test('tampered snapshot content is refused before any target changes', async () => {
  const fixture = await makeFixture();
  try {
    const target = path.join(fixture.uploads, 'a.txt');
    fs.writeFileSync(path.join(fixture.snapshotDir, 'data', 'uploads', 'a.txt'), 'tampered\n');
    assert.throws(() => verifySnapshot(fixture.snapshotDir), /does not match its manifest/);
    assert.throws(
      () =>
        restoreSnapshot(fixture.snapshotDir, {
          databasePath: fixture.dbPath,
          directories: { uploads: fixture.uploads },
          files: { environment: fixture.environment },
        }),
      /does not match its manifest/,
    );
    assert.equal(fs.readFileSync(target, 'utf8'), 'first upload\n');
    const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
    try {
      assert.equal((db.prepare('SELECT value FROM snapshot_probe').get() as { value: string }).value, 'before');
    } finally {
      db.close();
    }
  } finally {
    await cleanup(fixture);
  }
});

test('snapshot creation refuses symbolic links and removes its incomplete directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-snapshot-link-'));
  try {
    const dbPath = path.join(dir, 'db.sqlite');
    openDatabase(dbPath, path.join(repoRoot, 'migrations')).db.close();
    const uploads = path.join(dir, 'uploads');
    fs.mkdirSync(uploads);
    fs.symlinkSync('/etc/hosts', path.join(uploads, 'outside-link'));
    const destination = path.join(dir, 'snapshot');
    await assert.rejects(
      createSnapshot({
        destination,
        databasePath: dbPath,
        directories: [{ name: 'uploads', path: uploads }],
      }),
      SnapshotError,
    );
    assert.equal(fs.existsSync(destination), false);
    assert.equal(
      fs.readdirSync(dir).filter((name) => name.includes('.tmp')).length,
      0,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failure while staging one target removes earlier staging and leaves the live files alone', async () => {
  const fixture = await makeFixture();
  try {
    const tooLong = path.join(fixture.root, 'x'.repeat(240));
    assert.throws(
      () =>
        restoreSnapshot(fixture.snapshotDir, {
          databasePath: fixture.dbPath,
          directories: { uploads: fixture.uploads },
          files: { environment: tooLong },
        }),
      (error: unknown) => error instanceof Error,
    );
    assert.equal(fs.readFileSync(path.join(fixture.uploads, 'a.txt'), 'utf8'), 'first upload\n');
    assert.equal(
      fs.readdirSync(path.join(fixture.root, 'uploads')).filter((name) => name.includes('.restore-')).length,
      0,
    );
    assert.equal(
      fs.readdirSync(fixture.root).filter((name) => name.includes('.restore-')).length,
      0,
    );
  } finally {
    await cleanup(fixture);
  }
});

test('restore requires a target for every source and refuses overlapping targets', async () => {
  const fixture = await makeFixture();
  try {
    assert.throws(
      () =>
        restoreSnapshot(fixture.snapshotDir, {
          databasePath: fixture.dbPath,
          files: { environment: fixture.environment },
        }),
      /every snapshot directory/,
    );
    assert.throws(
      () =>
        restoreSnapshot(fixture.snapshotDir, {
          databasePath: path.join(fixture.uploads, 'db.sqlite'),
          directories: { uploads: fixture.uploads },
          files: { environment: fixture.environment },
        }),
      /overlap/,
    );
    assert.equal(fs.readFileSync(path.join(fixture.uploads, 'a.txt'), 'utf8'), 'first upload\n');
  } finally {
    await cleanup(fixture);
  }
});
