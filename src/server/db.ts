import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Node's built-in SQLite is synchronous, just like the rest of this server, and it keeps
 * the install free of native modules. Node 22.5+ exposes it behind the ExperimentalWarning;
 * the npm scripts pass --disable-warning=ExperimentalWarning for clean output.
 */
export type DB = DatabaseSync;

export interface Migration {
  version: number;
  name: string;
  file: string;
  sql: string;
  /** SHA-256 of the exact migration file bytes; the applied ledger is checked against it. */
  sha256: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Read numbered SQL files, e.g. 001_init.sql, in numeric order. */
export function loadMigrations(dir: string): Migration[] {
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f));
  const migrations: Migration[] = [];
  const seen = new Set<number>();
  for (const file of files.sort()) {
    const match = /^(\d+)_(.+)\.sql$/.exec(file);
    if (!match) continue;
    const version = Number(match[1]);
    if (seen.has(version)) throw new Error(`duplicate migration version ${version} in ${dir}`);
    seen.add(version);
    migrations.push({
      version,
      name: match[2] ?? file,
      file,
      sql: fs.readFileSync(path.join(dir, file), 'utf8'),
      sha256: sha256File(path.join(dir, file)),
    });
  }
  if (migrations.length === 0) throw new Error(`no migrations found in ${dir}`);
  return migrations;
}

interface AppliedMigration {
  version: number;
  name: string;
  applied_at: string;
  sha256: string | null;
}

function ledgerColumns(db: DB): string[] {
  const rows = db.prepare('PRAGMA table_info(schema_migrations)').all() as Array<{ name?: unknown }>;
  return rows.map((row) => String(row.name ?? ''));
}

function ensureApplyLedger(db: DB): void {
  const columns = ledgerColumns(db);
  if (columns.length === 0) {
    db.exec(`
      CREATE TABLE schema_migrations (
        version    INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        sha256     TEXT NOT NULL
      );
    `);
    return;
  }
  if (!columns.includes('sha256')) {
    db.exec('ALTER TABLE schema_migrations ADD COLUMN sha256 TEXT');
  }
}

function appliedRows(db: DB): AppliedMigration[] {
  if (!ledgerColumns(db).includes('sha256')) {
    throw new MigrationError(
      'the migration ledger has no checksums; run the migration once before using verify-only startup',
    );
  }
  return db
    .prepare('SELECT version, name, applied_at, sha256 FROM schema_migrations ORDER BY version')
    .all() as unknown as AppliedMigration[];
}

function compareLedger(rows: AppliedMigration[], migrations: Migration[]): void {
  const byVersion = new Map(rows.map((row) => [row.version, row]));
  const known = new Set(migrations.map((migration) => migration.version));
  for (const row of rows) {
    if (!known.has(row.version)) {
      throw new MigrationError(
        `the database has migration ${row.version}, which this release does not contain; refusing to run older code against newer data`,
      );
    }
  }
  for (const migration of migrations) {
    const row = byVersion.get(migration.version);
    if (!row) {
      throw new MigrationError(`migration ${migration.file} has not been applied to this database`);
    }
    if (row.name !== migration.name) {
      throw new MigrationError(
        `migration ${migration.version} was applied as ${JSON.stringify(row.name)} but is now named ${JSON.stringify(migration.name)}`,
      );
    }
    if (row.sha256 === null) {
      throw new MigrationError(
        `migration ${migration.file} has no recorded checksum; run the migration once before verify-only startup`,
      );
    }
    if (row.sha256 !== migration.sha256) {
      throw new MigrationError(
        `migration ${migration.file} does not match the checksum recorded when it was applied`,
      );
    }
  }
}

/**
 * Apply pending migrations and their bookkeeping rows as one transaction. Existing ledgers
 * are upgraded with a checksum for rows that predate it; that adoption trusts the files of
 * the release being installed and happens only on a normal migration run, never during
 * verify-only startup.
 */
