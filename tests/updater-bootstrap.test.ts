import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { managedMarker, isManagedContent } from '../src/installer/plan.js';
import { sealReleaseTree } from '../src/updater/seal.js';
import { keyIdForPublicKey } from '../src/updater/signing.js';
import {
  bootstrapUpdater,
  renderControllerUnit,
  type UpdaterBootstrapOptions,
} from '../src/updater/bootstrap.js';
import type { UpdateTrustedKey } from '../src/shared/updater.js';

interface Fixture {
  root: string;
  sourceRelease: string;
  manifestFile: string;
  trustSource: string;
  options: UpdaterBootstrapOptions;
  calls: string[][];
  health: string[];
  controllerChecks: number[];
}

function key(role: 'release' | 'feed'): { trusted: UpdateTrustedKey; privateKey: crypto.KeyObject } {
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

function buildSignedTree(sourceRelease: string, releaseKey: ReturnType<typeof key>, withoutManifest = false): void {
  fs.mkdirSync(path.join(sourceRelease, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(sourceRelease, 'dist', 'server'), { recursive: true });
  fs.mkdirSync(path.join(sourceRelease, 'dist', 'updater'), { recursive: true });
  fs.mkdirSync(path.join(sourceRelease, 'migrations'));
  fs.writeFileSync(path.join(sourceRelease, 'package.json'), '{"name":"inumio","version":"0.3.0"}\n');
  fs.writeFileSync(path.join(sourceRelease, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(sourceRelease, 'runtime', 'node'), 0o755);
  fs.writeFileSync(path.join(sourceRelease, 'dist', 'server', 'index.js'), '// server\n');
  fs.mkdirSync(path.join(sourceRelease, 'public'), { recursive: true });
  fs.writeFileSync(path.join(sourceRelease, 'public', 'updating.html'), '<!doctype html><title>Inumio is updating</title>\n');
  fs.writeFileSync(path.join(sourceRelease, 'dist', 'updater', 'controller-main.js'), '// controller\n');
  fs.writeFileSync(path.join(sourceRelease, 'dist', 'updater', 'maintenance-main.js'), '// maintenance\n');
  fs.writeFileSync(path.join(sourceRelease, 'dist', 'updater', 'runner.js'), '// runner\n');
  fs.writeFileSync(path.join(sourceRelease, 'migrations', '001_init.sql'), 'CREATE TABLE probe (id INTEGER PRIMARY KEY);\n');
  sealReleaseTree(sourceRelease, {
    releaseId: 'release-current',
    channel: 'stable',
    runtimeNode: '22.23.2',
    upgradeDirectFrom: [],
    signer: { keyId: releaseKey.trusted.keyId, privateKey: releaseKey.privateKey },
  });
  if (withoutManifest) fs.rmSync(path.join(sourceRelease, 'inumio-release.json'));
}

function fixture(options: { feed?: boolean; withoutManifest?: boolean; mode?: string } = {}): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-bootstrap-'));
  const releases = path.join(root, 'releases');
  const sourceRelease = path.join(releases, '0.3.0');
  const releaseKey = key('release');
  fs.mkdirSync(releases, { recursive: true });
  buildSignedTree(sourceRelease, releaseKey, options.withoutManifest);
  const configDir = path.join(root, 'etc');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'ai.env'), 'AI_Enabled=false\n');
  fs.writeFileSync(path.join(dataDir, 'inumio.sqlite'), '');
  const envFile = path.join(configDir, 'inumio.env');
  const unitFile = path.join(configDir, 'inumio.service');
  const manifestFile = path.join(configDir, 'inumio.json');
  fs.writeFileSync(
    envFile,
    `${managedMarker('inumio')}\nHOST="127.0.0.1"\nNODE_ENV="production"\n`,
  );
  fs.writeFileSync(
    unitFile,
    `${managedMarker('inumio')}\n[Unit]\nDescription=Inumio\n\n[Service]\nWorkingDirectory=${sourceRelease}\nEnvironmentFile=${envFile}\nExecStart="${path.join(sourceRelease, 'runtime', 'node')}" --disable-warning=ExperimentalWarning "${path.join(sourceRelease, 'dist', 'server', 'index.js')}"\nRestart=always\n\n[Install]\nWantedBy=multi-user.target\n`,
  );
  const current = path.join(root, 'current');
  fs.symlinkSync(sourceRelease, current);
  const uid = process.getuid?.() || 1000;
  const gid = process.getgid?.() || 1000;
  const manifest = {
    managedBy: 'inumio-installer',
    manifestVersion: 1,
    instance: 'inumio',
    mode: options.mode ?? 'system',
    serviceName: 'inumio.service',
    serviceUser: 'inumio',
    installUser: 'inumio',
    installUid: uid,
    serviceUid: uid || 1000,
    serviceGid: gid || 1000,
    host: '127.0.0.1',
    port: 3300,
    publicUrl: 'http://127.0.0.1:3300',
    appDir: sourceRelease,
    nodePath: path.join(sourceRelease, 'runtime', 'node'),
    dataDir,
    dbPath: path.join(dataDir, 'inumio.sqlite'),
    uploadsDir: path.join(dataDir, 'uploads'),
    aiEnvFile: path.join(dataDir, 'ai.env'),
    envFile,
    unitFile,
    manifestFile,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(manifestFile, 0o600);
  const feedKey = key('feed');
  const trustSource = path.join(root, 'trust-source.json');
  fs.writeFileSync(
    trustSource,
    `${JSON.stringify({ formatVersion: 1, keys: options.feed ? [releaseKey.trusted, feedKey.trusted] : [releaseKey.trusted] }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(trustSource, 0o600);
  const calls: string[][] = [];
  const health: string[] = [];
  const controllerChecks: number[] = [];
  const opts: UpdaterBootstrapOptions = {
    manifestFile,
    trustSource,
    ...(options.feed ? {
      feedUrl: 'https://updates.example.invalid/stable.json',
      assetOrigins: ['https://assets.example.invalid'],
    } : {}),
    trustFile: path.join(configDir, 'update-trust.json'),
    controllerConfigFile: path.join(configDir, 'inumio-updater.json'),
    controllerUnitFile: path.join(root, 'systemd', 'inumio-updater.service'),
    maintenanceUnitFile: path.join(root, 'systemd', 'inumio-maintenance.service'),
    runDir: path.join(root, 'run', 'inumio'),
    socketPath: path.join(root, 'run', 'inumio', 'control.sock'),
    gatePath: path.join(root, 'run', 'inumio', 'gate'),
    jobsDir: path.join(root, 'updater-state', 'jobs'),
    snapshotsDir: path.join(root, 'updater-state', 'snapshots'),
    stagingDir: path.join(dataDir, 'updater', 'staging'),
    backupRoot: path.join(root, 'backups'),
    healthBaseUrl: 'http://127.0.0.1:3300',
    runSystemctl: async (args) => {
      calls.push(args);
      return { status: 0, stdout: '', stderr: '' };
    },
    verifyHealth: async (version) => {
      health.push(version);
    },
    verifyController: async () => {
      controllerChecks.push(1);
    },
    now: new Date('2026-12-16T12:00:00.000Z'),
  };
  return { root, sourceRelease, manifestFile, trustSource, options: opts, calls, health, controllerChecks };
}

test('the controller unit creates its /run socket directory after a reboot', () => {
  const unit = renderControllerUnit({
    instance: 'inumio',
    appService: 'inumio.service',
    currentLink: '/opt/inumio/current',
    controllerConfigFile: '/etc/inumio/inumio-updater.json',
    readWritePaths: [
      '/opt/inumio',
      '/var/lib/inumio',
      '/var/lib/inumio-updater/inumio',
      '/run/inumio-updater/inumio',
    ],
  });
  // ReadWritePaths is applied in the unit's mount namespace, so the directory must
  // exist before the controller can start. Without this, a reboot leaves the unit in
  // 226/NAMESPACE and Admin -> Server loses its update button.
  assert.match(unit, /^RuntimeDirectory="inumio-updater\/inumio"$/m);
  assert.match(unit, /^RuntimeDirectoryMode=0750$/m);
  assert.match(unit, /^RuntimeDirectoryPreserve=yes$/m);
  assert.match(unit, /^ReadWritePaths=.*"\/run\/inumio-updater\/inumio"/m);
});

test('the controller unit only claims runtime directories below /run', () => {
  const unit = renderControllerUnit({
    instance: 'inumio',
    appService: 'inumio.service',
    currentLink: '/srv/inumio/current',
    controllerConfigFile: '/etc/inumio/inumio-updater.json',
    readWritePaths: ['/srv/inumio', '/srv/inumio/run'],
  });
  assert.doesNotMatch(unit, /^RuntimeDirectory=/m);
  assert.doesNotMatch(unit, /^RuntimeDirectoryPreserve=/m);
});

test('bootstrap installs the signed release under its release id and wires the updater', async (t) => {
  const fixtureBuilt = fixture({ feed: true });
  t.after(() => fs.rmSync(fixtureBuilt.root, { recursive: true, force: true }));
  const report = await bootstrapUpdater(fixtureBuilt.options);
  const manifest = JSON.parse(fs.readFileSync(fixtureBuilt.manifestFile, 'utf8')) as {
    appDir: string;
    nodePath: string;
  };
  assert.equal(manifest.appDir, report.currentLink);
  assert.equal(manifest.nodePath, path.join(report.currentLink, 'runtime', 'node'));
  assert.equal(fs.realpathSync(report.currentLink), path.join(report.releasesDir, 'release-current'));
  assert.equal(path.basename(report.releaseDir), 'release-current');
  assert.equal(fs.readFileSync(path.join(report.releaseDir, 'package.json'), 'utf8').includes('0.3.0'), true);
  assert.deepEqual(fixtureBuilt.calls, [
    ['daemon-reload'],
    ['stop', 'inumio-maintenance.service'],
    ['restart', 'inumio.service'],
    ['enable', 'inumio-updater.service'],
    ['restart', 'inumio-updater.service'],
  ]);
  assert.deepEqual(fixtureBuilt.health, ['0.3.0']);
  assert.equal(fixtureBuilt.controllerChecks.length, 1);

  const unit = fs.readFileSync(path.join(fixtureBuilt.root, 'etc', 'inumio.service'), 'utf8');
  assert.match(unit, new RegExp(`WorkingDirectory=${report.currentLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(unit, /ExecStart="[^"]*\/current\/runtime\/node" --disable-warning=ExperimentalWarning "[^"]*\/current\/dist\/server\/index\.js"/);
  assert.equal(isManagedContent('inumio', unit), true);

  const env = fs.readFileSync(path.join(fixtureBuilt.root, 'etc', 'inumio.env'), 'utf8');
  assert.match(env, new RegExp(`INUMIO_UPDATE_SOCKET="${escape(report.socketPath)}"`));
  assert.match(env, new RegExp(`INUMIO_UPDATE_GATE="${escape(report.gatePath)}"`));
  assert.match(env, /INUMIO_UPDATE_FEED="https:\/\/updates\.example\.invalid\/stable\.json"/);
  assert.match(env, /INUMIO_UPDATE_ASSET_ORIGINS="https:\/\/assets\.example\.invalid"/);
  assert.match(env, /INUMIO_UPDATE_CHANNEL="stable"/);
  assert.match(env, /INUMIO_MIGRATION_MODE="verify"/);

  const config = JSON.parse(fs.readFileSync(report.controllerConfigFile, 'utf8')) as {
    layout: { currentLink: string; releasesDir: string; databasePath: string };
    service: { unit: string; gatePath: string; serviceUid: number; serviceGid: number; maintenanceUnit: string };
    trustFile: string;
  };
  assert.equal(config.layout.currentLink, report.currentLink);
  assert.equal(config.layout.releasesDir, report.releasesDir);
  assert.equal(config.service.unit, 'inumio.service');
  assert.equal(config.service.gatePath, report.gatePath);
  assert.equal(config.service.maintenanceUnit, 'inumio-maintenance.service');
  assert.equal(fs.statSync(report.controllerConfigFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(report.trustFile).mode & 0o777, 0o640);
  assert.equal(fs.statSync(report.stagingDir).mode & 0o777, 0o770);
  const controllerUnit = fs.readFileSync(report.controllerUnitFile, 'utf8');
  assert.match(controllerUnit, /ExecStart=.*\/current\/runtime\/node.*\/current\/dist\/updater\/controller-main\.js/);
  assert.match(controllerUnit, /ReadWritePaths=.*\/releases/);
  assert.match(controllerUnit, /IPAddressDeny=any/);
  assert.match(controllerUnit, /IPAddressAllow=localhost/);
  const maintenanceUnit = fs.readFileSync(report.maintenanceUnitFile, 'utf8');
  assert.match(maintenanceUnit, /ExecStart=.*\/current\/runtime\/node.*\/current\/dist\/updater\/maintenance-main\.js/);
  assert.match(maintenanceUnit, /User=inumio/);
  assert.match(maintenanceUnit, /Restart=on-failure/);
  assert.equal(report.backupDir !== undefined && fs.existsSync(path.join(report.backupDir, 'app-unit')), true);
  assert.equal(report.backupDir !== undefined && fs.existsSync(path.join(report.backupDir, 'maintenance-unit')), false);
});

test('dry run validates and prints the plan without changing files or running commands', async (t) => {
  const built = fixture();
  t.after(() => fs.rmSync(built.root, { recursive: true, force: true }));
  const report = await bootstrapUpdater({ ...built.options, dryRun: true });
  assert.equal(report.dryRun, true);
  assert.equal(fs.realpathSync(report.currentLink), built.sourceRelease);
  assert.equal(fs.existsSync(path.join(built.root, 'releases', 'release-current')), false);
  assert.equal(fs.existsSync(path.join(built.root, 'etc', 'inumio-updater.json')), false);
  assert.equal(fs.existsSync(built.options.trustFile ?? ''), false);
  assert.deepEqual(built.calls, []);
  assert.deepEqual(built.health, []);
  assert.equal(built.controllerChecks.length, 0);
  assert.equal(fs.readFileSync(built.manifestFile, 'utf8').includes(built.sourceRelease), true);
});

test('bootstrap refuses unsigned releases, a missing release key and user-mode installations', async (t) => {
  const unsigned = fixture({ withoutManifest: true });
  t.after(() => fs.rmSync(unsigned.root, { recursive: true, force: true }));
  await assert.rejects(
    bootstrapUpdater(unsigned.options),
    /manifest is missing|release manifest|not signed|manifest/i,
  );
  assert.deepEqual(unsigned.calls, []);

  const noReleaseKey = fixture();
  t.after(() => fs.rmSync(noReleaseKey.root, { recursive: true, force: true }));
  const feed = key('feed');
  fs.writeFileSync(
    noReleaseKey.trustSource,
    `${JSON.stringify({ formatVersion: 1, keys: [feed.trusted] }, null, 2)}\n`,
    { mode: 0o600 },
  );
  await assert.rejects(bootstrapUpdater(noReleaseKey.options), /no active release key/);

  const userMode = fixture({ mode: 'user' });
  t.after(() => fs.rmSync(userMode.root, { recursive: true, force: true }));
  await assert.rejects(bootstrapUpdater(userMode.options), /system-mode installations only/);
});

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
