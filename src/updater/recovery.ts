import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  UpdateControllerStatus,
  UpdateJobView,
  UpdateTrustedKey,
} from '../shared/updater.js';
import { UpdateControlClient } from './control-client.js';
import { parseControllerConfig, type ControllerFileConfig } from './controller-config.js';
import { loadReleaseTree, type LoadedRelease } from './release.js';
import { SystemdServiceControl, type SystemctlRunner, type SystemctlResult } from './service-control.js';
import { readUpdateTrust } from './trust.js';

export interface RecoveryConfig {
  config: ControllerFileConfig;
  trustedKeys: UpdateTrustedKey[];
}

export interface RecoveryCurrent {
  /** Resolved current release directory. */
  directory: string;
  release: LoadedRelease;
}

export interface RecoveryHealth {
  ok: boolean;
  version?: string;
  status?: number;
  error?: string;
}

export interface RecoveryInspection {
  instance: string;
  configFile: string;
  current?: RecoveryCurrent;
  currentError?: string;
  health: RecoveryHealth;
  service: 'active' | 'inactive' | 'unknown';
  serviceDetail?: string;
  gate: boolean;
  controller?: UpdateControllerStatus;
  controllerError?: string;
  jobs: UpdateJobView[];
  jobProblems: string[];
  recoveryJob?: UpdateJobView;
}

export interface RecoveryResolveResult {
  job: UpdateJobView;
  current: RecoveryCurrent;
  gateWasPresent: boolean;
  controllerStatus?: UpdateControllerStatus;
  actions: string[];
}

export interface RecoveryOptions {
  configFile: string;
  runSystemctl?: SystemctlRunner;
  fetchImpl?: typeof fetch;
  /** Injectable check used by tests; the default queries the controller's Unix socket. */
  controllerStatus?: (socketPath: string) => Promise<UpdateControllerStatus | undefined>;
  now?: Date;
  operator?: string;
  controllerService?: string;
  healthTimeoutMs?: number;
  gateTimeoutMs?: number;
  pollMs?: number;
}

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function fatal(message: string): never {
  throw new Error(message);
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function readConfigFile(file: string): RecoveryConfig {
  const configPath = path.resolve(file);
  const stats = fs.lstatSync(configPath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 64 * 1024) {
    fatal('the controller configuration must be a small regular file');
  }
  if ((stats.mode & 0o022) !== 0) fatal('the controller configuration must not be writable by group or other');
  if (typeof process.geteuid === 'function' && process.geteuid() === 0 && stats.uid !== 0) {
    fatal('the controller configuration must be owned by root');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    fatal('the controller configuration is not valid JSON');
  }
  const config = parseControllerConfig(raw);
  const trustStats = fs.lstatSync(config.trustFile);
  if (!trustStats.isFile() || trustStats.isSymbolicLink() || (trustStats.mode & 0o022) !== 0) {
    fatal('the update trust file must be a protected regular file');
  }
  if (typeof process.geteuid === 'function' && process.geteuid() === 0 && trustStats.uid !== 0) {
    fatal('the update trust file must be owned by root');
  }
  const trustedKeys = readUpdateTrust(config.trustFile);
  if (!trustedKeys.some((key) => key.role === 'release')) fatal('the update trust file has no release key');
  return { config, trustedKeys };
}

function readCurrent(config: ControllerFileConfig, trustedKeys: UpdateTrustedKey[]): RecoveryCurrent {
  const stats = lstat(config.layout.currentLink);
  if (!stats) fatal('the stable current link is missing');
  if (!stats.isSymbolicLink()) fatal('the stable current release path is not a symbolic link');
  const target = fs.realpathSync(config.layout.currentLink);
  const releases = fs.realpathSync(config.layout.releasesDir);
  const relative = path.relative(releases, target);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    fatal('the stable current link is outside the release store');
  }
  const loaded = loadReleaseTree(target, { trustedKeys });
  if (path.basename(target) !== loaded.manifest.releaseId) {
    fatal('the stable current release directory does not match its signed release id');
  }
  return { directory: target, release: loaded };
}