export function applyMigrations(db: DB, dir: string): Migration[] {
  const migrations = loadMigrations(dir);
  // A migration that rebuilds a referenced table (SQLite's documented way to remove a
  // constraint) must drop its old copy without cascading or refusing child rows. Enforce
  // foreign keys everywhere else, check the result before commit, then restore the
  // connection's original setting.
  const foreignKeysRow = db.prepare('PRAGMA foreign_keys').get() as
    | { foreign_keys?: number | bigint }
    | undefined;
  const foreignKeysWereOn = Number(foreignKeysRow?.foreign_keys ?? 0) === 1;
  if (foreignKeysWereOn) db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      ensureApplyLedger(db);
      const rows = db
        .prepare('SELECT version, name, applied_at, sha256 FROM schema_migrations ORDER BY version')
        .all() as unknown as AppliedMigration[];
      const byVersion = new Map(rows.map((row) => [row.version, row]));
      const applied: Migration[] = [];
      const record = db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at, sha256) VALUES (?, ?, ?, ?)',
      );
      const adopt = db.prepare('UPDATE schema_migrations SET sha256 = ? WHERE version = ?');
      for (const migration of migrations) {
        const existing = byVersion.get(migration.version);
        if (existing) {
          if (existing.name !== migration.name) {
            throw new MigrationError(
              `migration ${migration.version} was applied as ${JSON.stringify(existing.name)} but is now named ${JSON.stringify(migration.name)}`,
            );
          }
          if (existing.sha256 === null) {
            adopt.run(migration.sha256, migration.version);
          } else if (existing.sha256 !== migration.sha256) {
            throw new MigrationError(
              `migration ${migration.file} does not match the checksum recorded when it was applied`,
            );
          }
          continue;
        }
        db.exec(migration.sql);
        record.run(migration.version, migration.name, new Date().toISOString(), migration.sha256);
        applied.push(migration);
      }
      const known = new Set(migrations.map((migration) => migration.version));
      for (const row of rows) {
        if (!known.has(row.version)) {
          throw new MigrationError(
            `the database has migration ${row.version}, which this release does not contain; refusing to run older code against newer data`,
          );
        }
      }
      if (foreignKeysWereOn) {
        const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<{
          table?: unknown;
          rowid?: unknown;
          parent?: unknown;
        }>;
        if (violations.length > 0) {
          const first = violations[0];
          throw new MigrationError(
            `migrations left a foreign key violation in ${String(first?.table ?? 'unknown')} row ${String(first?.rowid ?? 'unknown')} referencing ${String(first?.parent ?? 'unknown')}`,
          );
        }
      }
      db.exec('COMMIT');
      return applied;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The original failure is more useful than a failed rollback of a failed transaction.
      }
      throw error;
    }
  } finally {
    if (foreignKeysWereOn) db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Compare the applied ledger with a release's migration set without applying anything.
 * Every applied migration must exist in the release with the same name and checksum;
 * migrations that this release adds are returned as pending. This is the preflight
 * question, whereas `verifyMigrations` is the boot-time exact-match question.
 */
export function checkMigrations(
  db: DB,
  dir: string,
): { applied: number[]; pending: Migration[]; schemaVersion: number } {
  const migrations = loadMigrations(dir);
  const known = new Map(migrations.map((migration) => [migration.version, migration]));
  const rows = appliedRows(db);
  const applied = new Set<number>();
  for (const row of rows) {
    const migration = known.get(row.version);
    if (!migration) {
      throw new MigrationError(
        `the database has migration ${row.version}, which this release does not contain; refusing to run older code against newer data`,
      );
    }
    if (row.name !== migration.name) {
      throw new MigrationError(
        `migration ${migration.version} was applied as ${JSON.stringify(row.name)} but is now named ${JSON.stringify(migration.name)}`,
      );
    }
    if (row.sha256 !== migration.sha256) {
      throw new MigrationError(
        `migration ${migration.file} does not match the checksum recorded when it was applied`,
      );
    }
    applied.add(row.version);
  }
  const pending = migrations.filter((migration) => !applied.has(migration.version));
  return {
    applied: migrations.filter((migration) => applied.has(migration.version)).map((migration) => migration.version),
    pending,
    schemaVersion: migrations[migrations.length - 1]?.version ?? 0,
  };
}

/**
 * Prove that this database is exactly at the schema supplied by this release without
 * writing to it. The connection is read-only, so a pending or changed migration cannot
 * start a production migration during application boot.
 */
export function verifyMigrations(db: DB, dir: string): void {
  const columns = ledgerColumns(db);
  if (columns.length === 0) {
    throw new MigrationError('the migration ledger is missing; this database has not been initialised');
  }
  compareLedger(appliedRows(db), loadMigrations(dir));
}

export interface OpenDatabaseResult {
  db: DB;
  applied: Migration[];
}

export interface OpenDatabaseOptions {
  /** `verify` refuses pending, missing or changed migrations without writing to the file. `verify-runtime` additionally returns a writable connection for the running app. */
  mode?: 'apply' | 'verify' | 'verify-runtime';
}

/** Open (or create) the SQLite database, enable WAL, and bring the schema up to date. */
export function openDatabase(
  dbPath: string,
  migrationsDir: string,
  options: OpenDatabaseOptions = {},
): OpenDatabaseResult {
  const mode = options.mode ?? 'apply';
  if (mode === 'verify' || mode === 'verify-runtime') {
    if (!fs.existsSync(dbPath)) throw new MigrationError('the database file does not exist');
    // Verify on a read-only connection. A verify-only boot must not apply or rewrite the
    // schema. For the running application, close that checker and reopen the same database
    // writable so sessions, messages and other normal writes continue to work.
    const verifier = new DatabaseSync(dbPath, { readOnly: true });
    try {
      verifier.exec('PRAGMA foreign_keys = ON;');
      verifier.exec('PRAGMA busy_timeout = 5000;');
      verifyMigrations(verifier, migrationsDir);
    } catch (error) {
      verifier.close();
      throw error;
    }
    if (mode === 'verify') return { db: verifier, applied: [] };
    verifier.close();
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec('PRAGMA busy_timeout = 5000;');
      db.exec('PRAGMA synchronous = NORMAL;');
      return { db, applied: [] };
    } catch (error) {
      db.close();
      throw error;
    }
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA synchronous = NORMAL;');
    const applied = applyMigrations(db, migrationsDir);
    return { db, applied };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function isWal(db: DB): boolean {
  const row = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
  return (row?.journal_mode ?? '').toLowerCase() === 'wal';
}
