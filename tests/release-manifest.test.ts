import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { UpdateTrustedKey } from '../src/shared/updater.js';
import {
  collectReleaseFiles,
  loadReleaseTree,
  parseReleaseManifest,
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_FORMAT,
  RELEASE_MANIFEST_KIND,
  ReleaseError,
  verifyReleaseManifestDocument,
  verifyReleaseTree,
  type ReleaseManifest,
} from '../src/updater/release.js';
import { keyIdForPublicKey, signUpdateEnvelope } from '../src/updater/signing.js';

function byPath(left: { path?: unknown }, right: { path?: unknown }): number {
  const a = String(left.path);
  const b = String(right.path);
  return a < b ? -1 : a > b ? 1 : 0;
}

function key(role: 'release' | 'feed' = 'release'): {
  privateKey: crypto.KeyObject;
  trusted: UpdateTrustedKey;
} {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey,
    trusted: {
      keyId: keyIdForPublicKey(pair.publicKey),
      role,
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    },
  };
}

interface TreeFixture {
  root: string;
  payload: Record<string, unknown>;
  releaseKey: ReturnType<typeof key>;
  manifestSha256: string;
}

async function makeTree(): Promise<TreeFixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-release-tree-'));
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.mkdirSync(path.join(root, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'migrations'));
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'));
  fs.mkdirSync(path.join(root, 'empty-directory'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"inumio","version":"0.3.0"}\n');
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(root, 'dist', 'server', 'index.js'), '// compiled server\n');
  fs.writeFileSync(path.join(root, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'bin', 'cli.js'), '#!/usr/bin/env node\n');
  fs.symlinkSync('../pkg/bin/cli.js', path.join(root, 'node_modules', '.bin', 'probe'));
  fs.writeFileSync(path.join(root, 'SHA256SUMS'), 'release checksums\n');
  fs.writeFileSync(path.join(root, 'inumio-notes.md'), 'Notes for this release.\n');

  const files = collectReleaseFiles(root);
  const migration = files.find((entry) => entry.path === 'migrations/001_init.sql');
  if (!migration || migration.type !== 'file') throw new Error('test migration missing');
  const payload: Record<string, unknown> = {
    kind: RELEASE_MANIFEST_KIND,
    formatVersion: RELEASE_MANIFEST_FORMAT,
    product: 'inumio',
    releaseId: 'test-release-0.3.0',
    version: '0.3.0',
    channel: 'stable',
    publishedAt: new Date().toISOString(),
    sourceCommit: 'abcdef1234567',
    platform: { os: 'linux', arch: 'x64' },
    runtime: { node: '22.23.2' },
    schemaVersion: 1,
    migrations: [{ version: 1, file: '001_init.sql', sha256: migration.sha256 }],
    files,
    upgrade: { directFrom: ['0.3.0-rc.2.4'] },
    data: { uploadsMayChange: false, configurationMayChange: true },
  };
  const releaseKey = key('release');
  const envelope = signUpdateEnvelope(payload, [
    { keyId: releaseKey.trusted.keyId, privateKey: releaseKey.privateKey },
  ]);
  const manifestBytes = `${JSON.stringify(envelope, null, 2)}\n`;
  fs.writeFileSync(path.join(root, RELEASE_MANIFEST_FILE), manifestBytes);
  return {
    root,
    payload,
    releaseKey,
    manifestSha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
  };
}

