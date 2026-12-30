import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { loadConfig, repoRoot, type UpdateConfig } from '../src/server/config.js';
import { UpdateController, type RollbackRunner, type UpdateRunner } from '../src/updater/controller.js';
import { keyIdForPublicKey, signUpdateEnvelope } from '../src/updater/signing.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import {
  UPDATE_FEED_FORMAT,
  UPDATE_FEED_KIND,
  UPDATE_PACKAGE_FORMAT,
  type UpdateTrustedKey,
} from '../src/shared/updater.js';
import { writeUpdateState } from '../src/updater/state.js';
import type { ApplyReleaseInput, ApplyReleaseOutcome } from '../src/updater/transaction.js';
import {
  login,
  makeUser,
  openTestApp,
  request,
  TEST_PASSWORD,
  type TestContext,
} from './helpers.js';

interface PackageFixture {
  base: string;
  archive: string;
  archiveBytes: Buffer;
  trusted: UpdateTrustedKey;
}

function buildRelease(currentVersion: string, version = '99.0.0'): PackageFixture {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-upgrade-package-'));
  const treeName = `inumio-${version}-linux-x64`;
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
    `${JSON.stringify({ name: 'inumio', version, nodeVersion: '22.23.2', commit: 'abcdef1234567', target: 'linux-x64' })}\n`,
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
    notes: 'Test release notes.',
    signer: { keyId: trusted.keyId, privateKey: pair.privateKey },
  });
  const archive = path.join(base, 'inumio-update.tar.gz');
  const tar = spawnSync('tar', ['--format=gnu', '--hard-dereference', '-czf', archive, '-C', base, treeName], {
    encoding: 'utf8',
  });
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
  return { base, archive, archiveBytes: fs.readFileSync(archive), trusted };
}

function installConfig(
  dir: string,
  trusted: UpdateTrustedKey,
  controllerSocket: string,
  overrides: Partial<UpdateConfig> = {},
): UpdateConfig {
  const { configError: _error, feedUrl: _feed, ...base } = loadConfig().update;
  return {
    ...base,
    source: 'none',
    trustedKeys: [trusted],
    controlSocket: controllerSocket,
    stagingDir: path.join(dir, 'staging'),
    uploadDir: path.join(dir, 'update-uploads'),
    channel: 'stable',
    ...overrides,
  };
}

async function uploadAndPrepare(
  context: TestContext,
  cookie: string,
  fixture: PackageFixture,
  completeQuery = '',
): Promise<Record<string, unknown>> {
  const created = await request(context, '/api/admin/updates/uploads', {
    method: 'POST',
    cookie,
    body: { name: 'inumio-update.tar.gz', size: fixture.archiveBytes.length },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const upload = created.body as {
    uploadId: string;
    chunkSize: number;
    size: number;
  };
  for (let offset = 0; offset < fixture.archiveBytes.length; offset += upload.chunkSize) {
    const chunk = fixture.archiveBytes.subarray(
      offset,
      Math.min(offset + upload.chunkSize, fixture.archiveBytes.length),
    );
    const response = await fetch(
      `${context.baseUrl}/api/admin/updates/uploads/${upload.uploadId}/chunk?offset=${offset}`,
      {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(chunk),
      },
    );
    assert.equal(response.status, 200, await response.text());
  }
  const completed = await request(
    context,
    `/api/admin/updates/uploads/${upload.uploadId}/complete${completeQuery}`,
    { method: 'POST', cookie },
  );
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  return completed.body as Record<string, unknown>;
}

test('an admin upload is chunked, extracted, verified and planned against the live schema', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-install-api-'));
  const fixture = buildRelease(loadConfig().version);
  fs.mkdirSync(path.join(dir, 'staging'));
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, path.join(dir, 'run', 'control.sock')),
  });
  t.after(async () => {
    await context.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;

  const prepared = await uploadAndPrepare(context, cookie, fixture);
  assert.equal(prepared.version, '99.0.0');
  assert.equal(prepared.channel, 'stable');
  assert.equal(prepared.fromVersion, loadConfig().version);
  assert.deepEqual(prepared.blockers, []);
  assert.deepEqual(prepared.pendingMigrations, []);
  assert.equal(prepared.canStart, true);
  assert.match(String(prepared.preparationId), /^[0-9a-f-]+$/);
  assert.equal(typeof prepared.manifestSha256, 'string');
  assert.equal(fs.existsSync(path.join(dir, 'staging', String(prepared.preparationId))), true);
  assert.equal(fs.readdirSync(path.join(dir, 'staging')).some((name) => name.startsWith('.incoming-')), false);

  const after = await request(context, `/api/admin/updates/uploads/${String(prepared.preparationId)}`, {
    method: 'GET',
    cookie,
  });
  assert.equal(after.status, 404);
});


