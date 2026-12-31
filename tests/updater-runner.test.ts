import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../src/server/config.js';
import { openDatabase } from '../src/server/db.js';

function runRunner(args: string[]): { status: number | null; output: { ok: boolean; [key: string]: unknown } } {
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      path.join(repoRoot, 'src', 'updater', 'runner.ts'),
      ...args,
    ],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  let parsed: { ok?: boolean; [key: string]: unknown } | undefined;
  try {
    parsed = JSON.parse(result.stdout) as { ok?: boolean; [key: string]: unknown };
  } catch {
    throw new Error(`runner did not emit JSON (status ${result.status}): ${result.stdout} ${result.stderr}`);
  }
  return { status: result.status, output: parsed as { ok: boolean; [key: string]: unknown } };
}

test('preflight reports pending migrations without touching the database and migrate then verifies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-runner-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const full = path.join(repoRoot, 'migrations');
  const legacy = path.join(dir, 'legacy');
  fs.mkdirSync(legacy);
  for (const file of fs.readdirSync(full)) {
    if (
      file.startsWith('024_') ||
      file.startsWith('025_') ||
      file.startsWith('026_') ||
      file.startsWith('027_') ||
      file.startsWith('028_') ||
      file.startsWith('029_') ||
      file.startsWith('030_')
    ) {
      continue;
    }
    fs.copyFileSync(path.join(full, file), path.join(legacy, file));
  }
  try {
    const opened = openDatabase(dbPath, legacy);
    opened.db.close();
    const preflight = runRunner(['preflight', '--db', dbPath, '--migrations', full]);
    assert.equal(preflight.status, 0);
    assert.equal(preflight.output.ok, true);
    assert.deepEqual(preflight.output.pending, [24, 25, 26, 27, 28, 29, 30]);
    assert.equal(preflight.output.targetSchemaVersion, 30);

    // The preflight was read-only, so the database is still behind.
    const still = openDatabase(dbPath, legacy, { mode: 'verify' });
    still.db.close();

    const migrate = runRunner(['migrate', '--db', dbPath, '--migrations', full]);
    assert.equal(migrate.status, 0);
    assert.deepEqual(migrate.output.applied, [24, 25, 26, 27, 28, 29, 30]);
    const verify = runRunner(['verify', '--db', dbPath, '--migrations', full]);
    assert.equal(verify.status, 0);
    assert.equal(verify.output.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the runner refuses a changed migration and reports one JSON failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-runner-bad-'));
  const dbPath = path.join(dir, 'inumio.sqlite');
  const migrations = path.join(dir, 'migrations');
  fs.mkdirSync(migrations);
  for (const file of fs.readdirSync(path.join(repoRoot, 'migrations'))) {
    fs.copyFileSync(path.join(repoRoot, 'migrations', file), path.join(migrations, file));
  }
  try {
    openDatabase(dbPath, migrations).db.close();
    fs.appendFileSync(path.join(migrations, '001_init.sql'), '\n-- changed\n');
    const result = runRunner(['preflight', '--db', dbPath, '--migrations', migrations]);
    assert.notEqual(result.status, 0);
    assert.equal(result.output.ok, false);
    assert.match(String(result.output.error), /does not match the checksum/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
