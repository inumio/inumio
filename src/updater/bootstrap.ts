import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  configuredAssetOrigins,
} from '../server/config.js';
import type { UpdateTrustedKey } from '../shared/updater.js';
import { isManagedContent } from '../installer/plan.js';
import { validateUpdateFeedUrl } from './feed.js';
import { installReleaseTree } from './install-release.js';
import { loadReleaseTree } from './release.js';
import { parseControllerConfig } from './controller-config.js';
import { readUpdateTrust } from './trust.js';
import { UpdateControlClient } from './control-client.js';

export interface BootstrapCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type BootstrapCommandRunner = (args: string[]) => Promise<BootstrapCommandResult>;

export interface UpdaterBootstrapOptions {
  manifestFile: string;
  trustSource: string;
  trustFile?: string;
  feedUrl?: string;
  assetOrigins?: string[];
  healthBaseUrl?: string;
  currentLink?: string;
  releasesDir?: string;
  sourceRelease?: string;
  controllerConfigFile?: string;
  controllerUnitFile?: string;
  maintenanceUnitFile?: string;
  socketPath?: string;
  gatePath?: string;
  jobsDir?: string;
  snapshotsDir?: string;
  stagingDir?: string;
  runDir?: string;
  backupRoot?: string;
  dryRun?: boolean;
  systemctlPath?: string;
  runSystemctl?: BootstrapCommandRunner;
  verifyHealth?: (version: string) => Promise<void>;
  verifyController?: () => Promise<void>;
  now?: Date;
}

export interface UpdaterBootstrapReport {
  dryRun: boolean;
  instance: string;
  sourceRelease: string;
  releaseDir: string;
  releaseId: string;
  version: string;
  currentLink: string;
  releasesDir: string;
  trustFile: string;
  controllerConfigFile: string;
  controllerUnitFile: string;
  controllerService: string;
  maintenanceUnitFile: string;
  maintenanceService: string;
  socketPath: string;
  gatePath: string;
  stagingDir: string;
  jobsDir: string;
  snapshotsDir: string;
  backupDir?: string;
  commands: string[][];
  changed: string[];
}

interface InstallerManifestShape {
  managedBy?: unknown;
  manifestVersion?: unknown;
  instance?: unknown;
  mode?: unknown;
  serviceName?: unknown;
  serviceUser?: unknown;
  serviceUid?: unknown;
  serviceGid?: unknown;
  port?: unknown;
  appDir?: unknown;
  nodePath?: unknown;
  dataDir?: unknown;
  dbPath?: unknown;
  uploadsDir?: unknown;
  aiEnvFile?: unknown;
  envFile?: unknown;
  unitFile?: unknown;
  manifestFile?: unknown;
  [key: string]: unknown;
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function fsyncDirectory(directory: string): void {
  try {
    const descriptor = fs.openSync(directory, 'r');
    try {
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // Directory fsync is optional on some filesystems.
  }
}

function atomicWrite(file: string, content: string, mode: number, uid?: number, gid?: number): void {
  const directory = path.dirname(file);
  const stats = lstat(directory);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`the parent of ${file} is not a directory`);
  }
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.chmodSync(temporary, mode);
    if (process.geteuid?.() === 0 && uid !== undefined && gid !== undefined) {
      fs.chownSync(temporary, uid, gid);
    }
    fs.renameSync(temporary, file);
    fsyncDirectory(directory);
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Keep the original failure.
      }
    }
    fs.rmSync(temporary, { force: true });
  }
}

