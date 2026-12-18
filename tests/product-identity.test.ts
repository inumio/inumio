import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadConfig, repoRoot } from '../src/server/config.js';

function savedEnvironment(names: string[]): Map<string, string | undefined> {
  return new Map(names.map((name) => [name, process.env[name]]));
}

function restoreEnvironment(saved: Map<string, string | undefined>): void {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test('Inumio is the active package and runtime identity', () => {
  const names = [
    'INUMIO_RESTART_MODE',
    'INUMIO_COOKIE_SECURE',
    'INUMIO_LOG_REQUESTS',
    'INUMIO_AI_ENV',
    'DB_PATH',
  ];
  const saved = savedEnvironment(names);
  try {
    for (const name of names) delete process.env[name];
    process.env.INUMIO_AI_ENV = path.join('/tmp', 'inumio-no-ai-env');
    const config = loadConfig();
    assert.equal(config.appName, 'inumio');
    assert.equal(config.sessionCookieName, 'inumio_session');
    assert.equal(config.setupCookieName, 'inumio_setup');
    assert.equal(config.dbPath, path.join(repoRoot, 'state', 'inumio.sqlite'));
    assert.equal(config.restartMode, 'spawn');
  } finally {
    restoreEnvironment(saved);
  }
});

test('the project declares Apache-2.0 with LICENSE and NOTICE', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { license?: string };
  assert.equal(packageJson.license, 'Apache-2.0');
  const license = fs.readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8');
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(fs.readFileSync(path.join(repoRoot, 'NOTICE'), 'utf8'), /Copyright 2026 Inumio Digital Industries/);
});
