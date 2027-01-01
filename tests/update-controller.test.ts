import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UpdateController, type RollbackRunner, type UpdateRunner } from '../src/updater/controller.js';
import type { ApplyReleaseOutcome, ApplyReleaseInput, UpdateStage } from '../src/updater/transaction.js';
import { RELEASE_MANIFEST_FILE, RELEASE_MANIFEST_KIND } from '../src/updater/release.js';

interface Response {
  status: number;
  body: Record<string, unknown>;
}

function request(
  socketPath: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        method,
        path: route,
        headers: {
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
          connection: 'close',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error('condition timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setup(_runUpdate: UpdateRunner): {
  root: string;
  socketPath: string;
  stagingDir: string;
  jobsDir: string;
  snapshotsDir: string;
  releasesDir: string;
  currentLink: string;
  serviceGid: number;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-controller-'));
  const stagingDir = path.join(root, 'staging');
  fs.mkdirSync(stagingDir);
  fs.mkdirSync(path.join(stagingDir, 'prep-one'));
  const releasesDir = path.join(root, 'releases');
  fs.mkdirSync(releasesDir);
  return {
    root,
    socketPath: path.join(root, 'run', 'control.sock'),
    stagingDir,
    jobsDir: path.join(root, 'jobs'),
    snapshotsDir: path.join(root, 'snapshots'),
    releasesDir,
    currentLink: path.join(root, 'current'),
    serviceGid: process.getgid?.() ?? 0,
  };
}

function runSuccess(input: ApplyReleaseInput, onStage: (stage: UpdateStage) => void): Promise<ApplyReleaseOutcome> {
  onStage('validate');
  fs.mkdirSync(path.join(input.snapshotsDir, input.jobId), { recursive: true });
  return Promise.resolve({
    ok: true,
    fromVersion: '0.3.0',
    toVersion: '0.4.0',
    fromReleaseId: 'release-one',
    toReleaseId: 'release-two',
    snapshot: {
      id: input.jobId,
      directory: path.join(input.snapshotsDir, input.jobId),
      manifestSha256: 'a'.repeat(64),
    },
  });
}

function seedRelease(
  options: { releasesDir: string },
  releaseId: string,
  version = '0.1.0',
): string {
  const directory = path.join(options.releasesDir, releaseId);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, RELEASE_MANIFEST_FILE),
    JSON.stringify({ kind: RELEASE_MANIFEST_KIND, releaseId, version }),
    { mode: 0o600 },
  );
  return directory;
}

test('the controller records intermediate bridge preparations and forwards their staged trees', async (t) => {
  let captured: ApplyReleaseInput | undefined;
  const runUpdate: UpdateRunner = async (input) => {
    captured = input;
    return runSuccess(input, () => undefined);
  };
  const options = setup(runUpdate);
  fs.mkdirSync(path.join(options.stagingDir, 'prep-bridge'));
  const controller = new UpdateController({ ...options, runUpdate });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const response = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
    intermediate: [
      {
        preparationId: 'prep-bridge',
        expectedManifestSha256: 'b'.repeat(64),
      },
    ],
  });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  const job = response.body.job as Record<string, unknown>;
  assert.equal('intermediate' in job, false);
  const id = job.id as string;
  await waitFor(async () => {
    const current = await request(options.socketPath, 'GET', `/v1/jobs/${id}`);
    return (current.body.job as { state: string }).state === 'succeeded' ? current : undefined;
  });
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'prep-one')), false);
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'prep-bridge')), false);
  assert.equal(captured?.intermediate?.length, 1);
  assert.equal(captured?.intermediate?.[0]?.treeRoot, path.join(options.stagingDir, 'prep-bridge'));
  assert.equal(captured?.intermediate?.[0]?.expectedManifestSha256, 'b'.repeat(64));
});

