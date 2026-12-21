import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { UPDATE_FEED_KIND, type UpdateFeed, type UpdateTrustedKey } from '../src/shared/updater.js';
import { parseUpdateFeed } from '../src/updater/feed.js';
import { verifyUpdateEnvelope } from '../src/updater/signing.js';
import { readUpdateTrust } from '../src/updater/trust.js';
import { buildUpdatePackage, buildUpdatePackageChain } from '../tools/lib/update-package.js';

test('the feed builder verifies packages and emits a signed feed and merged trust', (t) => {
  const fixture = buildUpdatePackageChain('0.3.0', ['0.4.0', '0.5.0']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-feed-build-'));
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
  const feedFile = path.join(root, 'feed.json');
  const trustFile = path.join(root, 'trust.json');
  const publishedAt = '2026-12-17T00:00:00.000Z';
  const expiresAt = '2026-12-18T00:00:00.000Z';
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      'tools/build-update-feed.ts',
      '--feed-key',
      feedKeyFile,
      '--release-trust',
      fixture.trustFile,
      '--sequence',
      '17',
      '--channel',
      'stable',
      '--published-at',
      publishedAt,
      '--expires-at',
      expiresAt,
      '--output',
      feedFile,
      '--trust-out',
      trustFile,
      '--release',
      fixture.releases[0]!.archive,
      'https://example.invalid/inumio-0.4.0.tar.gz',
      '--release',
      fixture.releases[1]!.archive,
      'https://example.invalid/inumio-0.5.0.tar.gz',
    ],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /releases:\s+2/);
  const trust = readUpdateTrust(trustFile);
  const feedKey = trust.find((key) => key.role === 'feed');
  assert.ok(feedKey);
  assert.equal(trust.filter((key) => key.role === 'release').length, 1);
  const envelope = JSON.parse(fs.readFileSync(feedFile, 'utf8')) as unknown;
  const payload = verifyUpdateEnvelope<UpdateFeed>(envelope, {
    kind: UPDATE_FEED_KIND,
    role: 'feed',
    trustedKeys: trust,
    now: new Date('2026-12-17T12:00:00.000Z'),
  });
  const feed = parseUpdateFeed(payload, { channel: 'stable', now: new Date('2026-12-17T12:00:00.000Z') });
  assert.equal(feed.sequence, 17);
  assert.equal(feed.publishedAt, publishedAt);
  assert.equal(feed.expiresAt, expiresAt);
  assert.deepEqual(feed.releases.map((release) => release.version), ['0.4.0', '0.5.0']);
  assert.deepEqual(feed.releases[0]?.directFrom, ['0.3.0']);
  assert.deepEqual(feed.releases[1]?.directFrom, ['0.4.0']);
  assert.equal(feed.releases[0]?.package?.url, 'https://example.invalid/inumio-0.4.0.tar.gz');
  assert.equal(feed.releases[0]?.package?.size, fixture.releases[0]!.archiveBytes.length);
  assert.equal(
    feed.releases[0]?.package?.sha256,
    crypto.createHash('sha256').update(fixture.releases[0]!.archiveBytes).digest('hex'),
  );
});

test('the feed builder keeps one CPU architecture per feed and honors --target', (t) => {
  const x64 = buildUpdatePackage('0.3.0', '0.4.0');
  const arm = buildUpdatePackage('0.3.0', '0.5.0', 'linux-arm64');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-feed-target-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(x64.base, { recursive: true, force: true });
    fs.rmSync(arm.base, { recursive: true, force: true });
  });
  const feedKeyFile = path.join(root, 'feed-key.json');
  fs.writeFileSync(
    feedKeyFile,
    `${JSON.stringify({
      formatVersion: 1,
      role: 'feed',
      keyId: x64.feedKey.keyId,
      privateKey: x64.feedKey.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
      publicKey: x64.feedKey.publicKey,
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(feedKeyFile, 0o600);
  const trustFile = path.join(root, 'trust.json');
  const keys = [
    ...readUpdateTrust(x64.trustFile),
    ...readUpdateTrust(arm.trustFile).filter((key) => key.role === 'release'),
  ];
  fs.writeFileSync(trustFile, `${JSON.stringify({ formatVersion: 1, keys }, null, 2)}\n`, { mode: 0o600 });
  const run = (extra: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--import',
        'tsx',
        'tools/build-update-feed.ts',
        '--feed-key',
        feedKeyFile,
        '--release-trust',
        trustFile,
        '--sequence',
        '1',
        '--published-at',
        '2026-12-17T00:00:00.000Z',
        '--expires-at',
        '2026-12-18T00:00:00.000Z',
        '--output',
        path.join(root, `feed-${extra.length}.json`),
        ...extra,
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
  const mixed = run([
    '--release', x64.archive, 'https://example.invalid/inumio-0.4.0-linux-x64.tar.gz',
    '--release', arm.archive, 'https://example.invalid/inumio-0.5.0-linux-arm64.tar.gz',
  ]);
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.stderr, /mixes x64 and arm64 packages/);
  const wrongTarget = run([
    '--target', 'linux-arm64',
    '--release', x64.archive, 'https://example.invalid/inumio-0.4.0-linux-x64.tar.gz',
  ]);
  assert.notEqual(wrongTarget.status, 0);
  assert.match(wrongTarget.stderr, /but this feed targets linux-arm64/);
  const targeted = run([
    '--target', 'linux-arm64',
    '--release', arm.archive, 'https://example.invalid/inumio-0.5.0-linux-arm64.tar.gz',
  ]);
  assert.equal(targeted.status, 0, targeted.stderr);
});
