import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../../src/server/config.js';
import { sealReleaseTree } from '../../src/updater/seal.js';
import { keyIdForPublicKey } from '../../src/updater/signing.js';
import {
  UPDATE_FEED_FORMAT,
  UPDATE_FEED_KIND,
  UPDATE_PACKAGE_FORMAT,
  type UpdateTrustedKey,
} from '../../src/shared/updater.js';
import { signUpdateEnvelope } from '../../src/updater/signing.js';

export interface UpdatePackageFixture {
  base: string;
  archive: string;
  archiveBytes: Buffer;
  trusted: UpdateTrustedKey;
  trustFile: string;
  version: string;
  releaseId: string;
  directFrom: string[];
  feedKey: {
    keyId: string;
    publicKey: string;
    privateKey: crypto.KeyObject;
  };
}

/** Build a signed Linux update package for browser-walk evidence. */
export function buildUpdatePackage(
  currentVersion: string,
  version = '99.0.0',
  target: 'linux-x64' | 'linux-arm64' = 'linux-x64',
): UpdatePackageFixture {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-browser-update-'));
  const treeName = `inumio-${version}-${target}`;
  const tree = path.join(base, treeName);
  fs.mkdirSync(path.join(tree, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'dist', 'updater'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'migrations'));
  fs.cpSync(path.join(repoRoot, 'migrations'), path.join(tree, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'package.json'), `${JSON.stringify({ name: 'inumio', version })}\n`);
  fs.writeFileSync(path.join(tree, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(tree, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(tree, 'dist', 'updater', 'runner.js'), '// runner\n');
  fs.writeFileSync(
    path.join(tree, 'BUILD-INFO.json'),
    `${JSON.stringify({ name: 'inumio', version, nodeVersion: '22.23.2', commit: 'abcdef1234567', target })}\n`,
  );
  const pair = crypto.generateKeyPairSync('ed25519');
  const trusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(pair.publicKey),
    role: 'release',
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  sealReleaseTree(tree, {
    releaseId: `release-${version}`,
    channel: 'stable',
    upgradeDirectFrom: [currentVersion],
    uploadsMayChange: false,
    configurationMayChange: false,
    notes: 'A signed update package built for the Inumio update wizard walk.',
    signer: { keyId: trusted.keyId, privateKey: pair.privateKey },
  });
  const archive = path.join(base, 'inumio-update.tar.gz');
  const tar = spawnSync('tar', ['--format=gnu', '--hard-dereference', '-czf', archive, '-C', base, treeName], {
    encoding: 'utf8',
  });
  if (tar.status !== 0) throw new Error(`package tar failed: ${tar.stderr}`);
  const feedPair = crypto.generateKeyPairSync('ed25519');
  const feedKey = {
    keyId: keyIdForPublicKey(feedPair.publicKey),
    publicKey: feedPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: feedPair.privateKey,
  };
  const trustFile = path.join(base, 'update-trust.json');
  fs.writeFileSync(
    trustFile,
    `${JSON.stringify({ formatVersion: 1, keys: [trusted, { keyId: feedKey.keyId, role: 'feed', publicKey: feedKey.publicKey }] }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(trustFile, 0o600);
  return {
    base,
    archive,
    archiveBytes: fs.readFileSync(archive),
    trusted,
    trustFile,
    version,
    releaseId: `release-${version}`,
    directFrom: [currentVersion],
    feedKey,
  };
}

export interface UpdateFeedServer {
  url: string;
  origin: string;
  feedRequests: () => number;
  packageRequests: () => number;
  close: () => Promise<void>;
}

/** A loopback feed that signs the fixture release and serves its signed package. */
export async function startUpdateFeed(
  fixture: UpdatePackageFixture,
  options: { port?: number } = {},
): Promise<UpdateFeedServer> {
  let feedRequests = 0;
  let packageRequests = 0;
  let sequence = 0;
  let origin = '';
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.method === 'GET' && pathname === '/feed.json') {
      feedRequests += 1;
      sequence += 1;
      const now = new Date();
      const payload = {
        kind: UPDATE_FEED_KIND,
        formatVersion: UPDATE_FEED_FORMAT,
        channel: 'stable',
        sequence,
        publishedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        releases: [
          {
            version: fixture.version,
            channel: 'stable',
            releaseId: fixture.releaseId,
            publishedAt: now.toISOString(),
            notes: 'A signed package served by the Inumio browser-walk feed.',
            directFrom: fixture.directFrom,
            package: {
              format: UPDATE_PACKAGE_FORMAT,
              url: `${origin}/package.tar.gz`,
              size: fixture.archiveBytes.length,
              sha256: crypto.createHash('sha256').update(fixture.archiveBytes).digest('hex'),
            },
          },
        ],
      };
      const body = JSON.stringify(
        signUpdateEnvelope(payload, [{ keyId: fixture.feedKey.keyId, privateKey: fixture.feedKey.privateKey }]),
      );
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      response.end(body);
      return;
    }
    if (request.method === 'GET' && pathname === '/package.tar.gz') {
      packageRequests += 1;
      response.writeHead(200, {
        'content-type': 'application/gzip',
        'content-length': fixture.archiveBytes.length,
      });
      response.end(fixture.archiveBytes);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('update feed has no port');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: `${origin}/feed.json`,
    origin,
    feedRequests: () => feedRequests,
    packageRequests: () => packageRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface UpdatePackageReleaseFixture {
  version: string;
  releaseId: string;
  directFrom: string[];
  archive: string;
  archiveBytes: Buffer;
}

export interface UpdatePackageChainFixture {
  base: string;
  releases: UpdatePackageReleaseFixture[];
  trusted: UpdateTrustedKey;
  trustFile: string;
  feedKey: {
    keyId: string;
    publicKey: string;
    privateKey: crypto.KeyObject;
  };
}

/** Build a signed chain of releases, each declaring the previous version directly. */
export function buildUpdatePackageChain(
  currentVersion: string,
  versions: string[],
  target: 'linux-x64' | 'linux-arm64' = 'linux-x64',
): UpdatePackageChainFixture {
  if (versions.length === 0) throw new Error('a release chain needs at least one version');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-browser-chain-'));
  const pair = crypto.generateKeyPairSync('ed25519');
  const trusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(pair.publicKey),
    role: 'release',
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const releases: UpdatePackageReleaseFixture[] = [];
  let previous = currentVersion;
  for (const version of versions) {
    const treeName = `inumio-${version}-${target}`;
    const tree = path.join(base, treeName);
    fs.mkdirSync(path.join(tree, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(tree, 'dist', 'updater'), { recursive: true });
    fs.mkdirSync(path.join(tree, 'migrations'));
    fs.cpSync(path.join(repoRoot, 'migrations'), path.join(tree, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'package.json'), `${JSON.stringify({ name: 'inumio', version })}\n`);
    fs.writeFileSync(path.join(tree, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
    fs.chmodSync(path.join(tree, 'runtime', 'node'), 0o755);
    fs.writeFileSync(path.join(tree, 'dist', 'updater', 'runner.js'), '// runner\n');
    fs.writeFileSync(
      path.join(tree, 'BUILD-INFO.json'),
      `${JSON.stringify({ name: 'inumio', version, nodeVersion: '22.23.2', commit: 'abcdef1234567', target })}\n`,
    );
    sealReleaseTree(tree, {
      releaseId: `release-${version}`,
      channel: 'stable',
      upgradeDirectFrom: [previous],
      uploadsMayChange: false,
      configurationMayChange: false,
      notes: 'A signed bridge package built for the Inumio browser-walk evidence.',
      signer: { keyId: trusted.keyId, privateKey: pair.privateKey },
    });
    const archive = path.join(base, `inumio-${version}.tar.gz`);
    const tar = spawnSync('tar', ['--format=gnu', '--hard-dereference', '-czf', archive, '-C', base, treeName], {
      encoding: 'utf8',
    });
    if (tar.status !== 0) throw new Error(`bridge package tar failed: ${tar.stderr}`);
    releases.push({
      version,
      releaseId: `release-${version}`,
      directFrom: [previous],
      archive,
      archiveBytes: fs.readFileSync(archive),
    });
    previous = version;
  }
  const feedPair = crypto.generateKeyPairSync('ed25519');
  const feedKey = {
    keyId: keyIdForPublicKey(feedPair.publicKey),
    publicKey: feedPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: feedPair.privateKey,
  };
  const trustFile = path.join(base, 'update-trust.json');
  fs.writeFileSync(
    trustFile,
    `${JSON.stringify({ formatVersion: 1, keys: [trusted, { keyId: feedKey.keyId, role: 'feed', publicKey: feedKey.publicKey }] }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(trustFile, 0o600);
  return { base, releases, trusted, trustFile, feedKey };
}

/** A loopback feed that serves every signed release in a bridge chain. */
export async function startUpdateChainFeed(
  fixture: UpdatePackageChainFixture,
  options: { port?: number } = {},
): Promise<UpdateFeedServer> {
  let feedRequests = 0;
  let packageRequests = 0;
  let sequence = 0;
  let origin = '';
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.method === 'GET' && pathname === '/feed.json') {
      feedRequests += 1;
      sequence += 1;
      const now = new Date();
      const payload = {
        kind: UPDATE_FEED_KIND,
        formatVersion: UPDATE_FEED_FORMAT,
        channel: 'stable',
        sequence,
        publishedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        releases: fixture.releases.map((release) => ({
          version: release.version,
          channel: 'stable',
          releaseId: release.releaseId,
          publishedAt: now.toISOString(),
          notes: 'A signed bridge package served by the Inumio browser-walk feed.',
          directFrom: release.directFrom,
          package: {
            format: UPDATE_PACKAGE_FORMAT,
            url: `${origin}/package/${release.version}.tar.gz`,
            size: release.archiveBytes.length,
            sha256: crypto.createHash('sha256').update(release.archiveBytes).digest('hex'),
          },
        })),
      };
      const body = JSON.stringify(
        signUpdateEnvelope(payload, [{ keyId: fixture.feedKey.keyId, privateKey: fixture.feedKey.privateKey }]),
      );
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      response.end(body);
      return;
    }
    const packageMatch = /^\/package\/(.+?)\.tar\.gz$/.exec(pathname);
    if (request.method === 'GET' && packageMatch) {
      const release = fixture.releases.find((candidate) => candidate.version === packageMatch[1]);
      if (!release) {
        response.writeHead(404);
        response.end();
        return;
      }
      packageRequests += 1;
      response.writeHead(200, {
        'content-type': 'application/gzip',
        'content-length': release.archiveBytes.length,
      });
      response.end(release.archiveBytes);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('update chain feed has no port');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: `${origin}/feed.json`,
    origin,
    feedRequests: () => feedRequests,
    packageRequests: () => packageRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
