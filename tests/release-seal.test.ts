import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectReleaseFiles,
  loadReleaseTree,
  RELEASE_MANIFEST_FILE,
} from '../src/updater/release.js';
import {
  ReleaseSealError,
  sealReleaseTree,
} from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import { readReleaseSigningKey } from '../tools/lib/release-key.js';

function signingKey(): {
  keyId: string;
  privateKey: crypto.KeyObject;
  publicKey: string;
} {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: keyIdForPublicKey(pair.publicKey),
    privateKey: pair.privateKey,
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
}

function tree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-seal-'));
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.mkdirSync(path.join(root, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'migrations'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"inumio","version":"0.4.0"}\n');
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(root, 'dist', 'server', 'index.js'), '// server\n');
  fs.writeFileSync(path.join(root, 'migrations', '001_init.sql'), 'CREATE TABLE one (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(path.join(root, 'migrations', '002_more.sql'), 'CREATE TABLE two (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(
    path.join(root, 'BUILD-INFO.json'),
    JSON.stringify({
      name: 'inumio',
      version: '0.4.0',
      commit: 'abcdef1234567',
      nodeVersion: '22.23.2',
      target: 'linux-x64',
    }),
  );
  return root;
}

test('sealing signs the complete tree, infers build facts and writes no key material', () => {
  const root = tree();
  const key = signingKey();
  try {
    const sealed = sealReleaseTree(root, {
      releaseId: 'release-0.4.0',
      channel: 'stable',
      upgradeDirectFrom: ['0.3.0-rc.2.4'],
      uploadsMayChange: false,
      configurationMayChange: true,
      notes: 'Release notes for the test.',
      signer: { keyId: key.keyId, privateKey: key.privateKey },
    });
    assert.equal(sealed.manifest.version, '0.4.0');
    assert.equal(sealed.manifest.schemaVersion, 2);
    assert.deepEqual(sealed.manifest.platform, { os: 'linux', arch: 'x64' });
    assert.deepEqual(sealed.manifest.migrations.map((item) => item.version), [1, 2]);
    assert.equal(sealed.manifest.runtime.node, '22.23.2');
    assert.equal(sealed.manifest.sourceCommit, 'abcdef1234567');
    assert.equal(sealed.manifest.upgrade.directFrom[0], '0.3.0-rc.2.4');
    assert.equal(sealed.manifest.data.configurationMayChange, true);
    assert.equal(sealed.manifest.files.some((entry) => entry.path === RELEASE_MANIFEST_FILE), false);
    assert.match(sealed.manifestSha256, /^[0-9a-f]{64}$/);
    const manifestFile = path.join(root, RELEASE_MANIFEST_FILE);
    assert.equal(fs.existsSync(manifestFile), true);
    assert.equal(fs.readFileSync(manifestFile, 'utf8').includes('privateKey'), false);
    const loaded = loadReleaseTree(root, {
      trustedKeys: [{ keyId: key.keyId, role: 'release', publicKey: key.publicKey }],
    });
    assert.equal(loaded.manifest.releaseId, 'release-0.4.0');
    assert.equal(loaded.manifestSha256, sealed.manifestSha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sealing refuses an existing manifest, a mismatched key id and missing product inputs', () => {
  const root = tree();
  const key = signingKey();
  try {
    const signer = { keyId: key.keyId, privateKey: key.privateKey };
    sealReleaseTree(root, { releaseId: 'one', channel: 'stable', signer });
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'two', channel: 'stable', signer }),
      /already has a signed manifest/,
    );
    fs.rmSync(path.join(root, RELEASE_MANIFEST_FILE));
    assert.throws(
      () =>
        sealReleaseTree(root, {
          releaseId: 'bad-key',
          channel: 'stable',
          signer: { keyId: 'not-the-fingerprint', privateKey: key.privateKey },
        }),
      /does not match its public key/,
    );
    assert.equal(fs.existsSync(path.join(root, RELEASE_MANIFEST_FILE)), false);
    fs.rmSync(path.join(root, 'runtime', 'node'));
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'no-runtime', channel: 'stable', signer }),
      /no bundled runtime/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sealing refuses contradictory BUILD-INFO facts and an invalid upgrade source', () => {
  const root = tree();
  const key = signingKey();
  const signer = { keyId: key.keyId, privateKey: key.privateKey };
  try {
    fs.writeFileSync(
      path.join(root, 'BUILD-INFO.json'),
      JSON.stringify({ name: 'inumio', version: '9.9.9', commit: 'abcdef1234567', nodeVersion: '22.23.2' }),
    );
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'mismatch', channel: 'stable', signer }),
      /different version/,
    );
    fs.writeFileSync(
      path.join(root, 'BUILD-INFO.json'),
      JSON.stringify({
        name: 'inumio',
        version: '0.4.0',
        commit: 'abcdef1234567',
        nodeVersion: '22.23.2',
        target: 'linux-x64',
      }),
    );
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'self', channel: 'stable', upgradeDirectFrom: ['0.4.0'], signer }),
      /from itself/,
    );
    assert.equal(fs.existsSync(path.join(root, RELEASE_MANIFEST_FILE)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the sealed manifest platform comes from the build target', () => {
  const root = tree();
  const key = signingKey();
  const signer = { keyId: key.keyId, privateKey: key.privateKey };
  try {
    fs.writeFileSync(
      path.join(root, 'BUILD-INFO.json'),
      JSON.stringify({
        name: 'inumio',
        version: '0.4.0',
        commit: 'abcdef1234567',
        nodeVersion: '22.23.2',
        target: 'linux-arm64',
      }),
    );
    const sealed = sealReleaseTree(root, {
      releaseId: 'release-0.4.0-arm64',
      channel: 'stable',
      upgradeDirectFrom: ['0.3.0'],
      signer,
    });
    assert.deepEqual(sealed.manifest.platform, { os: 'linux', arch: 'arm64' });
    fs.rmSync(path.join(root, RELEASE_MANIFEST_FILE));
    fs.writeFileSync(
      path.join(root, 'BUILD-INFO.json'),
      JSON.stringify({
        name: 'inumio',
        version: '0.4.0',
        commit: 'abcdef1234567',
        nodeVersion: '22.23.2',
        target: 'linux-ppc64',
      }),
    );
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'bad-target', channel: 'stable', signer }),
      (error: unknown) => error instanceof ReleaseSealError && /supported target/.test(error.message),
    );
    fs.writeFileSync(
      path.join(root, 'BUILD-INFO.json'),
      JSON.stringify({ name: 'inumio', version: '0.4.0', commit: 'abcdef1234567', nodeVersion: '22.23.2' }),
    );
    assert.throws(
      () => sealReleaseTree(root, { releaseId: 'no-target', channel: 'stable', signer }),
      (error: unknown) => error instanceof ReleaseSealError && /supported target/.test(error.message),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the offline signing key reader requires an owner-only Ed25519 key with a matching id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-release-key-'));
  try {
    const pair = crypto.generateKeyPairSync('ed25519');
    const keyId = keyIdForPublicKey(pair.publicKey);
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
    const file = path.join(dir, 'key.json');
    fs.writeFileSync(file, JSON.stringify({ formatVersion: 1, role: 'release', keyId, privateKey }), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    const loaded = readReleaseSigningKey(file);
    assert.equal(loaded.keyId, keyId);
    assert.throws(() => {
      fs.chmodSync(file, 0o644);
      readReleaseSigningKey(file);
    }, /group or other/);
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(file, JSON.stringify({ formatVersion: 1, role: 'release', keyId: 'wrong', privateKey }), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    assert.throws(() => readReleaseSigningKey(file), /does not match the key/);
    fs.writeFileSync(file, JSON.stringify({ formatVersion: 1, role: 'feed', keyId, privateKey }), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    assert.throws(() => readReleaseSigningKey(file), /unsupported format/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sealing still refuses a tree with no migration and does not leave a temporary manifest', () => {
  const root = tree();
  const key = signingKey();
  try {
    for (const file of fs.readdirSync(path.join(root, 'migrations'))) {
      fs.rmSync(path.join(root, 'migrations', file));
    }
    assert.throws(
      () =>
        sealReleaseTree(root, {
          releaseId: 'no-migrations',
          channel: 'stable',
          signer: { keyId: key.keyId, privateKey: key.privateKey },
        }),
      ReleaseSealError,
    );
    assert.equal(fs.existsSync(path.join(root, RELEASE_MANIFEST_FILE)), false);
    assert.equal(fs.readdirSync(root).some((name) => name.includes('.tmp')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
