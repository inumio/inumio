import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  UpdateLayout,
  InstalledRelease,
  UpdateServiceControl,
  SnapshotReference,
  ReleaseStepInput,
} from './transaction.js';
import type { UpdateTrustedKey } from '../shared/updater.js';
import { loadReleaseTree } from './release.js';
import { installReleaseTree } from './install-release.js';
import { compareSemver } from '../server/version.js';
import {
  createSnapshot,
  restoreSnapshot,
  verifySnapshot,
  type SnapshotManifest,
  type RestoreTargets,
} from './snapshot.js';

export type RollbackStage =
  | 'validate'
  | 'hold-traffic'
  | 'stop'
  | 'safety-snapshot'
  | 'restore'
  | 'switch'
  | 'start'
  | 'health'
  | 'admit'
  | 'rollback'
  | 'complete';

export interface RollbackInput {
  jobId: string;
  snapshotJobId: string;
  snapshotDirectory: string;
  expectedSnapshotManifestSha256: string;
  snapshotsDir: string;
  /** A verified release tree to install when the restore point's release was pruned. */
  release?: ReleaseStepInput;
}

export interface RollbackSuccess {
  ok: true;
  fromVersion: string;
  fromReleaseId: string;
  toVersion: string;
  toReleaseId: string;
  safetySnapshot: SnapshotReference;
  restoredSnapshot: SnapshotReference;
}

export interface RollbackFailure {
  ok: false;
  stage: RollbackStage;
  message: string;
  /** The pre-rollback version is serving again. */
  restoredCurrent: boolean;
  /** The installation must be inspected before any further work. */
  recoveryRequired: boolean;
  rollbackError?: string;
  safetySnapshot?: SnapshotReference;
}

export type RollbackOutcome = RollbackSuccess | RollbackFailure;

export interface RollbackTransactionOptions {
  layout: UpdateLayout;
  trustedKeys: UpdateTrustedKey[];
  service: UpdateServiceControl;
  onStage?: (stage: RollbackStage, detail?: string) => void;
}

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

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

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasCurrentLink(unitText: string, currentLink: string): boolean {
  return unitText.split(/\r?\n/).some((line) => line.includes(currentLink));
}

function snapshotTargets(manifest: SnapshotManifest, layout: UpdateLayout): RestoreTargets {
  const directories: Record<string, string> = {};
  for (const directory of manifest.directories) {
    if (directory.name === 'uploads') directories.uploads = layout.uploadsDir;
    else throw new Error('the snapshot contains an unknown directory source');
  }
  const files: Record<string, string> = {};
  for (const file of manifest.files) {
    if (file.name === 'environment') files.environment = layout.environmentFile;
    else if (file.name === 'service-unit') files['service-unit'] = layout.serviceUnitFile;
    else if (file.name === 'ai-environment' && layout.aiEnvironmentFile) {
      files['ai-environment'] = layout.aiEnvironmentFile;
    } else {
      throw new Error('the snapshot contains an unknown file source');
    }
  }
  return { databasePath: layout.databasePath, directories, files };
}

function currentRelease(layout: UpdateLayout, trustedKeys: UpdateTrustedKey[]): InstalledRelease {
  const linkStats = lstat(layout.currentLink);
  if (!linkStats || !linkStats.isSymbolicLink()) {
    throw new Error('the managed current-release link is missing or not a symbolic link');
  }
  const target = path.resolve(path.dirname(layout.currentLink), fs.readlinkSync(layout.currentLink));
  const targetStats = lstat(target);
  if (!targetStats || !targetStats.isDirectory() || targetStats.isSymbolicLink()) {
    throw new Error('the current release does not point to a release directory');
  }
  if (!inside(layout.releasesDir, target) || target === layout.releasesDir) {
    throw new Error('the current release points outside the managed releases directory');
  }
  const loaded = loadReleaseTree(target, { trustedKeys });
  if (path.basename(target) !== loaded.manifest.releaseId) {
    throw new Error('the current release directory does not match its signed release id');
  }
  return { appDir: target, manifest: loaded.manifest, manifestSha256: loaded.manifestSha256 };
}