function ensureDirectory(directory: string, mode: number, uid?: number, gid?: number): void {
  const existing = lstat(directory);
  if (!existing) fs.mkdirSync(directory, { recursive: true, mode });
  const stats = lstat(directory);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${directory} is not a directory`);
  }
  fs.chmodSync(directory, mode);
  if (process.geteuid?.() === 0 && uid !== undefined && gid !== undefined) {
    fs.chownSync(directory, uid, gid);
  }
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new Error(`the installer manifest has no valid ${key}`);
  }
  return value;
}

function requiredPath(record: Record<string, unknown>, key: string): string {
  const value = requiredString(record, key);
  if (!path.isAbsolute(value)) throw new Error(`the installer manifest ${key} is not absolute`);
  return path.resolve(value);
}

function readInstallerManifest(file: string): InstallerManifestShape & {
  instance: string;
  mode: 'system';
  serviceName: string;
  serviceUser: string;
  serviceUid: number;
  serviceGid: number;
  port: number;
  appDir: string;
  nodePath: string;
  dataDir: string;
  dbPath: string;
  uploadsDir: string;
  aiEnvFile: string;
  envFile: string;
  unitFile: string;
  manifestFile: string;
} {
  const configPath = path.resolve(file);
  const stats = lstat(configPath);
  if (!stats || !stats.isFile() || stats.isSymbolicLink() || stats.size > 256 * 1024) {
    throw new Error('the installer manifest is not a readable regular file');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    throw new Error('the installer manifest is not valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the installer manifest is not an object');
  const record = raw as Record<string, unknown>;
  if (record.managedBy !== 'inumio-installer' || record.manifestVersion !== 1) {
    throw new Error('the installer manifest was not written by this installer version');
  }
  if (record.mode !== 'system') {
    throw new Error('the updater bootstrap supports system-mode installations only');
  }
  const serviceUid = record.serviceUid;
  const serviceGid = record.serviceGid;
  if (
    typeof serviceUid !== 'number' ||
    !Number.isInteger(serviceUid) ||
    serviceUid <= 0 ||
    typeof serviceGid !== 'number' ||
    !Number.isInteger(serviceGid) ||
    serviceGid <= 0
  ) {
    throw new Error('the installer manifest has no valid non-root service account ids');
  }
  if (record.instance !== 'inumio' && !/^[a-z][a-z0-9-]{0,31}$/.test(requiredString(record, 'instance'))) {
    throw new Error('the installer manifest instance name is invalid');
  }
  const port = record.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('the installer manifest port is invalid');
  }
  const manifest = {
    ...record,
    instance: requiredString(record, 'instance'),
    mode: 'system' as const,
    serviceName: requiredString(record, 'serviceName'),
    serviceUser: requiredString(record, 'serviceUser'),
    serviceUid,
    serviceGid,
    port,
    appDir: requiredPath(record, 'appDir'),
    nodePath: requiredPath(record, 'nodePath'),
    dataDir: requiredPath(record, 'dataDir'),
    dbPath: requiredPath(record, 'dbPath'),
    uploadsDir: requiredPath(record, 'uploadsDir'),
    aiEnvFile: requiredPath(record, 'aiEnvFile'),
    envFile: requiredPath(record, 'envFile'),
    unitFile: requiredPath(record, 'unitFile'),
    manifestFile: requiredPath(record, 'manifestFile'),
  };
  return manifest;
}

function inferLayout(
  manifest: { appDir: string; nodePath: string },
  options: UpdaterBootstrapOptions,
): { currentLink: string; releasesDir: string; sourceRelease: string } {
  const appDir = path.resolve(manifest.appDir);
  const appStat = lstat(appDir);
  if (!appStat) throw new Error('the installer application directory is missing');
  const appIsCurrent = appStat.isSymbolicLink() && path.basename(appDir) === 'current';
  const sourceRelease = options.sourceRelease
    ? path.resolve(options.sourceRelease)
    : appStat.isSymbolicLink()
      ? fs.realpathSync(appDir)
      : appDir;
  let currentLink = options.currentLink ? path.resolve(options.currentLink) : undefined;
  let releasesDir = options.releasesDir ? path.resolve(options.releasesDir) : undefined;
  if (!currentLink && appIsCurrent) currentLink = appDir;
  if (!releasesDir && path.basename(path.dirname(sourceRelease)) === 'releases') {
    releasesDir = path.dirname(sourceRelease);
  }
  if (!releasesDir && currentLink) {
    const candidate = path.join(path.dirname(currentLink), 'releases');
    if (lstat(candidate)?.isDirectory()) releasesDir = candidate;
  }
  if (!currentLink && releasesDir) currentLink = path.join(path.dirname(releasesDir), 'current');
  if (!currentLink || !releasesDir) {
    throw new Error('specify --current-link and --releases-dir: this installation has no updater release layout');
  }
  if (inside(releasesDir, currentLink)) {
    throw new Error('the current release link must not be inside the releases directory');
  }
  return { currentLink, releasesDir, sourceRelease };
}

function unitPath(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error('a unit path contains a control character');
  return value.replace(/%/g, '%%');
}

function unitValue(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error('a unit value contains a control character');
  return `"${value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function rewriteAppUnit(
  text: string,
  instance: string,
  currentLink: string,
): string {
  if (!isManagedContent(instance, text)) throw new Error('the application service unit is not installer-managed');
  const lines = text.split(/\r?\n/);
  let replacedWorkingDirectory = false;
  let replacedExecStart = false;
  const next = lines.map((line) => {
    if (line.startsWith('WorkingDirectory=')) {
      replacedWorkingDirectory = true;
      return `WorkingDirectory=${unitPath(currentLink)}`;
    }
    if (line.startsWith('ExecStart=')) {
      replacedExecStart = true;
      return `ExecStart=${unitValue(path.join(currentLink, 'runtime', 'node'))} --disable-warning=ExperimentalWarning ${unitValue(path.join(currentLink, 'dist', 'server', 'index.js'))}`;
    }
    return line;
  });
  if (!replacedWorkingDirectory || !replacedExecStart) {
    throw new Error('the application service unit has no managed WorkingDirectory/ExecStart');
  }
  return next.join('\n');
}