function readJobs(jobsDir: string): { jobs: UpdateJobView[]; problems: string[] } {
  if (!fs.existsSync(jobsDir)) return { jobs: [], problems: [] };
  const jobs: UpdateJobView[] = [];
  const problems: string[] = [];
  for (const file of fs.readdirSync(jobsDir).filter((name) => name.endsWith('.json'))) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(jobsDir, file), 'utf8'));
    } catch {
      problems.push(`${file}: unreadable JSON`);
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      problems.push(`${file}: not an object`);
      continue;
    }
    const job = raw as UpdateJobView;
    if (
      typeof job.id !== 'string' ||
      job.id !== file.slice(0, -'.json'.length) ||
      !JOB_ID.test(job.id) ||
      typeof job.state !== 'string'
    ) {
      problems.push(`${file}: invalid record`);
      continue;
    }
    jobs.push(job);
  }
  jobs.sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? ''));
  return { jobs, problems };
}

function defaultSystemctl(systemctlPath: string): SystemctlRunner {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        systemctlPath,
        ['--no-ask-password', '--no-pager', ...args],
        { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          const status =
            error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? ((error as unknown as { code: number }).code)
              : error
                ? 1
                : 0;
          resolve({ status, stdout: String(stdout), stderr: String(stderr) } satisfies SystemctlResult);
        },
      );
    });
}

function systemctlFor(config: ControllerFileConfig, options: RecoveryOptions): SystemctlRunner {
  return options.runSystemctl ?? defaultSystemctl(config.service.systemctlPath ?? 'systemctl');
}

async function health(
  config: ControllerFileConfig,
  fetchImpl: typeof fetch,
): Promise<RecoveryHealth> {
  const origin = new URL(config.service.healthBaseUrl).origin;
  try {
    const response = await fetchImpl(`${origin}/api/health`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(4_000),
      headers: { accept: 'application/json', 'cache-control': 'no-store' },
    });
    let payload: { ok?: unknown; version?: unknown } = {};
    try {
      payload = (await response.json()) as { ok?: unknown; version?: unknown };
    } catch {
      // A non-JSON health page is simply unhealthy.
    }
    return {
      ok: response.status === 200 && payload.ok === true,
      ...(typeof payload.version === 'string' ? { version: payload.version } : {}),
      status: response.status,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function defaultControllerStatus(socketPath: string): Promise<UpdateControllerStatus | undefined> {
  if (!lstat(socketPath)?.isSocket()) return undefined;
  try {
    return await new UpdateControlClient(socketPath, { timeoutMs: 1500 }).status();
  } catch {
    return undefined;
  }
}

function serviceLabel(result: SystemctlResult): { label: 'active' | 'inactive' | 'unknown'; detail?: string } {
  if (result.status === 0) return { label: 'active' };
  const detail = (result.stderr || result.stdout).trim() || undefined;
  if (result.status === 3) return { label: 'inactive', ...(detail ? { detail } : {}) };
  return { label: 'unknown', ...(detail ? { detail } : {}) };
}

export async function inspectUpdater(options: RecoveryOptions): Promise<RecoveryInspection> {
  const { config, trustedKeys } = readConfigFile(options.configFile);
  const fetchImpl = options.fetchImpl ?? fetch;
  const run = systemctlFor(config, options);
  let current: RecoveryCurrent | undefined;
  let currentError: string | undefined;
  try {
    current = readCurrent(config, trustedKeys);
  } catch (error) {
    currentError = error instanceof Error ? error.message : String(error);
  }
  const healthResult = await health(config, fetchImpl);
  let service: RecoveryInspection['service'] = 'unknown';
  let serviceDetail: string | undefined;
  try {
    const result = await run(['is-active', config.service.unit]);
    const label = serviceLabel(result);
    service = label.label;
    serviceDetail = label.detail;
  } catch (error) {
    serviceDetail = error instanceof Error ? error.message : String(error);
  }
  const jobs = readJobs(config.jobsDir);
  let controller: UpdateControllerStatus | undefined;
  let controllerError: string | undefined;
  try {
    controller = await (options.controllerStatus ?? defaultControllerStatus)(config.socketPath);
  } catch (error) {
    controllerError = error instanceof Error ? error.message : String(error);
  }
  return {
    instance: config.layout.instance,
    configFile: path.resolve(options.configFile),
    ...(current ? { current } : {}),
    ...(currentError ? { currentError } : {}),
    health: healthResult,
    service,
    ...(serviceDetail ? { serviceDetail } : {}),
    gate: fs.existsSync(config.service.gatePath),
    ...(controller ? { controller } : {}),
    ...(controllerError ? { controllerError } : {}),
    jobs: jobs.jobs,
    jobProblems: jobs.problems,
    ...(jobs.jobs.find((job) => job.recoveryRequired === true)
      ? { recoveryJob: jobs.jobs.find((job) => job.recoveryRequired === true)! }
      : {}),
  };
}

function jobPath(jobsDir: string, id: string): string {
  return path.join(jobsDir, `${id}.json`);
}

function atomicWrite(file: string, text: string): void {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, text);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
      fs.rmSync(temporary, { force: true });
    }
  }
}