test('old prepared trees are removed unless a live or recovery job references them', async (t) => {
  const options = setup(runSuccess);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const name of ['old-unreferenced', 'old-referenced', '.incoming-old']) {
    const directory = path.join(options.stagingDir, name);
    fs.mkdirSync(directory);
    fs.utimesSync(directory, old, old);
  }
  const recentDirectory = path.join(options.stagingDir, 'recent');
  fs.mkdirSync(recentDirectory);
  fs.mkdirSync(options.jobsDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.jobsDir, 'job-holds-tree.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'job-holds-tree',
      kind: 'update',
      state: 'interrupted',
      stage: 'migrate',
      preparationId: 'old-referenced',
      expectedManifestSha256: 'a'.repeat(64),
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z',
      recoveryRequired: true,
    })}\n`,
    { mode: 0o600 },
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, stagingTtlMs: 1_000 });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'old-unreferenced')), false);
  assert.equal(fs.existsSync(path.join(options.stagingDir, '.incoming-old')), false);
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'old-referenced')), true);
  assert.equal(fs.existsSync(recentDirectory), true);
});

test('successful preparations go immediately while failed ones keep the diagnostic window', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const now = Date.now();
  const seed = (
    id: string,
    state: string,
    preparationId: string,
    updatedAt: number,
  ): void => {
    const directory = path.join(options.stagingDir, preparationId);
    fs.mkdirSync(directory, { recursive: true });
    fs.utimesSync(directory, new Date(updatedAt), new Date(updatedAt));
    fs.writeFileSync(
      path.join(options.jobsDir, `${id}.json`),
      `${JSON.stringify({
        formatVersion: 1,
        id,
        kind: 'update',
        state,
        stage: state === 'succeeded' ? 'complete' : 'validate',
        preparationId,
        expectedManifestSha256: 'a'.repeat(64),
        createdAt: new Date(updatedAt).toISOString(),
        updatedAt: new Date(updatedAt).toISOString(),
      })}\n`,
      { mode: 0o600 },
    );
  };
  seed('failed-old', 'failed', 'failed-old-tree', now - 25 * 60 * 60 * 1000);
  seed('failed-recent', 'failed', 'failed-recent-tree', now - 60 * 60 * 1000);
  seed('succeeded-recent', 'succeeded', 'succeeded-tree', now - 60 * 1000);
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'failed-old-tree')), false);
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'failed-recent-tree')), true);
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'succeeded-tree')), false);
});

test('the history endpoint retains more records than the active status list', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const now = Date.now();
  for (let index = 0; index < 25; index += 1) {
    const id = `history-${String(index).padStart(2, '0')}`;
    const createdAt = new Date(now - (25 - index) * 60_000);
    fs.writeFileSync(
      path.join(options.jobsDir, `${id}.json`),
      `${JSON.stringify({
        formatVersion: 1,
        id,
        kind: 'update',
        state: 'succeeded',
        stage: 'complete',
        fromVersion: `0.${index}.0`,
        toVersion: `0.${index + 1}.0`,
        createdAt: createdAt.toISOString(),
        updatedAt: new Date(createdAt.getTime() + 1000).toISOString(),
      })}\n`,
      { mode: 0o600 },
    );
  }
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const history = await request(options.socketPath, 'GET', '/v1/history');
  assert.equal(history.status, 200);
  const historyJobs = history.body.jobs as Array<{ id: string }>;
  assert.equal(historyJobs.length, 25);
  assert.equal(historyJobs[0]?.id, 'history-24');
  assert.equal(historyJobs[24]?.id, 'history-00');
  const status = await request(options.socketPath, 'GET', '/v1/status');
  assert.equal(status.status, 200);
  assert.equal((status.body.jobs as unknown[]).length, 20);
});

test('the controller starts one durable job, reports progress and refuses a second', async (t) => {
  let releaseJob: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    releaseJob = resolve;
  });
  const runUpdate = async (
    input: ApplyReleaseInput,
    onStage: (stage: UpdateStage) => void,
  ): Promise<ApplyReleaseOutcome> => {
    onStage('validate');
    started?.();
    await hold;
    onStage('install');
    return {
      ok: true,
      fromVersion: '0.3.0',
      toVersion: '0.4.0',
      fromReleaseId: 'release-one',
      toReleaseId: 'release-two',
      snapshot: {
        id: input.jobId,
        directory: path.join(input.snapshotsDir, input.jobId),
        manifestSha256: 'a'.repeat(64),
      },
    };
  };
  const options = setup(runUpdate);
  const controller = new UpdateController({ ...options, runUpdate });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const initial = await request(options.socketPath, 'GET', '/v1/status');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body.jobs, []);

  const created = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(created.status, 202);
  const job = created.body.job as { id: string; state: string };
  assert.equal(job.state, 'queued');
  await startedPromise;
  const whileRunning = await request(options.socketPath, 'GET', '/v1/status');
  assert.equal((whileRunning.body.activeJob as { id: string }).id, job.id);
  assert.equal((whileRunning.body.activeJob as { state: string }).state, 'running');
  assert.equal((whileRunning.body.activeJob as { stage?: string }).stage, 'validate');

  const conflict = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'job_active');

  releaseJob?.();
  const finished = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${job.id}`);
    const current = response.body.job as { state: string };
    return current.state === 'succeeded' ? response.body.job as Record<string, unknown> : undefined;
  });
  assert.equal(finished.toVersion, '0.4.0');
  assert.equal(finished.toReleaseId, 'release-two');
  assert.equal(typeof finished.snapshotId, 'string');
  assert.equal('snapshotDirectory' in finished, false);
  assert.equal('preparationId' in finished, false);

  await controller.close();
  const restarted = new UpdateController({ ...options, runUpdate });
  await restarted.start();
  const persisted = await request(options.socketPath, 'GET', `/v1/jobs/${job.id}`);
  assert.equal(persisted.status, 200);
  assert.equal((persisted.body.job as { state: string }).state, 'succeeded');
  await restarted.close();
  for (const name of fs.readdirSync(options.jobsDir)) {
    assert.match(name, /^[0-9a-f-]+\.json$/);
  }
});

