import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFeedSigningKey, readReleaseSigningKey } from '../tools/lib/release-key.js';
import { readUpdateTrust } from '../src/updater/trust.js';

function keygen(role: string, root: string): { key: string; trust: string; result: ReturnType<typeof spawnSync> } {
  const key = path.join(root, `${role}-key.json`);
  const trust = path.join(root, `${role}-trust.json`);
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      'tools/create-update-key.ts',
      '--role',
      role,
      '--out',
      key,
      '--trust-out',
      trust,
    ],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  return { key, trust, result };
}

test('keygen creates owner-only release and feed keys with public trust files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-keygen-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const release = keygen('release', root);
  assert.equal(release.result.status, 0, String(release.result.stderr));
  assert.equal(fs.statSync(release.key).mode & 0o777, 0o600);
  assert.equal(readReleaseSigningKey(release.key).keyId.length > 10, true);
  const releaseTrust = readUpdateTrust(release.trust);
  assert.equal(releaseTrust.length, 1);
  assert.equal(releaseTrust[0]?.role, 'release');

  const feed = keygen('feed', root);
  assert.equal(feed.result.status, 0, String(feed.result.stderr));
  assert.equal(fs.statSync(feed.key).mode & 0o777, 0o600);
  assert.equal(readFeedSigningKey(feed.key).keyId.length > 10, true);
  const feedTrust = readUpdateTrust(feed.trust);
  assert.equal(feedTrust.length, 1);
  assert.equal(feedTrust[0]?.role, 'feed');
  assert.notEqual(releaseTrust[0]?.keyId, feedTrust[0]?.keyId);
  assert.equal(release.result.stdout.includes('privateKey'), false);
});