test('a signed release tree verifies every content file and excludes its manifest', async () => {
  const fixture = await makeTree();
  try {
    const loaded = loadReleaseTree(fixture.root, { trustedKeys: [fixture.releaseKey.trusted] });
    assert.equal(loaded.manifest.version, '0.3.0');
    assert.equal(loaded.manifest.schemaVersion, 1);
    assert.equal(loaded.manifest.files.some((entry) => entry.path === RELEASE_MANIFEST_FILE), false);
    assert.equal(loaded.manifest.files.some((entry) => entry.path === 'migrations/001_init.sql'), true);
    assert.equal(loaded.manifest.files.some((entry) => entry.type === 'symlink'), true);
    assert.equal(loaded.manifest.upgrade.directFrom[0], '0.3.0-rc.2.4');
    assert.equal(loaded.tree?.files, 7);
    assert.equal(loaded.tree?.symlinks, 1);
    assert.equal(loaded.manifestSha256, fixture.manifestSha256);
    assert.deepEqual(parseReleaseManifest(fixture.payload), loaded.manifest);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('a file, symlink, missing entry or extra entry fails release tree verification', async () => {
  const fixture = await makeTree();
  try {
    const loaded = loadReleaseTree(fixture.root, { trustedKeys: [fixture.releaseKey.trusted] });
    fs.appendFileSync(path.join(fixture.root, 'dist', 'server', 'index.js'), '// changed\n');
    assert.throws(() => verifyReleaseTree(fixture.root, loaded.manifest), /does not match/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }

  const extra = await makeTree();
  try {
    const loaded = loadReleaseTree(extra.root, { trustedKeys: [extra.releaseKey.trusted] });
    fs.writeFileSync(path.join(extra.root, 'dist', 'server', 'extra.js'), 'unlisted\n');
    assert.throws(() => verifyReleaseTree(extra.root, loaded.manifest), /not in the release manifest/);
  } finally {
    fs.rmSync(extra.root, { recursive: true, force: true });
  }

  const missing = await makeTree();
  try {
    const loaded = loadReleaseTree(missing.root, { trustedKeys: [missing.releaseKey.trusted] });
    fs.rmSync(path.join(missing.root, 'node_modules', '.bin', 'probe'));
    assert.throws(() => verifyReleaseTree(missing.root, loaded.manifest), /missing from the release tree/);
  } finally {
    fs.rmSync(missing.root, { recursive: true, force: true });
  }

  const target = await makeTree();
  try {
    const loaded = loadReleaseTree(target.root, { trustedKeys: [target.releaseKey.trusted] });
    fs.rmSync(path.join(target.root, 'node_modules', '.bin', 'probe'));
    fs.symlinkSync('../pkg/bin/other.js', path.join(target.root, 'node_modules', '.bin', 'probe'));
    assert.throws(() => verifyReleaseTree(target.root, loaded.manifest), /points somewhere other/);
  } finally {
    fs.rmSync(target.root, { recursive: true, force: true });
  }
});

test('the release role, signature and platform are enforced locally', async () => {
  const fixture = await makeTree();
  try {
    assert.throws(
      () => loadReleaseTree(fixture.root, { trustedKeys: [key('feed').trusted] }),
      (error: unknown) => error instanceof ReleaseError && error.code === 'trust_unavailable',
    );
    const wrong = key('release');
    assert.throws(
      () => verifyReleaseManifestDocument(
        JSON.parse(fs.readFileSync(path.join(fixture.root, RELEASE_MANIFEST_FILE), 'utf8')),
        { trustedKeys: [wrong.trusted] },
      ),
      (error: unknown) => error instanceof ReleaseError && error.code === 'manifest_invalid',
    );
    const envelope = JSON.parse(fs.readFileSync(path.join(fixture.root, RELEASE_MANIFEST_FILE), 'utf8')) as {
      payload: string;
    };
    const tampered = {
      ...envelope,
      payload: Buffer.from(
        JSON.stringify({ ...fixture.payload, version: '9.9.9' }),
        'utf8',
      ).toString('base64url'),
    };
    assert.throws(
      () => verifyReleaseManifestDocument(tampered, { trustedKeys: [fixture.releaseKey.trusted] }),
      /no valid signature/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('the manifest platform accepts x64 and arm64 and rejects other platforms', async () => {
  const fixture = await makeTree();
  try {
    const arm = parseReleaseManifest({
      ...fixture.payload,
      platform: { os: 'linux', arch: 'arm64' },
    });
    assert.equal(arm.platform.arch, 'arm64');
    const x64 = parseReleaseManifest({ ...fixture.payload, platform: { os: 'linux', arch: 'x64' } });
    assert.equal(x64.platform.arch, 'x64');
    assert.throws(
      () => parseReleaseManifest({ ...fixture.payload, platform: { os: 'linux', arch: 'armv7l' } }),
      /supported platform/,
    );
    assert.throws(
      () => parseReleaseManifest({ ...fixture.payload, platform: { os: 'darwin', arch: 'x64' } }),
      /supported platform/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('manifest validation rejects mismatched migrations, unsafe links, self-upgrade and unsorted content', async () => {
  const fixture = await makeTree();
  try {
    const valid = fixture.payload;
    assert.throws(() => parseReleaseManifest({ ...valid, schemaVersion: 2 }), /does not match its migrations/);
  assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          upgrade: { directFrom: ['0.3.0'] },
        }),
      /from itself/,
    );
    assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          files: [...(valid.files as Array<Record<string, unknown>>)].reverse(),
        }),
      /not sorted/,
    );
    const symlink = (valid.files as Array<Record<string, unknown>>).find((entry) => entry.type === 'symlink');
    assert.ok(symlink);
    assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          files: (valid.files as Array<Record<string, unknown>>).map((entry) =>
            entry === symlink ? { ...entry, target: '../../../../etc/passwd' } : entry,
          ),
        }),
      /escapes the release root/,
    );
    assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          files: [
            ...(valid.files as Array<Record<string, unknown>>),
            {
              path: RELEASE_MANIFEST_FILE,
              type: 'file',
              mode: 0o644,
              size: 0,
              sha256: '0'.repeat(64),
            },
          ].sort(byPath),
        }),
      /manifest itself/,
    );
    assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          files: [
            ...(valid.files as Array<Record<string, unknown>>),
            {
              path: 'migrations/002_hidden.sql',
              type: 'file',
              mode: 0o644,
              size: 0,
              sha256: '0'.repeat(64),
            },
          ].sort(byPath),
        }),
      /not listed as a migration/,
    );
    assert.throws(
      () =>
        parseReleaseManifest({
          ...valid,
          files: [
            ...(valid.files as Array<Record<string, unknown>>),
            {
              path: 'node_modules/.bin/probe/child',
              type: 'file',
              mode: 0o644,
              size: 0,
              sha256: '0'.repeat(64),
            },
          ].sort(byPath),
        }),
      /underneath a symlink/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('loading a release with an unreadable or missing manifest is refused', async () => {
  const fixture = await makeTree();
  try {
    fs.writeFileSync(path.join(fixture.root, RELEASE_MANIFEST_FILE), '{not-json');
    assert.throws(
      () => loadReleaseTree(fixture.root, { trustedKeys: [fixture.releaseKey.trusted] }),
      /not valid JSON/,
    );
    fs.rmSync(path.join(fixture.root, RELEASE_MANIFEST_FILE));
    assert.throws(
      () => loadReleaseTree(fixture.root, { trustedKeys: [fixture.releaseKey.trusted] }),
      /missing or not a regular file/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
