import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installReleaseTree } from '../src/updater/install-release.js';
import { loadReleaseTree } from '../src/updater/release.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

function signingKey(): {
  keyId: string;
  privateKey: crypto.KeyObject;
  publicKey: string;
  trusted: UpdateTrustedKey;
} {
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const keyId = keyIdForPublicKey(pair.publicKey);
  return {
    keyId,
    privateKey: pair.privateKey,
    publicKey,
    trusted: { keyId, role: 'release', publicKey },
  };
}

function makeTree(change = 'one', existingKey?: ReturnType<typeof signingKey>): { root: string; key: ReturnType<typeof signingKey> } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-install-'));
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.mkdirSync(path.join(root, 'migrations'));
  fs.mkdirSync(path.join(root, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"inumio","version":"0.4.0"}\n');
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(root, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(path.join(root, 'dist', 'server', 'index.js'), `// server ${change}\n`);
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'cli.js'), `#!/usr/bin/env node\n// ${change}\n`);
  fs.chmodSync(path.join(root, 'node_modules', 'pkg', 'cli.js'), 0o755);
  fs.symlinkSync('../pkg/cli.js', path.join(root, 'node_modules', '.bin', 'probe'));
  fs.mkdirSync(path.join(root, 'empty-dir'));
  const key = existingKey ?? signingKey();
  sealReleaseTree(root, {
    releaseId: 'release-one',
    channel: 'stable',
    runtimeNode: '22.23.2',
    signer: { keyId: key.keyId, privateKey: key.privateKey },
  });
  return { root, key };
}

test('installs a verified release with modes, links, manifest and reusable identity', () => {
  const tree = makeTree();
  const releases = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-releases-'));
  try {
    const installed = installReleaseTree(tree.root, {
      releasesDir: releases,
      trustedKeys: [tree.key.trusted],
    });
    assert.equal(installed.reused, false);
    assert.equal(installed.manifest.releaseId, 'release-one');
    assert.equal(path.basename(installed.releaseDir), 'release-one');
    assert.equal(fs.statSync(path.join(installed.releaseDir, 'runtime', 'node')).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(installed.releaseDir, 'dist', 'server', 'index.js')).mode & 0o777, 0o644);
    assert.equal(fs.readlinkSync(path.join(installed.releaseDir, 'node_modules', '.bin', 'probe')), '../pkg/cli.js');
    assert.equal(fs.lstatSync(path.join(installed.releaseDir, 'node_modules', '.bin')).isDirectory(), true);
    const loaded = loadReleaseTree(installed.releaseDir, { trustedKeys: [tree.key.trusted] });
    assert.equal(loaded.manifestSha256, installed.manifestSha256);
    assert.equal(installed.manifest.files.some((entry) => entry.path === 'inumio-release.json'), false);
    assert.equal(fs.readdirSync(releases).some((name) => name.includes('.tmp')), false);

    const again = installReleaseTree(tree.root, {
      releasesDir: releases,
      trustedKeys: [tree.key.trusted],
    });
    assert.equal(again.reused, true);
    assert.equal(again.manifestSha256, installed.manifestSha256);
  } finally {
    fs.rmSync(tree.root, { recursive: true, force: true });
    fs.rmSync(releases, { recursive: true, force: true });
  }
});

test('a release id is reused only for the exact signed release', () => {
  const releases = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-releases-conflict-'));
  const first = makeTree('one');
  const second = makeTree('two', first.key);
  try {
    installReleaseTree(first.root, { releasesDir: releases, trustedKeys: [first.key.trusted] });
    assert.throws(
      () => installReleaseTree(second.root, { releasesDir: releases, trustedKeys: [second.key.trusted] }),
      /different release already uses this release id/,
    );
    const installed = loadReleaseTree(path.join(releases, 'release-one'), { trustedKeys: [first.key.trusted] });
    assert.equal(installed.manifest.releaseId, 'release-one');
    assert.equal(
      fs.readFileSync(path.join(releases, 'release-one', 'dist', 'server', 'index.js'), 'utf8'),
      '// server one\n',
    );
  } finally {
    fs.rmSync(first.root, { recursive: true, force: true });
    fs.rmSync(second.root, { recursive: true, force: true });
    fs.rmSync(releases, { recursive: true, force: true });
  }
});

test('installing a tree whose manifest is not trusted leaves the releases store empty', () => {
  const releases = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-releases-untrusted-'));
  const tree = makeTree();
  try {
    assert.throws(
      () =>
        installReleaseTree(tree.root, {
          releasesDir: releases,
          trustedKeys: [signingKey().trusted],
        }),
      /no valid signature/,
    );
    assert.deepEqual(fs.readdirSync(releases), []);
  } finally {
    fs.rmSync(tree.root, { recursive: true, force: true });
    fs.rmSync(releases, { recursive: true, force: true });
  }
});

test('the manifest digest can pin the planned release', () => {
  const releases = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-releases-pin-'));
  const tree = makeTree();
  try {
    assert.throws(
      () =>
        installReleaseTree(tree.root, {
          releasesDir: releases,
          trustedKeys: [tree.key.trusted],
          expectedManifestSha256: '0'.repeat(64),
        }),
      /does not match the plan/,
    );
    assert.deepEqual(fs.readdirSync(releases), []);
  } finally {
    fs.rmSync(tree.root, { recursive: true, force: true });
    fs.rmSync(releases, { recursive: true, force: true });
  }
});
