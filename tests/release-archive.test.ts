import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import {
  extractReleasePackage,
  PackageArchiveError,
} from '../src/updater/archive.js';
import {
  collectReleaseFiles,
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_FORMAT,
  RELEASE_MANIFEST_KIND,
  ReleaseError,
} from '../src/updater/release.js';
import { keyIdForPublicKey, signUpdateEnvelope } from '../src/updater/signing.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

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

interface Fixture {
  base: string;
  tree: string;
  archive: string;
  trusted: UpdateTrustedKey;
  releaseKey: ReturnType<typeof key>;
}

async function makePackage(): Promise<Fixture> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-package-'));
  const treeName = 'inumio-0.4.0-linux-x64';
  const tree = path.join(base, treeName);
  fs.mkdirSync(path.join(tree, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'migrations'));
  fs.mkdirSync(path.join(tree, 'node_modules', 'pkg', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'node_modules', '.bin'));
  fs.writeFileSync(path.join(tree, 'package.json'), '{"name":"inumio","version":"0.4.0"}\n');
  fs.writeFileSync(path.join(tree, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(tree, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(tree, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  fs.writeFileSync(path.join(tree, 'node_modules', 'pkg', 'bin', 'cli.js'), '#!/usr/bin/env node\n');
  const longDirectory = path.join(tree, 'dist', 'server', ...Array.from({ length: 8 }, (_, index) => `segment-${index}`));
  fs.mkdirSync(longDirectory, { recursive: true });
  fs.writeFileSync(path.join(longDirectory, 'entry.js'), '// a GNU long-name entry\n');
  const longTargetParts = Array.from({ length: 10 }, (_, index) => `target-${index}`);
  const longTarget = path.join(tree, 'node_modules', 'pkg', ...longTargetParts);
  fs.mkdirSync(longTarget, { recursive: true });
  fs.writeFileSync(path.join(longTarget, 'file.js'), '// long link target\n');
  fs.symlinkSync(path.join('..', 'pkg', ...longTargetParts, 'file.js'), path.join(tree, 'node_modules', '.bin', 'long-tool'));
  fs.writeFileSync(path.join(tree, 'SHA256SUMS'), 'release checksums\n');

  const files = collectReleaseFiles(tree);
  const migration = files.find((entry) => entry.path === 'migrations/001_init.sql');
  if (!migration || migration.type !== 'file') throw new Error('migration missing from fixture');
  const releaseKey = key('release');
  const payload = {
    kind: RELEASE_MANIFEST_KIND,
    formatVersion: RELEASE_MANIFEST_FORMAT,
    product: 'inumio',
    releaseId: 'test-release-0.4.0',
    version: '0.4.0',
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
  fs.writeFileSync(
    path.join(tree, RELEASE_MANIFEST_FILE),
    `${JSON.stringify(signUpdateEnvelope(payload, [{ keyId: releaseKey.trusted.keyId, privateKey: releaseKey.privateKey }]), null, 2)}\n`,
  );
  const archive = path.join(base, 'inumio-0.4.0-linux-x64.tar.gz');
  const result = spawnSync(
    'tar',
    ['--format=gnu', '--hard-dereference', '-czf', archive, '-C', base, treeName],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`fixture tar failed: ${result.stderr}`);
  return { base, tree, archive, trusted: releaseKey.trusted, releaseKey };
}

async function withWorkspace(fn: (workspace: string) => Promise<void>): Promise<void> {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-extract-'));
  try {
    await fn(workspace);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

function header(entry: {
  name: string;
  type?: string;
  data?: Buffer;
  linkname?: string;
  mode?: number;
  corruptChecksum?: boolean;
}): Buffer {
  const block = Buffer.alloc(512);
  block.write(entry.name, 0, 100, 'utf8');
  block.write('0000644\0', 100, 8, 'ascii');
  block.write('0000000\0', 108, 8, 'ascii');
  block.write('0000000\0', 116, 8, 'ascii');
  block.write(`${(entry.data?.length ?? 0).toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  block.write('00000000000\0', 136, 12, 'ascii');
  block.fill(0x20, 148, 156);
  block.write(entry.type ?? '0', 156, 1, 'ascii');
  block.write(entry.linkname ?? '', 157, 100, 'utf8');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of block) checksum += byte;
  if (entry.corruptChecksum) checksum += 1;
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const data = entry.data ?? Buffer.alloc(0);
  const padding = (512 - (data.length % 512)) % 512;
  return Buffer.concat([block, data, Buffer.alloc(padding)]);
}

function customArchive(file: string, entries: Array<Parameters<typeof header>[0]>): void {
  const body = Buffer.concat([...entries.map(header), Buffer.alloc(1024)]);
  fs.writeFileSync(file, gzipSync(body));
}


test('extracts and verifies a real GNU tar package, including long names and symlink targets', async () => {
  const fixture = await makePackage();
  try {
    await withWorkspace(async (workspace) => {
      const extracted = await extractReleasePackage(fixture.archive, workspace, {
        trustedKeys: [fixture.trusted],
      });
      assert.equal(extracted.manifest.version, '0.4.0');
      assert.equal(extracted.topLevelName, 'inumio-0.4.0-linux-x64');
      assert.equal(extracted.tree.files, 7);
      assert.equal(extracted.tree.symlinks, 1);
      assert.equal(extracted.archiveBytes, fs.statSync(fixture.archive).size);
      assert.equal(
        extracted.archiveSha256,
        crypto.createHash('sha256').update(fs.readFileSync(fixture.archive)).digest('hex'),
      );
      assert.equal(
        fs.existsSync(
          path.join(
            extracted.releaseRoot,
            'dist',
            'server',
            ...Array.from({ length: 8 }, (_, index) => `segment-${index}`),
            'entry.js',
          ),
        ),
        true,
      );
      assert.equal(fs.lstatSync(path.join(extracted.releaseRoot, 'runtime', 'node')).mode & 0o777, 0o600);
      fs.rmSync(extracted.workspaceRoot, { recursive: true, force: true });
    });
  } finally {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('an archive with an extra file or altered content is removed after verification fails', async () => {
  const fixture = await makePackage();
  try {
    fs.writeFileSync(path.join(fixture.tree, 'dist', 'server', 'unlisted.js'), 'unlisted\n');
    const archive = path.join(fixture.base, 'with-extra.tar.gz');
    const made = spawnSync('tar', ['--format=gnu', '--hard-dereference', '-czf', archive, '-C', fixture.base, path.basename(fixture.tree)], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    await withWorkspace(async (workspace) => {
      await assert.rejects(
        extractReleasePackage(archive, workspace, { trustedKeys: [fixture.trusted] }),
        /not in the release manifest/,
      );
      assert.deepEqual(fs.readdirSync(workspace), []);
    });
  } finally {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('a release key is required and an untrusted signature removes the extracted workspace', async () => {
  const fixture = await makePackage();
  try {
    await withWorkspace(async (workspace) => {
      await assert.rejects(
        extractReleasePackage(fixture.archive, workspace, { trustedKeys: [key('feed').trusted] }),
        (error: unknown) => error instanceof ReleaseError && error.code === 'trust_unavailable',
      );
      assert.deepEqual(fs.readdirSync(workspace), []);
    });
    await withWorkspace(async (workspace) => {
      await assert.rejects(
        extractReleasePackage(fixture.archive, workspace, { trustedKeys: [key('release').trusted] }),
        /no valid signature/,
      );
      assert.deepEqual(fs.readdirSync(workspace), []);
    });
  } finally {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('path traversal, two roots, links that escape and files under links are refused before writing outside', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-malicious-'));
  try {
    const keyData = key('release');
    const cases: Array<{ name: string; entries: Array<Parameters<typeof header>[0]>; error: RegExp }> = [
      {
        name: 'traversal',
        entries: [{ name: '../escape.txt', data: Buffer.from('no') }],
        error: /unsafe segment|portable relative path/,
      },
      {
        name: 'two-roots',
        entries: [{ name: 'one/', type: '5' }, { name: 'two/', type: '5' }],
        error: /more than one top-level/,
      },
      {
        name: 'symlink-escape',
        entries: [{ name: 'top/', type: '5' }, { name: 'top/tool', type: '2', linkname: '/etc/passwd' }],
        error: /portable relative path/,
      },
      {
        name: 'symlink-parent',
        entries: [
          { name: 'top/', type: '5' },
          { name: 'top/a', type: '2', linkname: 'b' },
          { name: 'top/a/file', data: Buffer.from('no') },
        ],
        error: /non-directory|underneath/,
      },
      {
        name: 'hardlink',
        entries: [{ name: 'top/', type: '5' }, { name: 'top/a', type: '1', linkname: 'top/b' }],
        error: /not accepted/,
      },
      {
        name: 'pax',
        entries: [{ name: 'top/', type: '5' }, { name: 'PaxHeaders/x', type: 'x', data: Buffer.from('1 a=1\n') }],
        error: /PAX/,
      },
      {
        name: 'duplicate',
        entries: [{ name: 'top/', type: '5' }, { name: 'top/a', data: Buffer.from('one') }, { name: 'top/a', data: Buffer.from('two') }],
        error: /repeats or conflicts/,
      },
      {
        name: 'bad-checksum',
        entries: [{ name: 'top/', type: '5' }, { name: 'top/a', data: Buffer.from('one'), corruptChecksum: true }],
        error: /checksum/,
      },
    ];
    for (const item of cases) {
      const archive = path.join(base, `${item.name}.tar.gz`);
      customArchive(archive, item.entries);
      const workspace = fs.mkdtempSync(path.join(base, `${item.name}-workspace-`));
      await assert.rejects(
        extractReleasePackage(archive, workspace, { trustedKeys: [keyData.trusted] }),
        item.error,
        item.name,
      );
      assert.deepEqual(fs.readdirSync(workspace), [], `${item.name} left an extraction directory behind`);
    }
    assert.equal(fs.existsSync(path.join(base, 'escape.txt')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('archive and decompression limits, truncation and multiple top-level files are refused', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-archive-limits-'));
  try {
    const keyData = key('release');
    const big = Buffer.alloc(1024 * 1024);
    for (const [name, options, pattern] of [
      ['entries', { maxEntries: 2 }, /too many entries/],
      ['decompressed', { maxDecompressedBytes: 1024 }, /expands beyond/],
      ['extracted', { maxExtractedBytes: 1024 }, /expands beyond/],
    ] as const) {
      const archive = path.join(base, `${name}.tar.gz`);
      customArchive(archive, [
        { name: 'top/', type: '5' },
        { name: 'top/a', data: Buffer.alloc(2048) },
        { name: 'top/b', data: big },
      ]);
      const workspace = fs.mkdtempSync(path.join(base, `${name}-workspace-`));
      await assert.rejects(
        extractReleasePackage(archive, workspace, { trustedKeys: [keyData.trusted], ...options }),
        pattern,
      );
      assert.deepEqual(fs.readdirSync(workspace), []);
    }

    const topFile = path.join(base, 'root-file.tar.gz');
    customArchive(topFile, [{ name: 'release.txt', data: Buffer.from('no root directory') }]);
    const workspace = fs.mkdtempSync(path.join(base, 'root-file-workspace-'));
    await assert.rejects(
      extractReleasePackage(topFile, workspace, { trustedKeys: [keyData.trusted] }),
      /top-level/,
    );

    const truncated = path.join(base, 'truncated.tar.gz');
    const original = fs.readFileSync(topFile);
    fs.writeFileSync(truncated, original.subarray(0, original.length - 8));
    await assert.rejects(
      extractReleasePackage(truncated, workspace, { trustedKeys: [keyData.trusted] }),
      PackageArchiveError,
    );

    const tooLarge = path.join(base, 'too-large.tar.gz');
    fs.writeFileSync(tooLarge, gzipSync(Buffer.alloc(2048)));
    const tinyWorkspace = fs.mkdtempSync(path.join(base, 'too-large-workspace-'));
    await assert.rejects(
      extractReleasePackage(tooLarge, tinyWorkspace, {
        trustedKeys: [keyData.trusted],
        maxArchiveBytes: 16,
      }),
      /larger than the configured limit/,
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
