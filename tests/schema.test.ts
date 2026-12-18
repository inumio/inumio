import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { isWal, loadMigrations, openDatabase } from '../src/server/db.js';
import { loadConfig, repoRoot } from '../src/server/config.js';
import { openTestApp } from './helpers.js';

test('migrations are numbered and applied once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  try {
    const migrations = loadMigrations(path.join(repoRoot, 'migrations'));
    assert.ok(migrations.length >= 1);
    assert.deepEqual(
      migrations.map((migration) => migration.version),
      [...migrations.map((migration) => migration.version)].sort((a, b) => a - b),
    );
    assert.equal(new Set(migrations.map((migration) => migration.version)).size, migrations.length);

    const first = openDatabase(dbPath, path.join(repoRoot, 'migrations'));
    assert.equal(first.applied.length, migrations.length);
    assert.ok(isWal(first.db));

    const tables = (
      first.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    for (const table of ['users', 'rooms', 'room_members', 'messages', 'sessions', 'schema_migrations']) {
      assert.ok(tables.includes(table), `missing table ${table}`);
    }
    const appliedRows = first.db
      .prepare('SELECT COUNT(*) AS n FROM schema_migrations')
      .get() as { n: number };
    assert.equal(appliedRows.n, migrations.length);
    first.db.close();

    const second = openDatabase(dbPath, path.join(repoRoot, 'migrations'));
    assert.equal(second.applied.length, 0, 'restart must not reapply migrations');
    assert.equal(isWal(second.db), true);
    second.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('foreign keys are enforced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-'));
  const { db } = openDatabase(path.join(dir, 'inumio.sqlite'), path.join(repoRoot, 'migrations'));
  try {
    assert.throws(() => {
      db.prepare(
        "INSERT INTO messages (id, room_id, user_id, body, created_at) VALUES ('m1', 'nope', 'nope', 'x', '2026-01-01T00:00:00.000Z')",
      ).run();
    });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migration 024 releases a tombstoned name without losing referenced history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-reuse-'));
  const source = path.join(repoRoot, 'migrations');
  const beforeReuse = path.join(dir, 'before-reuse');
  fs.mkdirSync(beforeReuse);
  for (const file of fs.readdirSync(source)) {
    if (file.startsWith('024_')) continue;
    fs.copyFileSync(path.join(source, file), path.join(beforeReuse, file));
  }
  try {
    const old = openDatabase(path.join(dir, 'inumio.sqlite'), beforeReuse);
    old.db.exec(`
      INSERT INTO users (id, username, username_lower, display_name, password_hash, created_at)
        VALUES ('u-live', 'alice', 'alice', 'Alice', 'hash', '2026-01-01T00:00:00.000Z');
      INSERT INTO users (id, username, username_lower, display_name, password_hash, created_at, deleted_at)
        VALUES ('u-dead', 'bob', 'bob', 'Bob', 'hash', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
      INSERT INTO rooms (id, name, name_lower, display_name, created_by, created_at)
        VALUES ('r1', 'general', 'general', 'General', 'u-live', '2026-01-01T00:00:00.000Z');
      INSERT INTO room_members (room_id, user_id, joined_at)
        VALUES ('r1', 'u-live', '2026-01-01T00:00:00.000Z'), ('r1', 'u-dead', '2026-01-01T00:00:00.000Z');
      INSERT INTO messages (id, room_id, user_id, body, created_at)
        VALUES ('m1', 'r1', 'u-dead', 'history', '2026-01-01T00:00:00.000Z');
      INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
        VALUES ('token', 'u-live', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
      INSERT INTO registrations
        (id, username, username_lower, display_name, status, created_at, decided_at, user_id)
        VALUES ('reg-old', 'bob', 'bob', 'Bob', 'approved', '2026-01-01T00:00:00.000Z',
                '2026-01-01T00:00:00.000Z', 'u-dead');
    `);
    old.db.close();

    const upgraded = openDatabase(path.join(dir, 'inumio.sqlite'), source);
    try {
      assert.ok(upgraded.applied.some((migration) => migration.version === 24));
      assert.equal(
        (upgraded.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE id = ?').get('m1') as {
          n: number;
        }).n,
        1,
        'referenced message history survives the table rebuild',
      );
      assert.equal(
        (upgraded.db.prepare('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?').get('r1') as {
          n: number;
        }).n,
        2,
        'memberships survive the table rebuild',
      );
      assert.equal(
        (upgraded.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get('token') as {
          n: number;
        }).n,
        1,
        'cascading child rows are not deleted while foreign keys are disabled',
      );
      assert.equal(
        (upgraded.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys,
        1,
        'foreign-key enforcement is restored after migration',
      );
      const tombstone = upgraded.db
        .prepare('SELECT username, deleted_at FROM users WHERE id = ?')
        .get('u-dead') as { username: string; deleted_at: string };
      assert.equal(tombstone.username, 'bob');
      assert.ok(tombstone.deleted_at);

      // A new live account and a new pending registration can claim the released name.
      upgraded.db
        .prepare(
          `INSERT INTO users (id, username, username_lower, display_name, password_hash, created_at)
           VALUES ('u-new', 'bob', 'bob', 'Another Bob', 'hash', '2026-01-03T00:00:00.000Z')`,
        )
        .run();
      upgraded.db
        .prepare(
          `INSERT INTO registrations
             (id, username, username_lower, display_name, password_hash, status, created_at)
           VALUES ('reg-new', 'bob', 'bob', 'Pending Bob', 'hash', 'pending',
                   '2026-01-03T00:00:00.000Z')`,
        )
        .run();
      assert.throws(() =>
        upgraded.db
          .prepare(
            `INSERT INTO users (id, username, username_lower, display_name, password_hash, created_at)
             VALUES ('u-dup', 'bob', 'bob', 'Duplicate', 'hash', '2026-01-03T00:00:00.000Z')`,
          )
          .run(),
      /UNIQUE constraint failed/, 'two live accounts still cannot share a username');
    } finally {
      upgraded.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-only startup accepts the exact schema and writes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-verify-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const migrationsDir = path.join(repoRoot, 'migrations');
  try {
    const first = openDatabase(dbPath, migrationsDir);
    first.db.close();
    const verified = openDatabase(dbPath, migrationsDir, { mode: 'verify' });
    assert.equal(verified.applied.length, 0);
    const rows = verified.db
      .prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE sha256 IS NOT NULL')
      .get() as { n: number };
    assert.equal(rows.n, loadMigrations(migrationsDir).length);
    verified.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-only runtime keeps the verified database writable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-verify-runtime-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const migrationsDir = path.join(repoRoot, 'migrations');
  try {
    const first = openDatabase(dbPath, migrationsDir);
    first.db.close();
    const runtime = openDatabase(dbPath, migrationsDir, { mode: 'verify-runtime' });
    assert.equal(runtime.applied.length, 0);
    runtime.db
      .prepare(
        "INSERT INTO users (id, username, username_lower, display_name, password_hash, role, avatar_color, created_at) VALUES ('u1', 'One', 'one', 'One', 'hash', 'member', '#1D74F5', '2026-01-01T00:00:00.000Z')",
      )
      .run();
    const row = runtime.db.prepare("SELECT username FROM users WHERE id = 'u1'").get() as { username: string };
    assert.equal(row.username, 'One');
    runtime.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-only startup refuses a pending migration without adding its schema', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-pending-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const source = path.join(repoRoot, 'migrations');
  const copied = path.join(dir, 'migrations');
  fs.mkdirSync(copied);
  for (const file of fs.readdirSync(source)) fs.copyFileSync(path.join(source, file), path.join(copied, file));
  fs.writeFileSync(path.join(copied, '999_pending_probe.sql'), 'CREATE TABLE pending_probe (id INTEGER PRIMARY KEY);\n');
  try {
    const first = openDatabase(dbPath, source);
    first.db.close();
    assert.throws(
      () => openDatabase(dbPath, copied, { mode: 'verify' }),
      /has not been applied/,
    );
    const raw = new DatabaseSync(dbPath, { readOnly: true });
    const row = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_probe'")
      .get();
    raw.close();
    assert.equal(row, undefined, 'verify-only startup must not run the pending migration');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an applied migration that changes later is refused by both modes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-changed-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const source = path.join(repoRoot, 'migrations');
  const copied = path.join(dir, 'migrations');
  fs.mkdirSync(copied);
  for (const file of fs.readdirSync(source)) fs.copyFileSync(path.join(source, file), path.join(copied, file));
  try {
    const first = openDatabase(dbPath, source);
    first.db.close();
    fs.appendFileSync(path.join(copied, '001_init.sql'), '\n-- changed after application\n');
    assert.throws(
      () => openDatabase(dbPath, copied, { mode: 'verify' }),
      /does not match the checksum recorded/,
    );
    assert.throws(() => openDatabase(dbPath, copied), /does not match the checksum recorded/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a ledger without checksums is adopted only by an explicit migration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-adopt-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const migrationsDir = path.join(repoRoot, 'migrations');
  try {
    const first = openDatabase(dbPath, migrationsDir);
    first.db.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec('ALTER TABLE schema_migrations DROP COLUMN sha256');
    raw.close();
    assert.throws(
      () => openDatabase(dbPath, migrationsDir, { mode: 'verify' }),
      /no checksums/,
    );
    const adopted = openDatabase(dbPath, migrationsDir);
    assert.equal(adopted.applied.length, 0);
    const row = adopted.db.prepare('SELECT sha256 FROM schema_migrations WHERE version = 1').get() as {
      sha256: string | null;
    };
    assert.match(row.sha256 ?? '', /^[0-9a-f]{64}$/);
    adopted.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('older code refuses a database with migrations it does not contain', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-unknown-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const source = path.join(repoRoot, 'migrations');
  const older = path.join(dir, 'older-migrations');
  fs.mkdirSync(older);
  for (const file of fs.readdirSync(source)) {
    if (file.startsWith('023_')) continue;
    fs.copyFileSync(path.join(source, file), path.join(older, file));
  }
  try {
    const first = openDatabase(dbPath, source);
    first.db.close();
    assert.throws(() => openDatabase(dbPath, older, { mode: 'verify' }), /does not contain/);
    assert.throws(() => openDatabase(dbPath, older), /does not contain/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-only application boot refuses a database that is one migration behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-schema-boot-'));
  const source = path.join(repoRoot, 'migrations');
  const legacy = path.join(dir, 'legacy-migrations');
  fs.mkdirSync(legacy);
  for (const file of fs.readdirSync(source)) {
    if (file.startsWith('024_')) continue;
    fs.copyFileSync(path.join(source, file), path.join(legacy, file));
  }
  try {
    const old = openDatabase(path.join(dir, 'inumio.sqlite'), legacy);
    old.db.close();
    await assert.rejects(
      openTestApp(dir, { migrationMode: 'verify' }),
      /024_reusable_usernames.sql has not been applied/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migration mode is explicit configuration and never guessed from the database', () => {
  const previous = process.env.INUMIO_MIGRATION_MODE;
  try {
    process.env.INUMIO_MIGRATION_MODE = 'verify';
    assert.equal(loadConfig().migrationMode, 'verify');
    delete process.env.INUMIO_MIGRATION_MODE;
    assert.equal(loadConfig().migrationMode, 'auto');
    process.env.INUMIO_MIGRATION_MODE = 'sometimes';
    assert.throws(() => loadConfig(), /INUMIO_MIGRATION_MODE must be/);
  } finally {
    if (previous === undefined) delete process.env.INUMIO_MIGRATION_MODE;
    else process.env.INUMIO_MIGRATION_MODE = previous;
  }
});