test('bad preparation ids, missing prepared trees and malformed digests are refused', async (t) => {
  const options = setup(runSuccess);
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  for (const body of [
    { preparationId: '../escape', expectedManifestSha256: 'a'.repeat(64) },
    { preparationId: 'missing', expectedManifestSha256: 'a'.repeat(64) },
    { preparationId: 'prep-one', expectedManifestSha256: 'bad' },
  ]) {
    const response = await request(options.socketPath, 'POST', '/v1/jobs', body);
    assert.equal(response.status, 400);
  }
  assert.equal((await request(options.socketPath, 'GET', '/v1/jobs/nope')).status, 404);
});

test('a restart interrupts a running job and blocks further updates until recovery', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const id = 'job-recovery';
  fs.writeFileSync(
    path.join(options.jobsDir, `${id}.json`),
    `${JSON.stringify({
      formatVersion: 1,
      id,
      state: 'running',
      stage: 'migrate',
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z',
      preparationId: 'prep-one',
      expectedManifestSha256: 'a'.repeat(64),
    })}\n`,
    { mode: 0o600 },
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const job = await request(options.socketPath, 'GET', `/v1/jobs/${id}`);
  assert.equal(job.status, 200);
  assert.equal((job.body.job as { state: string }).state, 'interrupted');
  assert.equal((job.body.job as { recoveryRequired: boolean }).recoveryRequired, true);
  const blocked = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'recovery_required');
});

test('an operator-recovered interrupted job no longer blocks a new update', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const id = 'job-recovered';
  fs.writeFileSync(
    path.join(options.jobsDir, `${id}.json`),
    `${JSON.stringify({
      formatVersion: 1,
      id,
      kind: 'update',
      state: 'interrupted',
      stage: 'migrate',
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z',
      recoveryRequired: false,
      recoveredAt: '2026-12-16T12:00:00.000Z',
      recoveredBy: 'test-operator',
    })}\n`,
    { mode: 0o600 },
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const response = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(response.status, 202);
  assert.notEqual((response.body.job as { id: string }).id, id);
});

test('a failed rollback or admission is marked for recovery while a clean rollback is not', async (t) => {
  const options = setup(runSuccess);
  let mode: 'rolled_back' | 'failed' = 'rolled_back';
  const runUpdate = async (): Promise<ApplyReleaseOutcome> => ({
    ok: false,
    stage: 'health',
    message: 'did not become healthy',
    rolledBack: mode === 'rolled_back',
    ...(mode === 'failed' ? { rollbackError: 'restore failed' } : {}),
  });
  const controller = new UpdateController({ ...options, runUpdate });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const first = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(first.status, 202);
  const firstId = (first.body.job as { id: string }).id;
  const clean = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${firstId}`);
    return (response.body.job as { state: string }).state === 'rolled_back'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(clean.recoveryRequired, false);

  mode = 'failed';
  const second = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(second.status, 202);
  const secondId = (second.body.job as { id: string }).id;
  const failed = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${secondId}`);
    return (response.body.job as { state: string }).state === 'failed'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(failed.recoveryRequired, true);
  const blocked = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'recovery_required');
});


