/**
 * Run by the update controller as the application account. The command comes from the
 * release being installed, so a new release uses its own migration code and never the
 * already-running application's code.
 *
 *   node dist/updater/runner.js preflight --db <path> --migrations <dir>
 *   node dist/updater/runner.js migrate   --db <path> --migrations <dir>
 *   node dist/updater/runner.js verify    --db <path> --migrations <dir>
 *
 * Output is one JSON object on stdout. Exit status 0 means the command succeeded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkMigrations, openDatabase } from '../server/db.js';

type Command = 'preflight' | 'migrate' | 'verify';

interface Result {
  ok: boolean;
  command?: Command;
  applied?: number[];
  pending?: number[];
  targetSchemaVersion?: number;
  error?: string;
}

function parse(argv: string[]): { command: Command; db: string; migrations: string } {
  const command = argv[0];
  if (command !== 'preflight' && command !== 'migrate' && command !== 'verify') {
    throw new Error('expected preflight, migrate or verify');
  }
  let db: string | undefined;
  let migrations: string | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--db' && value) {
      db = path.resolve(value);
      index += 1;
    } else if (flag === '--migrations' && value) {
      migrations = path.resolve(value);
      index += 1;
    } else {
      throw new Error(`unknown runner option: ${flag ?? ''}`);
    }
  }
  if (!db || !migrations) throw new Error('--db and --migrations are required');
  return { command, db, migrations };
}

function main(): Result {
  const parsed = parse(process.argv.slice(2));
  if (!fs.existsSync(parsed.db)) throw new Error('the database file does not exist');
  if (parsed.command === 'preflight') {
    const db = new DatabaseSync(parsed.db, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      const state = checkMigrations(db, parsed.migrations);
      return {
        ok: true,
        command: 'preflight',
        applied: state.applied,
        pending: state.pending.map((migration) => migration.version),
        targetSchemaVersion: state.schemaVersion,
      };
    } finally {
      db.close();
    }
  }
  if (parsed.command === 'verify') {
    const opened = openDatabase(parsed.db, parsed.migrations, { mode: 'verify' });
    opened.db.close();
    return { ok: true, command: 'verify', pending: [] };
  }
  const opened = openDatabase(parsed.db, parsed.migrations);
  opened.db.close();
  return {
    ok: true,
    command: 'migrate',
    applied: opened.applied.map((migration) => migration.version),
  };
}

try {
  const result = main();
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const result: Result = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = 1;
}