test('an explicit feed download is verified against the checked release and planned', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-feed-pull-'));
  const fixture = buildRelease(loadConfig().version);
  fs.mkdirSync(path.join(dir, 'staging'));
  let requests = 0;
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/package') {
      requests += 1;
      response.writeHead(200, { 'content-length': fixture.archiveBytes.length });
      response.end(fixture.archiveBytes);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no feed package port');
  const packageUrl = `http://127.0.0.1:${address.port}/package`;
  const statePath = path.join(dir, 'update-state.json');
  writeUpdateState(statePath, {
    formatVersion: 1,
    autoCheck: false,
    lastAttempt: {
      at: new Date().toISOString(),
      currentVersion: loadConfig().version,
      outcome: 'available',
      release: {
        version: '99.0.0',
        channel: 'stable',
        releaseId: 'release-99.0.0',
        publishedAt: new Date().toISOString(),
        package: {
          format: UPDATE_PACKAGE_FORMAT,
          url: packageUrl,
          size: fixture.archiveBytes.length,
          sha256: crypto.createHash('sha256').update(fixture.archiveBytes).digest('hex'),
        },
      },
    },
  });
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, path.join(dir, 'run', 'control.sock'), {
      statePath,
      assetOrigins: [`http://127.0.0.1:${address.port}`],
    }),
  });
  t.after(async () => {
    await context.app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;
  const stale = await request(context, '/api/admin/updates/preparations/feed', {
    method: 'POST',
    cookie,
    body: { version: '98.0.0', releaseId: 'release-99.0.0' },
  });
  assert.equal(stale.status, 409);
  assert.equal((stale.body as { code?: string }).code, 'update_check_stale');
  assert.equal(requests, 0);

  const prepared = await request(context, '/api/admin/updates/preparations/feed', {
    method: 'POST',
    cookie,
    body: { version: '99.0.0', releaseId: 'release-99.0.0' },
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.equal((prepared.body as { version?: string }).version, '99.0.0');
  assert.deepEqual((prepared.body as { blockers?: unknown }).blockers, []);
  assert.equal((prepared.body as { canStart?: boolean }).canStart, true);
  assert.equal(requests, 1);
  assert.equal(
    fs.existsSync(path.join(dir, 'staging', String((prepared.body as { preparationId?: string }).preparationId))),
    true,
  );
  assert.equal(fs.readdirSync(path.join(dir, 'update-uploads')).filter((name) => name.startsWith('.download-')).length, 0);

  // A check recorded before results carried a path, or from a feed without directFrom
  // hints, still offers its single signed target for verification.
  const pathPrepared = await request(context, '/api/admin/updates/preparations/feed-path', {
    method: 'POST',
    cookie,
    body: { version: '99.0.0', releaseId: 'release-99.0.0' },
  });
  assert.equal(pathPrepared.status, 200, JSON.stringify(pathPrepared.body));
  const steps = (pathPrepared.body as { steps?: Array<{ version?: string }> }).steps;
  assert.equal(steps?.length, 1);
  assert.equal(steps?.[0]?.version, '99.0.0');
  assert.equal(requests, 2);
});

test('the feed path explains a checked release with no signed upgrade path', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-feed-path-missing-'));
  const fixture = buildRelease(loadConfig().version);
  fs.mkdirSync(path.join(dir, 'staging'));
  const statePath = path.join(dir, 'update-state.json');
  writeUpdateState(statePath, {
    formatVersion: 1,
    autoCheck: false,
    lastAttempt: {
      at: new Date().toISOString(),
      currentVersion: loadConfig().version,
      outcome: 'available',
      release: {
        version: '99.0.0',
        channel: 'stable',
        releaseId: 'release-99.0.0',
        publishedAt: new Date().toISOString(),
        directFrom: ['0.2.0'],
        package: {
          format: UPDATE_PACKAGE_FORMAT,
          url: 'https://example.com/inumio-99.0.0.tar.gz',
          size: 1,
          sha256: 'a'.repeat(64),
        },
      },
    },
  });
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, path.join(dir, 'run', 'control.sock'), { statePath }),
  });
  t.after(async () => {
    await context.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;
  const missing = await request(context, '/api/admin/updates/preparations/feed-path', {
    method: 'POST',
    cookie,
    body: { version: '99.0.0', releaseId: 'release-99.0.0' },
  });
  assert.equal(missing.status, 409);
  assert.equal((missing.body as { code?: string }).code, 'update_path_unavailable');
  assert.match(String((missing.body as { error?: string }).error), /no signed upgrade path/i);
  assert.match(String((missing.body as { error?: string }).error), /0\.2\.0/);
});

