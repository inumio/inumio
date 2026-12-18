import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadControllerConfig, parseControllerConfig } from '../src/updater/controller-config.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';

function makeConfig(root: string, trustFile: string): Record<string, unknown> {
  return {
    formatVersion: 1,
    socketPath: path.join(root, 'run', 'control.sock'),
    stagingDir: path.join(root, 'staging'),
    jobsDir: path.join(root, 'jobs'),
    snapshotsDir: path.join(root, 'state', 'snapshots'),
    trustFile,
    layout: {
      instance: 'inumio',
      currentLink: path.join(root, 'install', 'current'),
      releasesDir: path.join(root, 'install', 'releases'),
      databasePath: path.join(root, 'data', 'inumio.sqlite'),
      uploadsDir: path.join(root, 'data', 'uploads'),
      environmentFile: path.join(root, 'config', 'inumio.env'),
      serviceUnitFile: path.join(root, 'config', 'inumio.service'),
      aiEnvironmentFile: path.join(root, 'data', 'ai.env'),
    },
    service: {
      unit: 'inumio.service',
      gatePath: path.join(root, 'run', 'gate'),
      healthBaseUrl: 'http://127.0.0.1:3300',
      serviceUid: 1000,
      serviceGid: process.getgid?.() || 1000,
    },
  };
}

function keyFile(root: string, role: 'release' | 'feed'): string {
  const pair = crypto.generateKeyPairSync('ed25519');
  const file = path.join(root, `trust-${role}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      formatVersion: 1,
      keys: [
        {
          keyId: keyIdForPublicKey(pair.publicKey),
          role,
          publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
        },
      ],
    }),
    { mode: 0o600 },
  );
  fs.chmodSync(file, 0o600);
  return file;
}

test('the controller loads a protected configuration and builds the root service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-controller-config-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const trust = keyFile(root, 'release');
  const file = path.join(root, 'controller.json');
  fs.writeFileSync(file, JSON.stringify(makeConfig(root, trust)), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  const loaded = loadControllerConfig(file);
  assert.equal(loaded.config.socketPath, path.join(root, 'run', 'control.sock'));
  assert.equal(loaded.trustedKeys[0]?.role, 'release');
  await loaded.controller.start();
  const stats = fs.lstatSync(path.join(root, 'run', 'control.sock'));
  assert.equal(stats.isSocket(), true);
  assert.equal(stats.mode & 0o777, 0o660);
  await loaded.controller.close();
  assert.equal(fs.existsSync(path.join(root, 'run', 'control.sock')), false);
});

test('configuration refuses unsafe paths, permissions, roles and root migration accounts', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-controller-config-bad-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const trust = keyFile(root, 'release');
  const valid = makeConfig(root, trust);
  fs.writeFileSync(path.join(root, 'world-writable.json'), JSON.stringify(valid), { mode: 0o644 });
  fs.chmodSync(path.join(root, 'world-writable.json'), 0o666);
  assert.throws(() => loadControllerConfig(path.join(root, 'world-writable.json')), /writable by group or other/);

  assert.throws(() => parseControllerConfig({ ...valid, formatVersion: 2 }), /format is not supported/);
  assert.throws(
    () => parseControllerConfig({ ...valid, stagingDir: 'relative/staging' }),
    /staging directory must be an absolute path/,
  );
  assert.throws(
    () =>
      parseControllerConfig({
        ...valid,
        service: { ...(valid.service as object), serviceUid: 0 },
      }),
    /must not run migrations as root/,
  );
  assert.throws(
    () =>
      parseControllerConfig({
        ...valid,
        service: { ...(valid.service as object), serviceGid: 0 },
      }),
    /service group must not be root/,
  );

  const retention = parseControllerConfig({
    ...valid,
    retention: { snapshotKeepLatest: 3, snapshotMaxAgeMs: 1000, jobHistoryMs: 2000 },
  });
  assert.deepEqual(retention.retention, { snapshotKeepLatest: 3, snapshotMaxAgeMs: 1000, jobHistoryMs: 2000 });
  assert.throws(
    () => parseControllerConfig({ ...valid, retention: { snapshotKeepLatest: 0 } }),
    /snapshotKeepLatest must be a positive integer/,
  );
  assert.throws(
    () => parseControllerConfig({ ...valid, retention: { jobHistoryMs: -1 } }),
    /jobHistoryMs must be a non-negative integer/,
  );

  const feedOnly = keyFile(root, 'feed');
  const file = path.join(root, 'controller.json');
  fs.writeFileSync(file, JSON.stringify(makeConfig(root, feedOnly)), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  assert.throws(() => loadControllerConfig(file), /no release key/);
});