test('retention keeps the newest update restore points and the newest safety copy', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.snapshotsDir, { recursive: true });
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const base = Date.now();
  const jobs: Array<Record<string, unknown>> = [];
  const seed = (
    id: string,
    kind: 'update' | 'rollback',
    state: string,
    updatedAt: number,
    markers?: { active?: boolean },
  ): void => {
    const directory = path.join(options.snapshotsDir, id);
    fs.mkdirSync(directory, { recursive: true });
    const snapshotId = kind === 'update' ? id : undefined;
    const safetySnapshotId = kind === 'rollback' ? id : undefined;
    jobs.push({
      formatVersion: 1,
      id,
      kind,
      state,
      stage: markers?.active ? 'snapshot' : 'complete',
      ...(snapshotId ? { snapshotId, snapshotDirectory: directory, snapshotManifestSha256: 'a'.repeat(64) } : {}),
      ...(safetySnapshotId
        ? { safetySnapshotId, safetySnapshotDirectory: directory, safetySnapshotManifestSha256: 'b'.repeat(64) }
        : {}),
      fromVersion: '0.3.0',
      fromReleaseId: 'release-one',
      toVersion: '0.4.0',
      toReleaseId: 'release-two',
      createdAt: new Date(updatedAt).toISOString(),
      updatedAt: new Date(updatedAt).toISOString(),
      ...(markers?.active ? { recoveryRequired: true } : {}),
    });
  };
  seed('oldest', 'update', 'succeeded', base - 50_000);
  seed('older', 'update', 'succeeded', base - 40_000);
  seed('middle', 'update', 'succeeded', base - 30_000);
  seed('newer', 'update', 'succeeded', base - 20_000);
  seed('newest', 'update', 'succeeded', base - 10_000);
  seed('rollback-newest', 'rollback', 'succeeded', base - 5_000);
  seed('active', 'update', 'running', base - 60_000, { active: true });
  for (const job of jobs) {
    fs.writeFileSync(path.join(options.jobsDir, `${String(job.id)}.json`), JSON.stringify(job), { mode: 0o600 });
  }
  const controller = new UpdateController({
    ...options,
    runUpdate: runSuccess,
    retention: {
      snapshotKeepLatest: 2,
      jobHistoryMs: 2_000_000_000_000,
    },
  });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  for (const id of ['newest', 'newer', 'rollback-newest', 'active']) {
    assert.equal(fs.existsSync(path.join(options.snapshotsDir, id)), true, `${id} snapshot after start`);
  }
  for (const id of ['oldest', 'older', 'middle']) {
    assert.equal(fs.existsSync(path.join(options.snapshotsDir, id)), false, `${id} snapshot after start`);
  }
  const result = controller.cleanupRetention(base + 3_000_000_000_000);
  assert.deepEqual(result, { snapshotsRemoved: 0, jobsRemoved: 3 });
  for (const id of ['newest', 'newer', 'rollback-newest', 'active']) {
    assert.equal(fs.existsSync(path.join(options.snapshotsDir, id)), true, `${id} snapshot`);
    assert.equal(fs.existsSync(path.join(options.jobsDir, `${id}.json`)), true, `${id} job`);
  }
  for (const id of ['oldest', 'older', 'middle']) {
    assert.equal(fs.existsSync(path.join(options.jobsDir, `${id}.json`)), false, `${id} job`);
  }
  const newest = await request(options.socketPath, 'GET', '/v1/jobs/newest');
  assert.equal((newest.body.job as Record<string, unknown>).restoreAvailable, true);
  const rollback = await request(options.socketPath, 'GET', '/v1/jobs/rollback-newest');
  assert.equal((rollback.body.job as Record<string, unknown>).reinstatementAvailable, true);
  const active = await request(options.socketPath, 'GET', '/v1/jobs/active');
  assert.equal((active.body.job as Record<string, unknown>).recoveryRequired, true);
  assert.equal((active.body.job as Record<string, unknown>).restoreAvailable, true);
});