test('starting an update requires the admin password and reaches the root controller', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-install-job-'));
  const fixture = buildRelease(loadConfig().version);
  const staging = path.join(dir, 'staging');
  const socketPath = path.join(dir, 'run', 'control.sock');
  const consumed: ApplyReleaseInput[] = [];
  const runUpdate: UpdateRunner = async (input, onStage): Promise<ApplyReleaseOutcome> => {
    consumed.push(input);
    onStage('validate');
    fs.mkdirSync(path.join(input.snapshotsDir, input.jobId), { recursive: true });
    return {
      ok: true,
      fromVersion: loadConfig().version,
      toVersion: '99.0.0',
      fromReleaseId: 'old-release',
      toReleaseId: 'release-99.0.0',
      snapshot: {
        id: input.jobId,
        directory: path.join(input.snapshotsDir, input.jobId),
        manifestSha256: 'a'.repeat(64),
      },
    };
  };
  const runRollback: RollbackRunner = async (input) => ({
    ok: true,
    fromVersion: '99.0.0',
    fromReleaseId: 'release-99.0.0',
    toVersion: loadConfig().version,
    toReleaseId: 'old-release',
    safetySnapshot: {
      id: input.jobId,
      directory: path.join(input.snapshotsDir, input.jobId),
      manifestSha256: 'b'.repeat(64),
    },
    restoredSnapshot: {
      id: input.snapshotJobId,
      directory: input.snapshotDirectory,
      manifestSha256: input.expectedSnapshotManifestSha256,
    },
  });
  const controller = new UpdateController({
    socketPath,
    stagingDir: staging,
    jobsDir: path.join(dir, 'jobs'),
    snapshotsDir: path.join(dir, 'snapshots'),
    serviceGid: process.getgid?.() || 1000,
    runUpdate,
    runRollback,
  });
  await controller.start();
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, socketPath),
  });
  t.after(async () => {
    await context.app.close();
    await controller.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;
  const before = await request(context, '/api/admin/updates/controller', { cookie });
  assert.equal(before.status, 200);
  const beforeView = before.body as { available?: boolean; canStart?: boolean };
  assert.equal(beforeView.available, true);
  assert.equal(beforeView.canStart, true);
  const checkView = await request(context, '/api/admin/updates', { cookie });
  assert.equal(checkView.status, 200);
  assert.equal((checkView.body as { installAvailable?: boolean }).installAvailable, true);

  const prepared = await uploadAndPrepare(context, cookie, fixture);
  const wrong = await request(context, '/api/admin/updates/jobs', {
    method: 'POST',
    cookie,
    body: {
      preparationId: prepared.preparationId,
      expectedManifestSha256: prepared.manifestSha256,
      currentPassword: 'not-the-password',
    },
  });
  assert.equal(wrong.status, 403);
  const started = await request(context, '/api/admin/updates/jobs', {
    method: 'POST',
    cookie,
    body: {
      preparationId: prepared.preparationId,
      expectedManifestSha256: prepared.manifestSha256,
      currentPassword: TEST_PASSWORD,
    },
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = (started.body as { job: { id: string; state: string } }).job;
  let current: { state?: string } | undefined;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await request(context, `/api/admin/updates/controller/jobs/${job.id}`, { cookie });
    assert.equal(response.status, 200);
    current = (response.body as { job: { state?: string } }).job;
    if (current.state === 'succeeded') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(current?.state, 'succeeded');
  assert.equal(consumed.length, 1);
  assert.equal(consumed[0]?.treeRoot, path.join(staging, String(prepared.preparationId)));
  assert.equal(consumed[0]?.expectedManifestSha256, prepared.manifestSha256);
  const after = await request(context, '/api/admin/updates/controller', { cookie });
  assert.equal(after.status, 200);
  assert.equal((after.body as { canStart?: boolean }).canStart, true);

  const rollback = await request(context, '/api/admin/updates/rollbacks', {
    method: 'POST',
    cookie,
    body: { snapshotJobId: job.id, currentPassword: TEST_PASSWORD },
  });
  assert.equal(rollback.status, 202, JSON.stringify(rollback.body));
  const rollbackJob = (rollback.body as { job: { id: string; kind?: string } }).job;
  assert.equal(rollbackJob.kind, 'rollback');
  let rollbackState: string | undefined;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await request(
      context,
      `/api/admin/updates/controller/jobs/${rollbackJob.id}`,
      { cookie },
    );
    assert.equal(response.status, 200);
    rollbackState = (response.body as { job: { state?: string } }).job.state;
    if (rollbackState === 'succeeded') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(rollbackState, 'succeeded');
});

test('an older release can be uploaded to satisfy a restore point and handed to rollback', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-restore-acquire-'));
  const currentVersion = loadConfig().version;
  const fixture = buildRelease(currentVersion, '0.3.0');
  const staging = path.join(dir, 'staging');
  fs.mkdirSync(staging);
  const jobsDir = path.join(dir, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const snapshotsDir = path.join(dir, 'snapshots');
  const snapshotDirectory = path.join(snapshotsDir, 'restore-job');
  fs.mkdirSync(snapshotDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(jobsDir, 'restore-job.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'restore-job',
      kind: 'update',
      state: 'succeeded',
      stage: 'complete',
      fromVersion: '0.3.0',
      fromReleaseId: 'release-0.3.0',
      toVersion: currentVersion,
      toReleaseId: 'release-current',
      snapshotId: 'restore-job',
      snapshotDirectory,
      snapshotManifestSha256: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })}\n`,
    { mode: 0o600 },
  );
  let capturedRelease: { treeRoot: string; expectedManifestSha256: string } | undefined;
  const runUpdate: UpdateRunner = async () => {
    throw new Error('not called');
  };
  const runRollback: RollbackRunner = async (input) => {
    capturedRelease = input.release;
    return {
      ok: true,
      fromVersion: currentVersion,
      fromReleaseId: 'release-current',
      toVersion: '0.3.0',
      toReleaseId: 'release-0.3.0',
      safetySnapshot: {
        id: input.jobId,
        directory: path.join(input.snapshotsDir, input.jobId),
        manifestSha256: 'b'.repeat(64),
      },
      restoredSnapshot: {
        id: input.snapshotJobId,
        directory: input.snapshotDirectory,
        manifestSha256: input.expectedSnapshotManifestSha256,
      },
    };
  };
  const socketPath = path.join(dir, 'run', 'control.sock');
  const controller = new UpdateController({
    socketPath,
    stagingDir: staging,
    jobsDir,
    snapshotsDir,
    serviceGid: process.getgid?.() || 1000,
    runUpdate,
    runRollback,
  });
  await controller.start();
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, socketPath),
  });
  t.after(async () => {
    await context.app.close();
    await controller.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;

  const prepared = await uploadAndPrepare(
    context,
    cookie,
    fixture,
    '?snapshotJobId=restore-job',
  );
  assert.equal(prepared.restoreOf, 'restore-job');
  assert.equal(prepared.version, '0.3.0');
  assert.equal(prepared.fromVersion, currentVersion);
  assert.deepEqual(prepared.blockers, []);
  assert.equal(prepared.canStart, true);

  const started = await request(context, '/api/admin/updates/rollbacks', {
    method: 'POST',
    cookie,
    body: {
      snapshotJobId: 'restore-job',
      preparationId: prepared.preparationId,
      expectedManifestSha256: prepared.manifestSha256,
      currentPassword: TEST_PASSWORD,
    },
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const rollbackJob = (started.body as { job: { id: string } }).job;
  let state: string | undefined;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await request(
      context,
      `/api/admin/updates/controller/jobs/${rollbackJob.id}`,
      { cookie },
    );
    assert.equal(response.status, 200);
    state = (response.body as { job: { state?: string } }).job.state;
    if (state === 'succeeded') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state, 'succeeded');
  assert.equal(
    capturedRelease?.treeRoot,
    path.join(staging, String(prepared.preparationId)),
  );
  assert.equal(capturedRelease?.expectedManifestSha256, prepared.manifestSha256);
});

test('an older release can be downloaded from the signed feed to satisfy a restore point', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-restore-feed-'));
  const currentVersion = loadConfig().version;
  const fixture = buildRelease(currentVersion, '0.3.0');
  const staging = path.join(dir, 'staging');
  fs.mkdirSync(staging);
  const jobsDir = path.join(dir, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const snapshotsDir = path.join(dir, 'snapshots');
  const snapshotDirectory = path.join(snapshotsDir, 'restore-job');
  fs.mkdirSync(snapshotDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(jobsDir, 'restore-job.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'restore-job',
      kind: 'update',
      state: 'succeeded',
      stage: 'complete',
      fromVersion: '0.3.0',
      fromReleaseId: 'release-0.3.0',
      toVersion: currentVersion,
      toReleaseId: 'release-current',
      snapshotId: 'restore-job',
      snapshotDirectory,
      snapshotManifestSha256: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })}\n`,
    { mode: 0o600 },
  );

  let feedDocument = '';
  let packageRequests = 0;
  const packageServer = http.createServer((req, res) => {
    if (req.url === '/feed.json') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(feedDocument),
      });
      res.end(feedDocument);
      return;
    }
    if (req.url === '/old.tar.gz') {
      packageRequests += 1;
      res.writeHead(200, { 'content-length': fixture.archiveBytes.length });
      res.end(fixture.archiveBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => packageServer.listen(0, '127.0.0.1', resolve));
  const address = packageServer.address();
  if (!address || typeof address === 'string') throw new Error('no package server port');
  const feedKeyPair = crypto.generateKeyPairSync('ed25519');
  const feedTrusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(feedKeyPair.publicKey),
    role: 'feed',
    publicKey: feedKeyPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const publishedAt = new Date();
  feedDocument = JSON.stringify(
    signUpdateEnvelope(
      {
        kind: UPDATE_FEED_KIND,
        formatVersion: UPDATE_FEED_FORMAT,
        channel: 'stable',
        sequence: 1,
        publishedAt: publishedAt.toISOString(),
        expiresAt: new Date(publishedAt.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        releases: [
          {
            version: '0.3.0',
            channel: 'stable',
            releaseId: 'release-0.3.0',
            publishedAt: publishedAt.toISOString(),
            package: {
              format: UPDATE_PACKAGE_FORMAT,
              url: `http://127.0.0.1:${address.port}/old.tar.gz`,
              size: fixture.archiveBytes.length,
              sha256: crypto.createHash('sha256').update(fixture.archiveBytes).digest('hex'),
            },
          },
        ],
      },
      [{ keyId: feedTrusted.keyId, privateKey: feedKeyPair.privateKey }],
    ),
  );

  const socketPath = path.join(dir, 'run', 'control.sock');
  const controller = new UpdateController({
    socketPath,
    stagingDir: staging,
    jobsDir,
    snapshotsDir,
    serviceGid: process.getgid?.() || 1000,
    runUpdate: async () => {
      throw new Error('not called');
    },
  });
  await controller.start();
  const context = await openTestApp(dir, {
    update: installConfig(dir, fixture.trusted, socketPath, {
      feedUrl: `http://127.0.0.1:${address.port}/feed.json`,
      trustedKeys: [fixture.trusted, feedTrusted],
      assetOrigins: [`http://127.0.0.1:${address.port}`],
    }),
  });
  t.after(async () => {
    await context.app.close();
    await controller.close();
    await new Promise<void>((resolve) => packageServer.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });
  await makeUser(context, 'admin', { role: 'admin' });
  const cookie = (await login(context, 'admin')).cookie;

  const prepared = await request(context, '/api/admin/updates/preparations/restore/feed', {
    method: 'POST',
    cookie,
    body: { snapshotJobId: 'restore-job' },
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.equal((prepared.body as { restoreOf?: string }).restoreOf, 'restore-job');
  assert.equal((prepared.body as { version?: string }).version, '0.3.0');
  assert.equal((prepared.body as { fromVersion?: string }).fromVersion, currentVersion);
  assert.deepEqual((prepared.body as { blockers?: unknown }).blockers, []);
  assert.equal((prepared.body as { canStart?: boolean }).canStart, true);
  assert.equal(packageRequests, 1);
});
