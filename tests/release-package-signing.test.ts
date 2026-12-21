import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { parsePackageArgs } from '../tools/package-release.js';
import { readReleaseSigningKey } from '../tools/lib/release-key.js';
import { sealBuiltRelease, writePackageChecksums } from '../tools/lib/release-build.js';
import { loadReleaseTree } from '../src/updater/release.js';
import { readUpdateTrust } from '../src/updater/trust.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';

function signingKeyFile(root: string): string {
  const pair = crypto.generateKeyPairSync('ed25519');
  const file = path.join(root, 'release-key.json');
  fs.writeFileSync(
    file,
    `${JSON.stringify({
      formatVersion: 1,
      role: 'release',
      keyId: keyIdForPublicKey(pair.publicKey),
      privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(file, 0o600);
  return file;
}

function stageTree(root: string): string {
  const stage = path.join(root, 'stage');
  fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(stage, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(stage, 'migrations'));
  fs.writeFileSync(path.join(stage, 'package.json'), '{"name":"inumio","version":"0.4.0"}\n');
  fs.writeFileSync(path.join(stage, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(stage, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(stage, 'dist', 'server', 'index.js'), '// server\n');
  fs.writeFileSync(path.join(stage, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(
    path.join(stage, 'BUILD-INFO.json'),
    `${JSON.stringify({ name: 'inumio', version: '0.4.0', commit: 'abcdef1234567', nodeVersion: '22.23.2', target: 'linux-x64' })}\n`,
  );
  return stage;
}

test('a signed package finalizes with checksums, manifest and public trust', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-package-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = stageTree(root);
  writePackageChecksums(stage);
  const signer = readReleaseSigningKey(signingKeyFile(root));
  const trustOut = path.join(root, 'release-trust.json');
  const signed = sealBuiltRelease(stage, {
    signer,
    releaseId: 'release-0.4.0',
    channel: 'stable',
    directFrom: ['0.3.0-rc.2.4'],
    uploadsMayChange: false,
    configurationMayChange: true,
    notes: 'Signed test package.',
    publishedAt: new Date('2026-12-16T12:00:00.000Z'),
    trustOut,
  });
  assert.equal(signed.sealed.manifest.releaseId, 'release-0.4.0');
  assert.deepEqual(signed.sealed.manifest.upgrade.directFrom, ['0.3.0-rc.2.4']);
  assert.equal(signed.sealed.manifest.files.some((file) => file.path === 'SHA256SUMS'), true);
  assert.equal(signed.sealed.manifest.files.some((file) => file.path === 'inumio-release.json'), false);
  assert.equal(signed.sealed.manifest.publishedAt, '2026-12-16T12:00:00.000Z');
  const checksums = fs.readFileSync(path.join(stage, 'SHA256SUMS'), 'utf8');
  assert.equal(checksums.includes('inumio-release.json'), false);
  const check = spawnSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: stage, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const loaded = loadReleaseTree(stage, { trustedKeys: [signed.trust] });
  assert.equal(loaded.manifest.releaseId, 'release-0.4.0');
  assert.equal(loaded.manifest.schemaVersion, 1);
  const trust = readUpdateTrust(trustOut);
  assert.equal(trust.length, 1);
  assert.equal(trust[0]?.role, 'release');
  assert.equal(trust[0]?.keyId, signer.keyId);
});

test('package argument parsing requires signing intent and an immutable release id', () => {
  assert.deepEqual(parsePackageArgs([]), {
    channel: 'stable',
    directFrom: [],
    uploadsMayChange: false,
    configurationMayChange: false,
    skipSmoke: false,
    help: false,
  });
  assert.equal(parsePackageArgs(['--help']).help, true);
  assert.equal(parsePackageArgs(['--skip-smoke']).skipSmoke, true);
  assert.equal(parsePackageArgs(['--target', 'linux-arm64']).target, 'linux-arm64');
  assert.throws(() => parsePackageArgs(['--target', 'linux-armv7l']), /must be linux-x64 or linux-arm64/);
  const signed = parsePackageArgs([
    '--signing-key', '/tmp/release-key.json',
    '--release-id', 'release-1',
    '--channel', 'beta',
    '--from', '0.1.0',
    '--from', '0.2.0',
    '--uploads-may-change',
    '--configuration-may-change',
    '--notes', '/tmp/notes.md',
    '--trust-out', '/tmp/trust.json',
  ]);
  assert.equal(signed.releaseId, 'release-1');
  assert.equal(signed.channel, 'beta');
  assert.deepEqual(signed.directFrom, ['0.1.0', '0.2.0']);
  assert.equal(signed.uploadsMayChange, true);
  assert.equal(signed.configurationMayChange, true);
  assert.throws(() => parsePackageArgs(['--signing-key', '/tmp/key']), /release-id is required/);
  assert.throws(() => parsePackageArgs(['--release-id', 'release-1']), /require --signing-key/);
  assert.throws(() => parsePackageArgs(['--signing-key', '/tmp/key', '--release-id', 'release-1', '--channel', 'Bad Channel']), /not a valid update channel/);
  assert.throws(() => parsePackageArgs(['--from', '0.1.0']), /require --signing-key/);
});