function switchCurrent(layout: UpdateLayout, targetDir: string, expectedOld?: string): void {
  const stats = lstat(layout.currentLink);
  if (stats && !stats.isSymbolicLink()) {
    throw new Error('the current-release path is not a symbolic link');
  }
  if (expectedOld !== undefined) {
    if (!stats) throw new Error('the current-release link disappeared');
    const actual = path.resolve(path.dirname(layout.currentLink), fs.readlinkSync(layout.currentLink));
    if (actual !== expectedOld) throw new Error('the current release changed while it was being restored');
  }
  const targetStats = lstat(targetDir);
  if (!targetStats || !targetStats.isDirectory() || targetStats.isSymbolicLink()) {
    throw new Error('the target release is not a directory');
  }
  const temporary = path.join(
    path.dirname(layout.currentLink),
    `.${path.basename(layout.currentLink)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  fs.symlinkSync(targetDir, temporary);
  try {
    fs.renameSync(temporary, layout.currentLink);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
  fsyncDirectory(path.dirname(layout.currentLink));
}

function validateLayout(layout: UpdateLayout): void {
  const directory = (label: string, value: string): void => {
    const stats = lstat(value);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`${label} is not a directory`);
    }
  };
  const file = (label: string, value: string): void => {
    const stats = lstat(value);
    if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
      throw new Error(`${label} is not a regular file`);
    }
  };
  directory('the releases directory', layout.releasesDir);
  directory('the uploads directory', layout.uploadsDir);
  file('the database', layout.databasePath);
  file('the environment file', layout.environmentFile);
  file('the service unit', layout.serviceUnitFile);
  if (layout.aiEnvironmentFile && lstat(layout.aiEnvironmentFile)) {
    file('the AI environment file', layout.aiEnvironmentFile);
  }
  const unit = fs.readFileSync(layout.serviceUnitFile, 'utf8');
  if (!hasCurrentLink(unit, layout.currentLink)) {
    throw new Error('the managed service unit does not use the current-release link');
  }
}

/**
 * Restore the state captured before a completed direct update. The current version and
 * data are snapshotted first, so a failed restore can return to the state that existed
 * before the administrator asked to roll back. The source snapshot is pinned by the
 * digest recorded with its update job; the old release is reverified and its directory
 * must still live under the managed releases store.
 *
 * Only a snapshot whose recorded target is the current release is accepted. This makes
 * rollback a stepwise undo of the latest applied update, rather than an arbitrary jump
 * across history that could silently discard later changes. A retained
 * `manual-rollback-safety` snapshot can also be reinstated: it is the data and release
 * captured immediately before an earlier rollback, so its from/to fields point from the
 * restored version back to the version that rollback replaced. That reinstatement is a
 * separate deliberate action and records another safety snapshot.
 */
export class RollbackTransaction {
  private readonly layout: UpdateLayout;
  private readonly trustedKeys: UpdateTrustedKey[];
  private readonly service: UpdateServiceControl;
  private readonly onStage: ((stage: RollbackStage, detail?: string) => void) | undefined;

  constructor(options: RollbackTransactionOptions) {
    this.layout = {
      instance: options.layout.instance,
      currentLink: path.resolve(options.layout.currentLink),
      releasesDir: path.resolve(options.layout.releasesDir),
      databasePath: path.resolve(options.layout.databasePath),
      uploadsDir: path.resolve(options.layout.uploadsDir),
      environmentFile: path.resolve(options.layout.environmentFile),
      serviceUnitFile: path.resolve(options.layout.serviceUnitFile),
      ...(options.layout.aiEnvironmentFile
        ? { aiEnvironmentFile: path.resolve(options.layout.aiEnvironmentFile) }
        : {}),
    };
    this.trustedKeys = options.trustedKeys;
    this.service = options.service;
    this.onStage = options.onStage;
  }

  private stage(stage: RollbackStage, detail?: string): void {
    try {
      this.onStage?.(stage, detail);
    } catch {
      // A status observer must never be able to abort or change a restore.
    }
  }

  private failure(
    stage: RollbackStage,
    text: string,
    extra: {
      restoredCurrent: boolean;
      recoveryRequired: boolean;
      rollbackError?: string;
      safetySnapshot?: SnapshotReference;
    },
  ): RollbackFailure {
    return {
      ok: false,
      stage,
      message: text,
      restoredCurrent: extra.restoredCurrent,
      recoveryRequired: extra.recoveryRequired,
      ...(extra.rollbackError ? { rollbackError: extra.rollbackError } : {}),
      ...(extra.safetySnapshot ? { safetySnapshot: extra.safetySnapshot } : {}),
    };
  }

  async apply(input: RollbackInput): Promise<RollbackOutcome> {
    let source: SnapshotManifest;
    let current: InstalledRelease;
    let previous: InstalledRelease;
    try {
      this.stage('validate');
      if (!JOB_ID.test(input.jobId) || !JOB_ID.test(input.snapshotJobId)) {
        throw new Error('the rollback job id is invalid');
      }
      const snapshotsDirectory = path.resolve(input.snapshotsDir);
      if (!path.isAbsolute(input.snapshotsDir)) throw new Error('the snapshot directory must be absolute');
      const safetyDirectory = path.join(snapshotsDirectory, input.jobId);
      if (lstat(safetyDirectory)) throw new Error('a safety snapshot for this rollback already exists');
      for (const protectedPath of [
        this.layout.releasesDir,
        this.layout.databasePath,
        this.layout.uploadsDir,
        this.layout.environmentFile,
        this.layout.serviceUnitFile,
        ...(this.layout.aiEnvironmentFile ? [this.layout.aiEnvironmentFile] : []),
      ]) {
        if (inside(protectedPath, snapshotsDirectory) || inside(snapshotsDirectory, protectedPath)) {
          throw new Error('the snapshot directory overlaps the installation');
        }
      }
      validateLayout(this.layout);
      current = currentRelease(this.layout, this.trustedKeys);
      source = verifySnapshot(input.snapshotDirectory, {
        expectedManifestSha256: input.expectedSnapshotManifestSha256,
      });
      if (source.id !== input.snapshotJobId) {
        throw new Error('the restore point id does not match its recorded job');
      }
      const context = source.context;
      if (
        (context.kind !== 'update' && context.kind !== 'manual-rollback-safety') ||
        typeof context.fromVersion !== 'string' ||
        typeof context.fromReleaseId !== 'string' ||
        typeof context.fromAppDir !== 'string' ||
        typeof context.toVersion !== 'string' ||
        typeof context.toReleaseId !== 'string'
      ) {
        throw new Error('the restore point is not a completed update snapshot');
      }
      if (
        current.manifest.releaseId !== context.toReleaseId ||
        current.manifest.version !== context.toVersion
      ) {
        throw new Error('this restore point does not match the current release; restore newer points first');
      }
      const oldDir = path.resolve(context.fromAppDir);
      if (!path.isAbsolute(context.fromAppDir) || !inside(this.layout.releasesDir, oldDir) || oldDir === this.layout.releasesDir) {
        throw new Error('the restore point names a release outside the managed releases directory');
      }
      if (path.basename(oldDir) !== context.fromReleaseId) {
        throw new Error('the restore point release directory does not match its release id');
      }
      let oldStats = lstat(oldDir);
      if (!oldStats) {
        if (!input.release) throw new Error('the previous release directory is not available');
        const prepared = loadReleaseTree(input.release.treeRoot, { trustedKeys: this.trustedKeys });
        if (prepared.manifestSha256 !== input.release.expectedManifestSha256) {
          throw new Error('the prepared restore release changed since it was planned');
        }
        if (
          prepared.manifest.releaseId !== context.fromReleaseId ||
          prepared.manifest.version !== context.fromVersion
        ) {
          throw new Error('the prepared restore release does not match the restore point');
        }
        if (prepared.manifest.channel !== current.manifest.channel) {
          throw new Error('the restore release belongs to another release channel');
        }
        const installed = installReleaseTree(input.release.treeRoot, {
          releasesDir: this.layout.releasesDir,
          trustedKeys: this.trustedKeys,
          expectedManifestSha256: input.release.expectedManifestSha256,
        });
        if (path.resolve(installed.releaseDir) !== oldDir) {
          throw new Error('the prepared restore release does not target the restore point release directory');
        }
        oldStats = lstat(oldDir);
      }
      if (!oldStats || !oldStats.isDirectory() || oldStats.isSymbolicLink()) {
        throw new Error('the previous release directory is not available');
      }
      const loaded = loadReleaseTree(oldDir, { trustedKeys: this.trustedKeys });
      if (
        loaded.manifest.releaseId !== context.fromReleaseId ||
        loaded.manifest.version !== context.fromVersion
      ) {
        throw new Error('the previous release no longer matches the signed restore point');
      }
      if (oldDir === current.appDir) throw new Error('the previous release is already current');
      if (
        context.kind === 'update' &&
        compareSemver(loaded.manifest.version, current.manifest.version) >= 0
      ) {
        throw new Error('the restore point does not name an older version');
      }
      if (loaded.manifest.channel !== current.manifest.channel) {
        throw new Error('the restore point belongs to another release channel');
      }
      previous = { appDir: oldDir, manifest: loaded.manifest, manifestSha256: loaded.manifestSha256 };
    } catch (error) {
      return this.failure('validate', message(error), {
        restoredCurrent: true,
        recoveryRequired: false,
      });
    }

    let gateHeld = false;
    try {
      this.stage('hold-traffic');
      await this.service.holdTraffic();
      gateHeld = true;
    } catch (error) {
      return this.failure('hold-traffic', message(error), {
        restoredCurrent: true,
        recoveryRequired: false,
      });
    }

    try {
      this.stage('stop');
      await this.service.stop();
    } catch (error) {
      try {
        await this.service.start();
        await this.service.waitForVersion(current.manifest.version);
        if (gateHeld) {
          await this.service.releaseTraffic();
          gateHeld = false;
        }
        return this.failure('stop', message(error), {
          restoredCurrent: true,
          recoveryRequired: false,
        });
      } catch (rollbackError) {
        return this.failure('stop', message(error), {
          restoredCurrent: false,
          recoveryRequired: true,
          rollbackError: message(rollbackError),
        });
      }
    }

    let safety: SnapshotReference;
    try {
      this.stage('safety-snapshot');
      const capturedFiles = [
        { name: 'environment', path: this.layout.environmentFile },
        { name: 'service-unit', path: this.layout.serviceUnitFile },
        ...(this.layout.aiEnvironmentFile && lstat(this.layout.aiEnvironmentFile)
          ? [{ name: 'ai-environment', path: this.layout.aiEnvironmentFile }]
          : []),
      ];
      const created = await createSnapshot({
        destination: path.join(path.resolve(input.snapshotsDir), input.jobId),
        id: input.jobId,
        context: {
          kind: 'manual-rollback-safety',
          jobId: input.jobId,
          fromVersion: current.manifest.version,
          fromReleaseId: current.manifest.releaseId,
          fromAppDir: current.appDir,
          toVersion: previous.manifest.version,
          toReleaseId: previous.manifest.releaseId,
          toAppDir: previous.appDir,
          sourceSnapshotJobId: input.snapshotJobId,
        },
        databasePath: this.layout.databasePath,
        directories: [{ name: 'uploads', path: this.layout.uploadsDir }],
        files: capturedFiles,
      });
      safety = {
        id: input.jobId,
        directory: path.join(path.resolve(input.snapshotsDir), input.jobId),
        manifestSha256: created.manifestSha256,
      };
    } catch (error) {
      try {
        await this.service.start();
        await this.service.waitForVersion(current.manifest.version);
        if (gateHeld) await this.service.releaseTraffic();
        return this.failure('safety-snapshot', message(error), {
          restoredCurrent: true,
          recoveryRequired: false,
        });
      } catch (rollbackError) {
        return this.failure('safety-snapshot', message(error), {
          restoredCurrent: false,
          recoveryRequired: true,
          rollbackError: message(rollbackError),
        });
      }
    }

    const restoreCurrent = async (): Promise<string | undefined> => {
      try {
        await this.service.stop();
        const safetyManifest = verifySnapshot(safety.directory, {
          expectedManifestSha256: safety.manifestSha256,
        });
        if (
          this.layout.aiEnvironmentFile &&
          !safetyManifest.files.some((file) => file.name === 'ai-environment') &&
          lstat(this.layout.aiEnvironmentFile)
        ) {
          fs.rmSync(this.layout.aiEnvironmentFile, { force: true });
        }
        restoreSnapshot(safety.directory, snapshotTargets(safetyManifest, this.layout));
        const link = lstat(this.layout.currentLink);
        const actual = link?.isSymbolicLink()
          ? path.resolve(path.dirname(this.layout.currentLink), fs.readlinkSync(this.layout.currentLink))
          : undefined;
        if (actual !== current.appDir) switchCurrent(this.layout, current.appDir);
        await this.service.start();
        await this.service.waitForVersion(current.manifest.version);
        if (gateHeld) {
          await this.service.releaseTraffic();
          gateHeld = false;
        }
        return undefined;
      } catch (error) {
        return message(error);
      }
    };

    try {
      this.stage('restore');
      if (
        this.layout.aiEnvironmentFile &&
        !source.files.some((file) => file.name === 'ai-environment') &&
        lstat(this.layout.aiEnvironmentFile)
      ) {
        fs.rmSync(this.layout.aiEnvironmentFile, { force: true });
      }
      restoreSnapshot(input.snapshotDirectory, snapshotTargets(source, this.layout));
    } catch (error) {
      this.stage('rollback');
      const rollbackError = await restoreCurrent();
      return this.failure('restore', message(error), {
        restoredCurrent: rollbackError === undefined,
        recoveryRequired: rollbackError !== undefined,
        ...(rollbackError ? { rollbackError } : {}),
        safetySnapshot: safety,
      });
    }

    try {
      this.stage('switch');
      switchCurrent(this.layout, previous.appDir, current.appDir);
    } catch (error) {
      this.stage('rollback');
      const rollbackError = await restoreCurrent();
      return this.failure('switch', message(error), {
        restoredCurrent: rollbackError === undefined,
        recoveryRequired: rollbackError !== undefined,
        ...(rollbackError ? { rollbackError } : {}),
        safetySnapshot: safety,
      });
    }

    try {
      this.stage('start');
      await this.service.start();
    } catch (error) {
      this.stage('rollback');
      const rollbackError = await restoreCurrent();
      return this.failure('start', message(error), {
        restoredCurrent: rollbackError === undefined,
        recoveryRequired: rollbackError !== undefined,
        ...(rollbackError ? { rollbackError } : {}),
        safetySnapshot: safety,
      });
    }

    try {
      this.stage('health');
      await this.service.waitForVersion(previous.manifest.version);
    } catch (error) {
      this.stage('rollback');
      const rollbackError = await restoreCurrent();
      return this.failure('health', message(error), {
        restoredCurrent: rollbackError === undefined,
        recoveryRequired: rollbackError !== undefined,
        ...(rollbackError ? { rollbackError } : {}),
        safetySnapshot: safety,
      });
    }

    this.stage('admit');
    try {
      await this.service.releaseTraffic();
      gateHeld = false;
    } catch (error) {
      return this.failure('admit', message(error), {
        restoredCurrent: false,
        recoveryRequired: true,
        safetySnapshot: safety,
      });
    }

    this.stage('complete');
    return {
      ok: true,
      fromVersion: current.manifest.version,
      fromReleaseId: current.manifest.releaseId,
      toVersion: previous.manifest.version,
      toReleaseId: previous.manifest.releaseId,
      safetySnapshot: safety,
      restoredSnapshot: {
        id: input.snapshotJobId,
        directory: path.resolve(input.snapshotDirectory),
        manifestSha256: input.expectedSnapshotManifestSha256,
      },
    };
  }
}