test('release retention keeps the active and immediately previous release and removes the rest', async (t) => {
  const options = setup(runSuccess);
  const current = seedRelease(options, 'release-three', '0.3.0');
  seedRelease(options, 'release-two', '0.2.0');
  seedRelease(options, 'release-one', '0.1.0');
  seedRelease(options, 'release-orphan', '0.0.9');
  fs.symlinkSync(current, options.currentLink, 'dir');
  fs.mkdirSync(options.jobsDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.jobsDir, 'latest-update.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'latest-update',
      kind: 'update',
      state: 'succeeded',
      stage: 'complete',
      fromVersion: '0.2.0',
      fromReleaseId: 'release-two',
      toVersion: '0.3.0',
      toReleaseId: 'release-three',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })}\n`,
    { mode: 0o600 },
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-three')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-two')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-one')), false);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-orphan')), false);
  const view = await request(options.socketPath, 'GET', '/v1/jobs/latest-update');
  assert.equal((view.body.job as Record<string, unknown>).fromReleaseAvailable, true);
});

test('release retention waits while an operator recovery is open', async (t) => {
  const options = setup(runSuccess);
  const current = seedRelease(options, 'release-current', '0.3.0');
  seedRelease(options, 'release-previous', '0.2.0');
  seedRelease(options, 'release-orphan', '0.1.0');
  fs.symlinkSync(current, options.currentLink, 'dir');
  fs.mkdirSync(options.jobsDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.jobsDir, 'needs-recovery.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'needs-recovery',
      kind: 'update',
      state: 'interrupted',
      stage: 'migrate',
      recoveryRequired: true,
      fromVersion: '0.2.0',
      fromReleaseId: 'release-previous',
      toVersion: '0.3.0',
      toReleaseId: 'release-current',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })}\n`,
    { mode: 0o600 },
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-current')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-previous')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-orphan')), true);
});

test('release retention keeps the release a rollback came from', async (t) => {
  const options = setup(runSuccess);
  const current = seedRelease(options, 'release-old', '0.2.0');
  seedRelease(options, 'release-new', '0.3.0');
  seedRelease(options, 'release-older', '0.1.0');
  fs.symlinkSync(current, options.currentLink, 'dir');
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const now = Date.now();
  const seedJob = (id: string, kind: 'update' | 'rollback', from: string, to: string, updatedAt: number): void => {
    fs.writeFileSync(
      path.join(options.jobsDir, `${id}.json`),
      `${JSON.stringify({
        formatVersion: 1,
        id,
        kind,
        state: 'succeeded',
        stage: 'complete',
        fromReleaseId: from,
        toReleaseId: to,
        createdAt: new Date(updatedAt).toISOString(),
        updatedAt: new Date(updatedAt).toISOString(),
      })}\n`,
      { mode: 0o600 },
    );
  };
  seedJob('update-1', 'update', 'release-older', 'release-new', now - 60_000);
  seedJob('rollback-1', 'rollback', 'release-new', 'release-old', now - 30_000);
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-old')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-new')), true);
  assert.equal(fs.existsSync(path.join(options.releasesDir, 'release-older')), false);
});

test('a retained job record marks a removed restore point unavailable and refuses it', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.snapshotsDir, { recursive: true });
  fs.mkdirSync(options.jobsDir, { recursive: true });
  const directory = path.join(options.snapshotsDir, 'gone');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(options.jobsDir, 'gone.json'),
    `${JSON.stringify({
      formatVersion: 1,
      id: 'gone',
      kind: 'update',
      state: 'succeeded',
      stage: 'complete',
      snapshotId: 'gone',
      snapshotDirectory: directory,
      snapshotManifestSha256: 'a'.repeat(64),
      fromVersion: '0.3.0',
      fromReleaseId: 'release-one',
      toVersion: '0.4.0',
      toReleaseId: 'release-two',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })}\n`,
  );
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, runRollback: async () => { throw new Error('not called'); } });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  fs.rmSync(directory, { recursive: true, force: true });
  const job = await request(options.socketPath, 'GET', '/v1/jobs/gone');
  assert.equal((job.body.job as Record<string, unknown>).restoreAvailable, false);
  const rollback = await request(options.socketPath, 'POST', '/v1/rollbacks', { snapshotJobId: 'gone' });
  assert.equal(rollback.status, 409);
  assert.equal(rollback.body.code, 'restore_point_missing');
});

