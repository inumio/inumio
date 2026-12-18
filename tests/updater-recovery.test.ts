import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installReleaseTree } from '../src/updater/install-release.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import { inspectUpdater, resolveUpdaterRecovery } from '../src/updater/recovery.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

interface Fixture {
  root: string;
  configFile: string;
  gatePath: string;
  currentLink: string;
  jobsDir: string;
  jobId: string;
  version: { value: string };
  calls: string[][];
  close: () => Promise<void>;
}

async function setup(t: test.TestContext, version = '0.3.0'): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-recovery-'));
  const pair = crypto.generateKeyPairSync('ed25519');
  const trusted: UpdateTrustedKey = {
    keyId: keyIdForPublicKey(pair.publicKey),
    role: 'release',
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const source = path.join(root, 'build', 'current');
  fs.mkdirSync(path.join(source, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(source, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(source, 'migrations'));
  fs.writeFileSync(path.join(source, 'package.json'), `${JSON.stringify({ name: 'inumio', version, type: 'module' })}\n`);
  fs.writeFileSync(path.join(source, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(source, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(source, 'dist', 'server', 'index.js'), '// server\n');
  fs.writeFileSync(path.join(source, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  sealReleaseTree(source, {
    releaseId: 'release-current',
    channel: 'stable',
    runtimeNode: '22.23.2',
    signer: { keyId: trusted.keyId, privateKey: pair.privateKey },
  });
  const releasesDir = path.join(root, 'releases');
  const currentLink = path.join(root, 'current');
  fs.mkdirSync(releasesDir, { recursive: true });
  const installed = installReleaseTree(source, { releasesDir, trustedKeys: [trusted] });
  fs.symlinkSync(installed.releaseDir, currentLink);
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'ai.env'), 'AI_Enabled=false\n');
  fs.writeFileSync(path.join(root, 'etc', 'env'), 'PORT=1\n');
  fs.writeFileSync(path.join(root, 'etc', 'unit'), '[Service]\n');
  const gatePath = path.join(root, 'run', 'gate');
  fs.mkdirSync(path.dirname(gatePath), { recursive: true });
  fs.writeFileSync(gatePath, 'updating\n');
  const versionRef = { value: version };
  const server = http.createServer((request, response) => {
    if (request.url === '/api/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, version: versionRef.value }));
      return;
    }
    if (request.url === '/api/rooms') {
      const updating = fs.existsSync(gatePath);
      response.writeHead(updating ? 503 : 401, { 'content-type': 'application/json' });
      response.end(JSON.stringify(updating ? { code: 'updating' } : { error: 'authentication required' }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const trustFile = path.join(root, 'etc', 'update-trust.json');
  fs.writeFileSync(trustFile, `${JSON.stringify({ formatVersion: 1, keys: [trusted] }, null, 2)}\n`, { mode: 0o640 });
  fs.chmodSync(trustFile, 0o640);
  const jobsDir = path.join(root, 'jobs');
  fs.mkdirSync(jobsDir);
  const jobId = 'job-interrupted';
  fs.writeFileSync(
    path.join(jobsDir, `${jobId}.json`),
    `${JSON.stringify({
      formatVersion: 1,
      id: jobId,
      kind: 'update',
      state: 'interrupted',
      stage: 'migrate',
      fromVersion: '0.2.0',
      toVersion: version,
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z',
      recoveryRequired: true,
    })}\n`,
    { mode: 0o600 },
  );
  const configFile = path.join(root, 'etc', 'inumio-updater.json');
  fs.writeFileSync(
    configFile,
    `${JSON.stringify({
      formatVersion: 1,
      socketPath: path.join(root, 'run', 'control.sock'),
      stagingDir: path.join(root, 'staging'),
      jobsDir,
      snapshotsDir: path.join(root, 'snapshots'),
      trustFile,
      layout: {
        instance: 'inumio',
        currentLink,
        releasesDir,
        databasePath: path.join(dataDir, 'inumio.sqlite'),
        uploadsDir: path.join(dataDir, 'uploads'),
        environmentFile: path.join(root, 'etc', 'env'),
        serviceUnitFile: path.join(root, 'etc', 'unit'),
        aiEnvironmentFile: path.join(dataDir, 'ai.env'),
      },
      service: {
        unit: 'inumio.service',
        gatePath,
        healthBaseUrl: `http://127.0.0.1:${address.port}`,
        serviceUid: 1000,
        serviceGid: 1000,
      },
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  const calls: string[][] = [];
  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  };
  t.after(close);
  return { root, configFile, gatePath, currentLink, jobsDir, jobId, version: versionRef, calls, close };
}

function runSystemctl(calls: string[][]) {
  return async (args: string[]) => {
    calls.push(args);
    if (args[0] === 'is-active') return { status: 0, stdout: 'active\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('host inspection reports the signed current release, gate and interrupted job without changing it', async (t) => {
  const fixture = await setup(t);
  const report = await inspectUpdater({
    configFile: fixture.configFile,
    runSystemctl: runSystemctl(fixture.calls),
    controllerStatus: async () => undefined,
  });
  assert.equal(report.current?.release.manifest.version, '0.3.0');
  assert.equal(report.current?.release.manifest.releaseId, 'release-current');
  assert.equal(report.service, 'active');
  assert.equal(report.gate, true);
  assert.equal(report.health.ok, true);
  assert.equal(report.jobs.length, 1);
  assert.equal(report.recoveryJob?.id, fixture.jobId);
  assert.equal(fs.existsSync(fixture.gatePath), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.jobsDir, `${fixture.jobId}.json`), 'utf8')).recoveryRequired, true);
});

test('host recovery requires confirmation, verifies health, releases the gate and restarts the controller', async (t) => {
  const fixture = await setup(t);
  await assert.rejects(
    resolveUpdaterRecovery({
      configFile: fixture.configFile,
      jobId: fixture.jobId,
      confirm: false,
      runSystemctl: runSystemctl(fixture.calls),
    }),
    /without --confirm/,
  );
  const result = await resolveUpdaterRecovery({
    configFile: fixture.configFile,
    jobId: fixture.jobId,
    confirm: true,
    operator: 'test-operator',
    now: new Date('2026-12-16T12:00:00.000Z'),
    runSystemctl: runSystemctl(fixture.calls),
    fetchImpl: fetch,
    controllerStatus: async () => undefined,
  });
  assert.equal(result.job.recoveryRequired, false);
  assert.equal(result.gateWasPresent, true);
  assert.equal(fs.existsSync(fixture.gatePath), false);
  assert.equal(result.actions.some((action) => action.startsWith('verified /api/health version 0.3.0')), true);
  assert.equal(fixture.calls.some((args) => args[0] === 'start' && args[1] === 'inumio.service'), true);
  assert.equal(fixture.calls.some((args) => args[0] === 'restart' && args[1] === 'inumio-updater.service'), true);
  const job = JSON.parse(fs.readFileSync(path.join(fixture.jobsDir, `${fixture.jobId}.json`), 'utf8')) as Record<string, unknown>;
  assert.equal(job.recoveryRequired, false);
  assert.equal(job.recoveredBy, 'test-operator');
  assert.equal(job.recoveredAt, '2026-12-16T12:00:00.000Z');
  const after = await inspectUpdater({
    configFile: fixture.configFile,
    runSystemctl: runSystemctl(fixture.calls),
    controllerStatus: async () => undefined,
  });
  assert.equal(after.gate, false);
  assert.equal(after.recoveryJob, undefined);
});

test('host recovery does not release the gate or clear the job when the current version is not healthy', async (t) => {
  const fixture = await setup(t, '0.3.0');
  fixture.version.value = '9.9.9';
  await assert.rejects(
    resolveUpdaterRecovery({
      configFile: fixture.configFile,
      jobId: fixture.jobId,
      confirm: true,
      runSystemctl: runSystemctl(fixture.calls),
      controllerStatus: async () => undefined,
      healthTimeoutMs: 250,
      gateTimeoutMs: 250,
      pollMs: 20,
    }),
    /did not become healthy as version 0\.3\.0/,
  );
  assert.equal(fs.existsSync(fixture.gatePath), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.jobsDir, `${fixture.jobId}.json`), 'utf8')).recoveryRequired, true);
  assert.equal(fixture.calls.some((args) => args[0] === 'restart'), false);
});
