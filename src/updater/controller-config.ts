import fs from 'node:fs';
import path from 'node:path';
import type { UpdateTrustedKey } from '../shared/updater.js';
import { readUpdateTrust } from './trust.js';
import { SpawnMigrationCommands } from './migration-adapter.js';
import { SystemdServiceControl } from './service-control.js';
import { UpdateController } from './controller.js';
import { UpdateTransaction, type UpdateLayout } from './transaction.js';
import { RollbackTransaction } from './rollback.js';

export interface ControllerFileConfig {
  formatVersion: 1;
  socketPath: string;
  stagingDir: string;
  jobsDir: string;
  snapshotsDir: string;
  /** How long failed/unreferenced prepared trees may remain (defaults to 24 hours). */
  stagingTtlMs?: number;
  /** Restore-point/job retention overrides; the controller supplies the defaults. */
  retention?: {
    snapshotKeepLatest?: number;
    /** Optional maximum age for retained update restore points. */
    snapshotMaxAgeMs?: number;
    jobHistoryMs?: number;
  };
  trustFile: string;
  layout: UpdateLayout;
  service: {
    unit: string;
    gatePath: string;
    healthBaseUrl: string;
    serviceUid: number;
    serviceGid: number;
    maintenanceUnit?: string;
    systemctlPath?: string;
    setprivPath?: string;
  };
}

export interface LoadedControllerConfig {
  config: ControllerFileConfig;
  trustedKeys: UpdateTrustedKey[];
  controller: UpdateController;
}

function absolute(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || !path.isAbsolute(value) || value.includes('\0')) {
    throw new Error(`${label} must be an absolute path`);
  }
  return path.resolve(value);
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function uid(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return value;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function parseControllerConfig(raw: unknown): ControllerFileConfig {
  const root = record(raw, 'the controller configuration');
  if (root.formatVersion !== 1) throw new Error('the controller configuration format is not supported');
  const layoutRaw = record(root.layout, 'controller layout');
  const service = record(root.service, 'controller service');
  const layout: UpdateLayout = {
    instance: text(layoutRaw.instance, 'layout instance'),
    currentLink: absolute(layoutRaw.currentLink, 'current link'),
    releasesDir: absolute(layoutRaw.releasesDir, 'releases directory'),
    databasePath: absolute(layoutRaw.databasePath, 'database path'),
    uploadsDir: absolute(layoutRaw.uploadsDir, 'uploads directory'),
    environmentFile: absolute(layoutRaw.environmentFile, 'environment file'),
    serviceUnitFile: absolute(layoutRaw.serviceUnitFile, 'service unit file'),
    ...(layoutRaw.aiEnvironmentFile === undefined
      ? {}
      : { aiEnvironmentFile: absolute(layoutRaw.aiEnvironmentFile, 'AI environment file') }),
  };
  let stagingTtlMs: number | undefined;
  if (root.stagingTtlMs !== undefined) {
    if (
      typeof root.stagingTtlMs !== 'number' ||
      !Number.isInteger(root.stagingTtlMs) ||
      root.stagingTtlMs < 0
    ) {
      throw new Error('controller stagingTtlMs must be a non-negative integer');
    }
    stagingTtlMs = root.stagingTtlMs;
  }
  let retention: ControllerFileConfig['retention'];
  if (root.retention !== undefined) {
    const raw = record(root.retention, 'controller retention');
    const positive = (value: unknown, label: string): number => {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new Error(`${label} must be a non-negative integer`);
      }
      return value;
    };
    const snapshotKeepLatest =
      raw.snapshotKeepLatest === undefined
        ? undefined
        : positive(raw.snapshotKeepLatest, 'retention snapshotKeepLatest');
    if (snapshotKeepLatest !== undefined && snapshotKeepLatest < 1) {
      throw new Error('retention snapshotKeepLatest must be a positive integer');
    }
    const snapshotMaxAgeMs =
      raw.snapshotMaxAgeMs === undefined ? undefined : positive(raw.snapshotMaxAgeMs, 'retention snapshotMaxAgeMs');
    const jobHistoryMs =
      raw.jobHistoryMs === undefined ? undefined : positive(raw.jobHistoryMs, 'retention jobHistoryMs');
    retention = {
      ...(snapshotKeepLatest === undefined ? {} : { snapshotKeepLatest }),
      ...(snapshotMaxAgeMs === undefined ? {} : { snapshotMaxAgeMs }),
      ...(jobHistoryMs === undefined ? {} : { jobHistoryMs }),
    };
  }
  const serviceUid = uid(service.serviceUid, 'service uid');
  const serviceGid = uid(service.serviceGid, 'service gid');
  if (serviceUid === 0) throw new Error('the controller must not run migrations as root');
  if (serviceGid === 0) throw new Error('the application service group must not be root');
  return {
    formatVersion: 1,
    socketPath: absolute(root.socketPath, 'socket path'),
    stagingDir: absolute(root.stagingDir, 'staging directory'),
    jobsDir: absolute(root.jobsDir, 'jobs directory'),
    snapshotsDir: absolute(root.snapshotsDir, 'snapshots directory'),
    ...(stagingTtlMs === undefined ? {} : { stagingTtlMs }),
    ...(retention === undefined ? {} : { retention }),
    trustFile: absolute(root.trustFile, 'trust file'),
    layout,
    service: {
      unit: text(service.unit, 'service unit'),
      gatePath: absolute(service.gatePath, 'gate path'),
      healthBaseUrl: text(service.healthBaseUrl, 'health URL'),
      serviceUid,
      serviceGid,
      ...(service.maintenanceUnit === undefined
        ? {}
        : { maintenanceUnit: text(service.maintenanceUnit, 'maintenance unit') }),
      ...(service.systemctlPath === undefined
        ? {}
        : { systemctlPath: absolute(service.systemctlPath, 'systemctl path') }),
      ...(service.setprivPath === undefined
        ? {}
        : { setprivPath: absolute(service.setprivPath, 'setpriv path') }),
    },
  };
}