test('the controller turns a completed update into a rollback job with a safety point', async (t) => {
  const options = setup(runSuccess);
  let rollbackInput: { snapshotJobId: string; snapshotDirectory: string; expectedSnapshotManifestSha256: string } | undefined;
  const runRollback: RollbackRunner = async (input) => {
    rollbackInput = {
      snapshotJobId: input.snapshotJobId,
      snapshotDirectory: input.snapshotDirectory,
      expectedSnapshotManifestSha256: input.expectedSnapshotManifestSha256,
    };
    return {
      ok: true,
      fromVersion: '0.4.0',
      fromReleaseId: 'release-two',
      toVersion: '0.3.0',
      toReleaseId: 'release-one',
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
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, runRollback });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const update = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(update.status, 202);
  const updateId = (update.body.job as { id: string }).id;
  const completed = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${updateId}`);
    return (response.body.job as { state: string }).state === 'succeeded'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(completed.snapshotId, updateId);

  const started = await request(options.socketPath, 'POST', '/v1/rollbacks', {
    snapshotJobId: updateId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const rollbackJob = started.body.job as { id: string; kind: string; restoreOf: string; state: string };
  assert.equal(rollbackJob.kind, 'rollback');
  assert.equal(rollbackJob.restoreOf, updateId);
  const finished = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${rollbackJob.id}`);
    return (response.body.job as { state: string }).state === 'succeeded'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(finished.kind, 'rollback');
  assert.equal(finished.fromVersion, '0.4.0');
  assert.equal(finished.toVersion, '0.3.0');
  assert.equal(finished.safetySnapshotId, rollbackJob.id);
  assert.equal('restoreSnapshotDirectory' in finished, false);
  assert.equal('expectedSnapshotManifestSha256' in finished, false);
  assert.equal(rollbackInput?.snapshotJobId, updateId);
  assert.equal(rollbackInput?.expectedSnapshotManifestSha256, 'a'.repeat(64));
  assert.equal(rollbackInput?.snapshotDirectory, path.join(options.snapshotsDir, updateId));

  const missing = await request(options.socketPath, 'POST', '/v1/rollbacks', {
    snapshotJobId: 'not-a-job',
  });
  assert.equal(missing.status, 409);
  assert.equal(missing.body.code, 'restore_point_missing');
});

test('the controller forwards a prepared restore release to the rollback transaction', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(path.join(options.stagingDir, 'prep-restore'));
  let rollbackInput:
    | {
        release?: { treeRoot: string; expectedManifestSha256: string };
      }
    | undefined;
  const runRollback: RollbackRunner = async (input) => {
    rollbackInput = { ...input };
    return {
      ok: true,
      fromVersion: '0.4.0',
      fromReleaseId: 'release-two',
      toVersion: '0.3.0',
      toReleaseId: 'release-one',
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
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, runRollback });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const update = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(update.status, 202);
  const updateId = (update.body.job as { id: string }).id;
  await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${updateId}`);
    return (response.body.job as { state: string }).state === 'succeeded' ? true : undefined;
  });
  const started = await request(options.socketPath, 'POST', '/v1/rollbacks', {
    snapshotJobId: updateId,
    preparationId: 'prep-restore',
    expectedManifestSha256: 'c'.repeat(64),
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const rollbackJob = started.body.job as { id: string };
  await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${rollbackJob.id}`);
    return (response.body.job as { state: string }).state === 'succeeded' ? true : undefined;
  });
  assert.equal(rollbackInput?.release?.treeRoot, path.join(options.stagingDir, 'prep-restore'));
  assert.equal(rollbackInput?.release?.expectedManifestSha256, 'c'.repeat(64));
  assert.equal(fs.existsSync(path.join(options.stagingDir, 'prep-restore')), false);
});

