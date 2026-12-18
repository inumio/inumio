import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { verifyUpdateEnvelope } from '../src/updater/signing.js';
import { readUpdateTrust } from '../src/updater/trust.js';
import { buildUpdatePackageChain } from '../tools/lib/update-package.js';

interface KitPayload {
  kind: string;
  formatVersion: number;
  channel: string;
  currentVersion: string;
  targetVersion: string;
  steps: Array<{
    version: string;
    releaseId: string;
    directFrom: string[];
    file: string;
    size: number;
    sha256: string;
  }>;
}

test('an offline kit carries the signed chain and verifies package identity', (t) => {
  const fixture = buildUpdatePackageChain('0.3.0', ['0.4.0', '0.5.0']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-offline-kit-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  const feedKeyFile = path.join(root, 'feed-key.json');
  fs.writeFileSync(
    feedKeyFile,
    `${JSON.stringify({
      formatVersion: 1,
      role: 'feed',
      keyId: fixture.feedKey.keyId,
      privateKey: fixture.feedKey.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
      publicKey: fixture.feedKey.publicKey,
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(feedKeyFile, 0o600);
  const kit = path.join(root, 'kit');
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      'tools/build-offline-kit.ts',
      '--feed-key',
      feedKeyFile,
      '--release-trust',
      fixture.trustFile,
      '--current',
      '0.3.0',
      '--target',
      '0.5.0',
      '--output',
      kit,
      '--created-at',
      '2026-12-17T00:00:00.000Z',
      '--release',
      fixture.releases[0]!.archive,
      '--release',
      fixture.releases[1]!.archive,
    ],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /steps:\s+2/);
  assert.equal(fs.readFileSync(path.join(kit, 'README.txt'), 'utf8').includes('v0.5.0'), true);
  const envelope = JSON.parse(
    fs.readFileSync(path.join(kit, 'inumio-offline-kit.json'), 'utf8'),
  ) as unknown;
  const trust = readUpdateTrust(fixture.trustFile);
  const payload = verifyUpdateEnvelope<KitPayload>(envelope, {
    kind: 'inumio.offline-kit',
    role: 'feed',
    trustedKeys: trust,
    now: new Date('2026-12-17T00:00:00.000Z'),
  });
  assert.equal(payload.currentVersion, '0.3.0');
  assert.equal(payload.targetVersion, '0.5.0');
  assert.deepEqual(payload.steps.map((step) => step.version), ['0.4.0', '0.5.0']);
  assert.deepEqual(payload.steps.map((step) => step.directFrom), [['0.3.0'], ['0.4.0']]);
  assert.equal(payload.steps[0]?.file, 'packages/01-0.4.0.tar.gz');
  for (const [index, step] of payload.steps.entries()) {
    const file = path.join(kit, step.file);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, step.size);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), step.sha256);
    assert.equal(bytes.equals(fixture.releases[index]!.archiveBytes), true);
  }
});