function environmentValue(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error('an environment value contains a control character');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function rewriteEnvironment(text: string, instance: string, values: Record<string, string>): string {
  if (!isManagedContent(instance, text)) throw new Error('the application environment file is not installer-managed');
  const keys = new Set(Object.keys(values));
  const kept = text
    .split(/\r?\n/)
    .filter((line) => !keys.has(line.split('=', 1)[0] ?? ''));
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  for (const [key, value] of Object.entries(values)) {
    kept.push(`${key}=${environmentValue(value)}`);
  }
  return `${kept.join('\n')}\n`;
}

function renderMaintenanceUnit(input: {
  instance: string;
  serviceUser: string;
  currentLink: string;
  envFile: string;
}): string {
  const node = path.join(input.currentLink, 'runtime', 'node');
  const script = path.join(input.currentLink, 'dist', 'updater', 'maintenance-main.js');
  return [
    `# Managed by the Inumio updater bootstrap. Instance: ${input.instance}.`,
    '[Unit]',
    `Description=Inumio maintenance front (${input.instance})`,
    'After=network.target',
    'StartLimitIntervalSec=30',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
    `User=${input.serviceUser}`,
    `WorkingDirectory=${unitPath(input.currentLink)}`,
    `EnvironmentFile=${unitPath(input.envFile)}`,
    `ExecStart=${unitValue(node)} --disable-warning=ExperimentalWarning ${unitValue(script)}`,
    'Restart=on-failure',
    'RestartSec=1',
    'TimeoutStopSec=5',
    'KillSignal=SIGTERM',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'PrivateDevices=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'ProtectKernelTunables=yes',
    'ProtectControlGroups=yes',
    'RestrictSUIDSGID=yes',
    'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX',
    'CapabilityBoundingSet=',
    'LockPersonality=yes',
    'UMask=0077',
    '',
  ].join('\n');
}

/**
 * The controller keeps its control socket and update gate under /run, which is a
 * tmpfs and therefore empty after every boot. ReadWritePaths= points into that tree,
 * so systemd must create the directory before it applies the mount namespace or the
 * unit fails with 226/NAMESPACE and the browser has no update controller. Derive the
 * RuntimeDirectory= entries from the same paths so they cannot drift apart.
 */
function systemdRuntimeDirectories(paths: string[]): string[] {
  const names = new Set<string>();
  for (const target of paths) {
    const relative = path.relative('/run', path.resolve(target));
    if (
      relative.length === 0 ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      continue;
    }
    names.add(relative.split(path.sep).join('/'));
  }
  return [...names];
}

export function renderControllerUnit(input: {
  instance: string;
  appService: string;
  currentLink: string;
  controllerConfigFile: string;
  readWritePaths: string[];
}): string {
  const controller = path.join(input.currentLink, 'dist', 'updater', 'controller-main.js');
  const node = path.join(input.currentLink, 'runtime', 'node');
  const paths = [...new Set(input.readWritePaths)].map(unitValue).join(' ');
  const runtimeDirectories = systemdRuntimeDirectories(input.readWritePaths);
  return [
    `# Managed by the Inumio updater bootstrap. Instance: ${input.instance}.`,
    '[Unit]',
    `Description=Inumio update controller (${input.instance})`,
    `After=network.target ${input.appService}`,
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${unitPath(input.currentLink)}`,
    `ExecStart=${unitValue(node)} --disable-warning=ExperimentalWarning ${unitValue(controller)} --config ${unitValue(input.controllerConfigFile)}`,
    'Restart=always',
    'RestartSec=2',
    'User=root',
    'Group=root',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    ...(runtimeDirectories.length > 0
      ? [
          `RuntimeDirectory=${runtimeDirectories.map(unitValue).join(' ')}`,
          'RuntimeDirectoryMode=0750',
          // /run is wiped by a reboot, but a controller crash must not erase the update
          // gate. Keep the directory across restarts; the controller removes its own
          // stale socket and the next boot lets systemd create the directory again.
          'RuntimeDirectoryPreserve=yes',
        ]
      : []),
    `ReadWritePaths=${paths}`,
    'IPAddressDeny=any',
    'IPAddressAllow=localhost',
    'UMask=0077',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

async function defaultSystemctl(systemctlPath: string, args: string[]): Promise<BootstrapCommandResult> {
  return await new Promise((resolve) => {
    execFile(
      systemctlPath,
      ['--no-ask-password', '--no-pager', ...args],
      { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const status = error && typeof (error as { code?: unknown }).code === 'number'
          ? Number((error as { code: number }).code)
          : error
            ? 1
            : 0;
        resolve({
          status,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? error?.message ?? ''),
        });
      },
    );
  });
}

async function defaultVerifyHealth(baseUrl: string, version: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  let last = 'no answer';
  for (;;) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2_000),
        headers: { accept: 'application/json', 'cache-control': 'no-store' },
      });
      if (response.status === 200) {
        const payload = (await response.json()) as { version?: unknown };
        if (payload.version === version) return;
        last = `version ${String(payload.version)}`;
      } else {
        last = `HTTP ${response.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline) throw new Error(`the application did not become healthy as ${version} (${last})`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function defaultVerifyController(socketPath: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      await new UpdateControlClient(socketPath, { timeoutMs: 2_000 }).status();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error('the update controller did not answer on its Unix socket');
}

/**
 * Root-only conversion of an existing managed, signed-release installation to updater
 * layout. It installs the current signed tree under its release id, makes the stable
 * current link real for the service, wires the root controller, and restarts the service
 * under the new unit/environment. It does not change chat data.
 */
export async function bootstrapUpdater(options: UpdaterBootstrapOptions): Promise<UpdaterBootstrapReport> {
  const now = options.now ?? new Date();
  const manifest = readInstallerManifest(options.manifestFile);
  const instance = manifest.instance;
  const appUnit = manifest.unitFile;
  const envFile = manifest.envFile;
  const trustSource = path.resolve(options.trustSource);
  const trustFile = path.resolve(options.trustFile ?? `/etc/inumio/${instance}-update-trust.json`);
  const controllerConfigFile = path.resolve(options.controllerConfigFile ?? `/etc/inumio/${instance}-updater.json`);
  const controllerService = `${instance}-updater.service`;
  const controllerUnitFile = path.resolve(
    options.controllerUnitFile ?? `/etc/systemd/system/${controllerService}`,
  );
  const maintenanceService = `${instance}-maintenance.service`;
  const maintenanceUnitFile = path.resolve(
    options.maintenanceUnitFile ?? `/etc/systemd/system/${maintenanceService}`,
  );
  const runDir = path.resolve(options.runDir ?? `/run/inumio-updater/${instance}`);
  const socketPath = path.resolve(options.socketPath ?? path.join(runDir, 'control.sock'));
  const gatePath = path.resolve(options.gatePath ?? path.join(runDir, 'gate'));
  const stagingDir = path.resolve(options.stagingDir ?? path.join(manifest.dataDir, 'updater', 'staging'));
  const stateRoot = `/var/lib/inumio-updater/${instance}`;
  const jobsDir = path.resolve(options.jobsDir ?? path.join(stateRoot, 'jobs'));
  const snapshotsDir = path.resolve(options.snapshotsDir ?? path.join(stateRoot, 'snapshots'));
  const layout = inferLayout(manifest, options);
  const { currentLink, releasesDir, sourceRelease } = layout;
  const healthBaseUrl = options.healthBaseUrl ?? `http://127.0.0.1:${manifest.port}`;
  const production = true;

  const trustedKeys: UpdateTrustedKey[] = readUpdateTrust(trustSource);
  if (!trustedKeys.some((key) => key.role === 'release' && !key.revoked)) {
    throw new Error('the update trust file has no active release key');
  }
  if (options.feedUrl) {
    validateUpdateFeedUrl(options.feedUrl, production);
    if (!trustedKeys.some((key) => key.role === 'feed' && !key.revoked)) {
      throw new Error('the update trust file has no active feed key for the configured feed');
    }
  }
  const assetOrigins = configuredAssetOrigins(
    options.assetOrigins && options.assetOrigins.length > 0 ? options.assetOrigins.join(',') : undefined,
    options.feedUrl,
    production,
  );
  const loaded = loadReleaseTree(sourceRelease, { trustedKeys });
  const requiredFiles = [
    'runtime/node',
    'dist/server/index.js',
    'dist/updater/controller-main.js',
    'dist/updater/maintenance-main.js',
    'dist/updater/runner.js',
    'public/updating.html',
  ];
  for (const file of requiredFiles) {
    if (!loaded.manifest.files.some((entry) => entry.path === file)) {
      throw new Error(`the signed release has no ${file} for updater bootstrap`);
    }
  }
  const maintenanceUnitText = renderMaintenanceUnit({
    instance,
    serviceUser: manifest.serviceUser,
    currentLink,
    envFile,
  });
  const controllerUnitText = renderControllerUnit({
    instance,
    appService: manifest.serviceName,
    currentLink,
    controllerConfigFile,
    readWritePaths: [
      path.dirname(currentLink),
      releasesDir,
      manifest.dataDir,
      path.dirname(jobsDir),
      runDir,
      path.dirname(controllerConfigFile),
      path.dirname(manifest.unitFile),
      path.dirname(manifest.envFile),
      path.dirname(snapshotsDir),
      path.dirname(stagingDir),
    ],
  });
  const unitText = fs.readFileSync(appUnit, 'utf8');
  const unitNext = rewriteAppUnit(unitText, instance, currentLink);
  const envText = fs.readFileSync(envFile, 'utf8');
  const envValues: Record<string, string> = {
    INUMIO_UPDATE_SOCKET: socketPath,
    INUMIO_UPDATE_STAGING: stagingDir,
    INUMIO_UPDATE_TRUST: trustFile,
    INUMIO_UPDATE_GATE: gatePath,
    INUMIO_UPDATE_CHANNEL: loaded.manifest.channel,
    INUMIO_MIGRATION_MODE: 'verify',
    ...(options.feedUrl ? { INUMIO_UPDATE_FEED: options.feedUrl } : {}),
    ...(assetOrigins.length > 0 ? { INUMIO_UPDATE_ASSET_ORIGINS: assetOrigins.join(',') } : {}),
  };
  const envNext = rewriteEnvironment(envText, instance, envValues);
  const releaseDir = path.join(releasesDir, loaded.manifest.releaseId);
  const manifestNext = {
    ...manifest,
    appDir: currentLink,
    nodePath: path.join(currentLink, 'runtime', 'node'),
    updatedAt: now.toISOString(),
  };
  const report: UpdaterBootstrapReport = {
    dryRun: Boolean(options.dryRun),
    instance,
    sourceRelease,
    releaseDir,
    releaseId: loaded.manifest.releaseId,
    version: loaded.manifest.version,
    currentLink,
    releasesDir,
    trustFile,
    controllerConfigFile,
    controllerUnitFile,
    controllerService,
    maintenanceUnitFile,
    maintenanceService,
    socketPath,
    gatePath,
    stagingDir,
    jobsDir,
    snapshotsDir,
    commands: [
      ['daemon-reload'],
      ['stop', maintenanceService],
      ['restart', manifest.serviceName],
      ['enable', controllerService],
      ['restart', controllerService],
    ],
    changed: [
      releaseDir,
      currentLink,
      trustFile,
      controllerConfigFile,
      controllerUnitFile,
      maintenanceUnitFile,
      envFile,
      appUnit,
      options.manifestFile,
    ],
  };
  // Validate the current link before planning or changing anything visible.
  const currentStats = lstat(currentLink);
  if (currentStats && !currentStats.isSymbolicLink()) {
    throw new Error('the current release path exists and is not a symbolic link');
  }
  if (currentStats) {
    const actual = path.resolve(path.dirname(currentLink), fs.readlinkSync(currentLink));
    if (actual !== sourceRelease && actual !== releaseDir) {
      throw new Error('the current release link points at a different release');
    }
  }
  if (options.dryRun) return report;

  const release = installReleaseTree(sourceRelease, {
    releasesDir,
    trustedKeys,
    expectedManifestSha256: loaded.manifestSha256,
  });
  if (release.releaseDir !== releaseDir) throw new Error('the installed release identity changed unexpectedly');
  const originalHash = crypto.createHash('sha256').update(fs.readFileSync(trustSource)).digest('hex');
  const backupDir = path.join(
    path.resolve(options.backupRoot ?? `/etc/inumio/${instance}-updater-bootstrap-backups`),
    now.toISOString().replace(/[:.]/g, '-'),
  );
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  for (const [name, file] of [
    ['installer-manifest.json', options.manifestFile],
    ['app-unit', appUnit],
    ['app-env', envFile],
    ['update-trust.json', trustFile],
    ['controller.json', controllerConfigFile],
    ['controller-unit', controllerUnitFile],
    ['maintenance-unit', maintenanceUnitFile],
  ] as const) {
    if (lstat(file)?.isFile()) fs.copyFileSync(file, path.join(backupDir, name));
  }
  fs.writeFileSync(
    path.join(backupDir, 'summary.json'),
    `${JSON.stringify({ at: now.toISOString(), releaseId: loaded.manifest.releaseId, version: loaded.manifest.version, trustSha256: originalHash }, null, 2)}\n`,
    { mode: 0o600 },
  );
  report.backupDir = backupDir;

  ensureDirectory(path.dirname(runDir), 0o755, 0, 0);
  ensureDirectory(runDir, 0o750, 0, manifest.serviceGid);
  ensureDirectory(jobsDir, 0o700, 0, 0);
  ensureDirectory(snapshotsDir, 0o700, 0, 0);
  ensureDirectory(path.dirname(stagingDir), 0o755, 0, 0);
  ensureDirectory(stagingDir, 0o770, 0, manifest.serviceGid);
  ensureDirectory(path.dirname(trustFile), 0o755, 0, 0);
  ensureDirectory(path.dirname(controllerConfigFile), 0o755, 0, 0);
  ensureDirectory(path.dirname(controllerUnitFile), 0o755, 0, 0);
  ensureDirectory(path.dirname(maintenanceUnitFile), 0o755, 0, 0);

  atomicWrite(trustFile, fs.readFileSync(trustSource, 'utf8'), 0o640, 0, manifest.serviceGid);
  const controllerConfig = {
    formatVersion: 1,
    socketPath,
    stagingDir,
    jobsDir,
    snapshotsDir,
    trustFile,
    layout: {
      instance,
      currentLink,
      releasesDir,
      databasePath: manifest.dbPath,
      uploadsDir: manifest.uploadsDir,
      environmentFile: envFile,
      serviceUnitFile: appUnit,
      aiEnvironmentFile: manifest.aiEnvFile,
    },
    service: {
      unit: manifest.serviceName,
      gatePath,
      healthBaseUrl,
      serviceUid: manifest.serviceUid,
      serviceGid: manifest.serviceGid,
      maintenanceUnit: maintenanceService,
      ...(options.systemctlPath ? { systemctlPath: options.systemctlPath } : {}),
    },
  };
  parseControllerConfig(controllerConfig);
  atomicWrite(controllerConfigFile, `${JSON.stringify(controllerConfig, null, 2)}\n`, 0o600, 0, 0);
  atomicWrite(controllerUnitFile, controllerUnitText, 0o644, 0, 0);
  atomicWrite(maintenanceUnitFile, maintenanceUnitText, 0o644, 0, 0);
  atomicWrite(envFile, envNext, 0o644, 0, 0);
  atomicWrite(appUnit, unitNext, 0o644, 0, 0);
  atomicWrite(options.manifestFile, `${JSON.stringify(manifestNext, null, 2)}\n`, 0o600, 0, 0);
  const temporaryLink = path.join(
    path.dirname(currentLink),
    `.${path.basename(currentLink)}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`,
  );
  fs.symlinkSync(releaseDir, temporaryLink);
  fs.renameSync(temporaryLink, currentLink);
  fsyncDirectory(path.dirname(currentLink));

  const run = options.runSystemctl ?? ((args) => defaultSystemctl(options.systemctlPath ?? 'systemctl', args));
  for (const args of report.commands) {
    const result = await run(args);
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      throw new Error(`systemctl ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`);
    }
  }
  await (options.verifyHealth ?? ((version) => defaultVerifyHealth(healthBaseUrl, version)))(loaded.manifest.version);
  await (options.verifyController ?? (() => defaultVerifyController(socketPath)))();
  return report;
}