function operatorName(options: RecoveryOptions): string {
  return options.operator ?? process.env.SUDO_USER ?? process.env.USER ?? 'root';
}

export async function resolveUpdaterRecovery(
  options: RecoveryOptions & { jobId: string; confirm: boolean },
): Promise<RecoveryResolveResult> {
  if (!options.confirm) fatal('refusing to change the installation without --confirm');
  if (!JOB_ID.test(options.jobId)) fatal('the job id is not valid');
  const { config, trustedKeys } = readConfigFile(options.configFile);
  const jobs = readJobs(config.jobsDir);
  const job = jobs.jobs.find((candidate) => candidate.id === options.jobId);
  if (!job) fatal(`job ${options.jobId} was not found`);
  if (job.recoveryRequired !== true) fatal('the job does not require operator recovery');
  if (job.state === 'queued' || job.state === 'running') {
    fatal('the controller has not yet converted this active job to an interrupted job; restart the controller and inspect again');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const run = systemctlFor(config, options);
  const status = await (options.controllerStatus ?? defaultControllerStatus)(config.socketPath);
  if (status?.activeJob) fatal('the update controller is still running a job');
  const current = readCurrent(config, trustedKeys);
  const service = new SystemdServiceControl({
    unit: config.service.unit,
    gatePath: config.service.gatePath,
    healthBaseUrl: config.service.healthBaseUrl,
    ...(config.service.maintenanceUnit ? { maintenanceUnit: config.service.maintenanceUnit } : {}),
    ...(config.service.systemctlPath ? { systemctlPath: config.service.systemctlPath } : {}),
    runSystemctl: run,
    fetchImpl,
    ...(options.healthTimeoutMs === undefined ? {} : { healthTimeoutMs: options.healthTimeoutMs }),
    ...(options.gateTimeoutMs === undefined ? {} : { gateTimeoutMs: options.gateTimeoutMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  });
  const actions: string[] = [];
  const gateWasPresent = fs.existsSync(config.service.gatePath);
  await service.start();
  actions.push(`systemctl start ${config.service.unit}`);
  await service.waitForVersion(current.release.manifest.version);
  actions.push(`verified /api/health version ${current.release.manifest.version}`);
  await service.releaseTraffic();
  actions.push('released the update gate and verified traffic admission');
  const raw = JSON.parse(fs.readFileSync(jobPath(config.jobsDir, job.id), 'utf8')) as Record<string, unknown>;
  raw.recoveryRequired = false;
  raw.recoveredAt = (options.now ?? new Date()).toISOString();
  raw.recoveredBy = operatorName(options);
  raw.message = `Recovered by ${String(raw.recoveredBy)} after operator inspection; current release is ${current.release.manifest.version}.`;
  raw.updatedAt = raw.recoveredAt;
  atomicWrite(jobPath(config.jobsDir, job.id), `${JSON.stringify(raw, null, 2)}\n`);
  actions.push(`marked job ${job.id} as operator-recovered`);
  const controllerService = options.controllerService ?? `${config.layout.instance}-updater.service`;
  const restart = await run(['restart', controllerService]);
  if (restart.status !== 0) {
    fatal(`systemctl restart ${controllerService} failed: ${(restart.stderr || restart.stdout).trim()}`);
  }
  actions.push(`systemctl restart ${controllerService}`);
  const after = await (options.controllerStatus ?? defaultControllerStatus)(config.socketPath);
  return {
    job: { ...job, recoveryRequired: false, recoveredAt: String(raw.recoveredAt), recoveredBy: String(raw.recoveredBy) },
    current,
    gateWasPresent,
    ...(after ? { controllerStatus: after } : {}),
    actions,
  };
}