/**
 * Build the root controller from a root-owned JSON configuration. The config names only
 * absolute installation paths, the trust file, and service account ids; it contains no
 * private key. The trust file is read at controller start, so a rotation requires a
 * controller restart.
 */
export function loadControllerConfig(file: string): LoadedControllerConfig {
  const configPath = path.resolve(file);
  const stats = fs.lstatSync(configPath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 64 * 1024) {
    throw new Error('the controller configuration must be a small regular file');
  }
  if ((stats.mode & 0o022) !== 0) {
    throw new Error('the controller configuration must not be writable by group or other');
  }
  if (typeof process.geteuid === 'function' && process.geteuid() === 0 && stats.uid !== 0) {
    throw new Error('the controller configuration must be owned by root');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    throw new Error('the controller configuration is not valid JSON');
  }
  const config = parseControllerConfig(raw);
  const trustStats = fs.lstatSync(config.trustFile);
  if (!trustStats.isFile() || trustStats.isSymbolicLink() || (trustStats.mode & 0o022) !== 0) {
    throw new Error('the update trust file must be a protected regular file');
  }
  if (typeof process.geteuid === 'function' && process.geteuid() === 0 && trustStats.uid !== 0) {
    throw new Error('the update trust file must be owned by root');
  }
  const trustedKeys = readUpdateTrust(config.trustFile);
  if (!trustedKeys.some((key) => key.role === 'release')) {
    throw new Error('the update trust file has no release key');
  }
  const control = new SystemdServiceControl({
    unit: config.service.unit,
    gatePath: config.service.gatePath,
    healthBaseUrl: config.service.healthBaseUrl,
    ...(config.service.maintenanceUnit ? { maintenanceUnit: config.service.maintenanceUnit } : {}),
    ...(config.service.systemctlPath ? { systemctlPath: config.service.systemctlPath } : {}),
  });
  const migrations = new SpawnMigrationCommands({
    serviceUid: config.service.serviceUid,
    serviceGid: config.service.serviceGid,
    ...(config.service.setprivPath ? { setprivPath: config.service.setprivPath } : {}),
  });
  const controller = new UpdateController({
    socketPath: config.socketPath,
    stagingDir: config.stagingDir,
    jobsDir: config.jobsDir,
    snapshotsDir: config.snapshotsDir,
    releasesDir: config.layout.releasesDir,
    currentLink: config.layout.currentLink,
    serviceGid: config.service.serviceGid,
    ...(config.stagingTtlMs === undefined ? {} : { stagingTtlMs: config.stagingTtlMs }),
    ...(config.retention === undefined ? {} : { retention: config.retention }),
    runUpdate: (input, onStage) =>
      new UpdateTransaction({
        layout: config.layout,
        trustedKeys,
        service: control,
        migrations,
        onStage,
      }).apply(input),
    runRollback: (input, onStage) =>
      new RollbackTransaction({
        layout: config.layout,
        trustedKeys,
        service: control,
        onStage,
      }).apply(input),
  });
  return { config, trustedKeys, controller };
}
