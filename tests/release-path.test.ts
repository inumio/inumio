import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

function build(root: string, version: string, directFrom: string[], signer: { keyId: string; privateKey: crypto.KeyObject }): string {
  const tree = path.join(root, `release-${version}`);
  fs.mkdirSync(path.join(tree, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'migrations'));
  fs.mkdirSync(path.join(tree, 'dist', 'server'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'package.json'), `${JSON.stringify({ name: 'inumio', version })}\n`);
  fs.writeFileSync(path.join(tree, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(tree, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(tree, 'dist', 'server', 'index.js'), '// server\n');
  fs.writeFileSync(path.join(tree, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  sealReleaseTree(tree, {
    releaseId: `release-${version}`,
    channel: 'stable',
    runtimeNode: '22.23.2',
    upgradeDirectFrom: directFrom,
    signer,
  });
  return tree;
}

test('the release path command verifies signed trees and prints the direct bridge chain', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pair = crypto.generateKeyPairSync('ed25519');
  const trusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(pair.publicKey),
    role: 'release',
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const signer = { keyId: trusted.keyId, privateKey: pair.privateKey };
  const trees = [build(root, '0.3.0', [], signer), build(root, '0.4.0', ['0.3.0'], signer), build(root, '0.5.0', ['0.4.0'], signer)];
  const trustFile = path.join(root, 'trust.json');
  fs.writeFileSync(trustFile, `${JSON.stringify({ formatVersion: 1, keys: [trusted] }, null, 2)}\n`, { mode: 0o644 });
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      'tools/release-path.ts',
      '--trust',
      trustFile,
      '--current',
      '0.3.0',
      '--target',
      '0.5.0',
      ...trees,
    ],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /steps:\s+2/);
  assert.match(result.stdout, /v0\.3\.0 -> v0\.4\.0 \(release-0\.4\.0\)/);
  assert.match(result.stdout, /v0\.4\.0 -> v0\.5\.0 \(release-0\.5\.0\)/);
});