test('the controller accepts a retained rollback safety copy as a reinstatement source', async (t) => {
  const options = setup(runSuccess);
  fs.mkdirSync(options.snapshotsDir, { recursive: true });
  const sourceId = 'rollback-seed';
  const safetyDirectory = path.join(options.snapshotsDir, sourceId);
  fs.mkdirSync(safetyDirectory, { recursive: true });
  fs.mkdirSync(options.jobsDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.jobsDir, `${sourceId}.json`),
    `${JSON.stringify({
      formatVersion: 1,
      id: sourceId,
      kind: 'rollback',
      state: 'succeeded',
      stage: 'complete',
      fromVersion: '0.4.0',
      fromReleaseId: 'release-two',
      toVersion: '0.3.0',
      toReleaseId: 'release-one',
      safetySnapshotId: sourceId,
      safetySnapshotDirectory: safetyDirectory,
      safetySnapshotManifestSha256: 'c'.repeat(64),
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:01:00.000Z',
    })}\n`,
    { mode: 0o600 },
  );
  let rollbackInput: { snapshotJobId: string; snapshotDirectory: string; expectedSnapshotManifestSha256: string } | undefined;
  const runRollback: RollbackRunner = async (input) => {
    rollbackInput = { ...input };
    return {
      ok: true,
      fromVersion: '0.3.0',
      fromReleaseId: 'release-one',
      toVersion: '0.4.0',
      toReleaseId: 'release-two',
      safetySnapshot: {
        id: input.jobId,
        directory: path.join(input.snapshotsDir, input.jobId),
        manifestSha256: 'd'.repeat(64),
      },
      restoredSnapshot: {
        id: input.snapshotJobId,
        directory: input.snapshotDirectory,
        manifestSha256: input.expectedSnapshotManifestSha256,
      },
    };
  };
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, runRollback });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const started = await request(options.socketPath, 'POST', '/v1/rollbacks', {
    snapshotJobId: sourceId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = started.body.job as { id: string; restoreOf: string; fromVersion: string; toVersion: string };
  assert.equal(job.restoreOf, sourceId);
  assert.equal(job.fromVersion, '0.3.0');
  assert.equal(job.toVersion, '0.4.0');
  const finished = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${job.id}`);
    return (response.body.job as { state: string }).state === 'succeeded'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(finished.safetySnapshotId, job.id);
  assert.equal(rollbackInput?.snapshotJobId, sourceId);
  assert.equal(rollbackInput?.snapshotDirectory, safetyDirectory);
  assert.equal(rollbackInput?.expectedSnapshotManifestSha256, 'c'.repeat(64));
});

test('a rollback that fails without recovering current blocks the next job', async (t) => {
  const options = setup(runSuccess);
  const runRollback: RollbackRunner = async (input) => ({
    ok: false,
    stage: 'admit',
    message: 'traffic could not be released',
    restoredCurrent: false,
    recoveryRequired: true,
    safetySnapshot: {
      id: input.jobId,
      directory: path.join(input.snapshotsDir, input.jobId),
      manifestSha256: 'c'.repeat(64),
    },
  });
  const controller = new UpdateController({ ...options, runUpdate: runSuccess, runRollback });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const update = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  const updateId = (update.body.job as { id: string }).id;
  await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${updateId}`);
    return (response.body.job as { state: string }).state === 'succeeded' ? true : undefined;
  });
  const started = await request(options.socketPath, 'POST', '/v1/rollbacks', { snapshotJobId: updateId });
  assert.equal(started.status, 202);
  const rollbackId = (started.body.job as { id: string }).id;
  const failed = await waitFor(async () => {
    const response = await request(options.socketPath, 'GET', `/v1/jobs/${rollbackId}`);
    return (response.body.job as { state: string }).state === 'failed'
      ? response.body.job as Record<string, unknown>
      : undefined;
  });
  assert.equal(failed.recoveryRequired, true);
  const next = await request(options.socketPath, 'POST', '/v1/jobs', {
    preparationId: 'prep-one',
    expectedManifestSha256: 'a'.repeat(64),
  });
  assert.equal(next.status, 409);
  assert.equal(next.body.code, 'recovery_required');
});

test('a controller without rollback wiring refuses rollback requests', async (t) => {
  const options = setup(runSuccess);
  const controller = new UpdateController({ ...options, runUpdate: runSuccess });
  t.after(async () => {
    await controller.close();
    fs.rmSync(options.root, { recursive: true, force: true });
  });
  await controller.start();
  const response = await request(options.socketPath, 'POST', '/v1/rollbacks', {
    snapshotJobId: 'job-1',
  });
  assert.equal(response.status, 501);
  assert.equal(response.body.code, 'rollback_unavailable');
});
