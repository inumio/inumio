import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareSemver } from '../server/version.js';
import type { UpdateTrustedKey } from '../shared/updater.js';
import { installReleaseTree } from './install-release.js';
import {
  loadReleaseTree,
  type ReleaseManifest,
} from './release.js';
import { createSnapshot, restoreSnapshot } from './snapshot.js';

export interface UpdateLayout {
  instance: string;
  /** Stable symlink read by the service unit at every start. */
  currentLink: string;
  releasesDir: string;
  databasePath: string;
  uploadsDir: string;
  environmentFile: string;
  serviceUnitFile: string;
  aiEnvironmentFile?: string;
}

export interface InstalledRelease {
  appDir: string;
  manifest: ReleaseManifest;
  manifestSha256: string;
}

export interface UpdateServiceControl {
  /** Stop admitting user traffic before the application is stopped. */
  holdTraffic(): Promise<void>;
  stop(): Promise<void>;
  start(): Promise<void>;
  /** Probe the application until it reports this exact version. */
  waitForVersion(version: string): Promise<void>;
  /** Admit traffic again after the expected version is healthy. */
  releaseTraffic(): Promise<void>;
  /** Optional service-adapter requirements the installed release must satisfy. */
  validateRelease?(release: InstalledRelease): Promise<void> | void;
}

export interface UpdateMigrationCommands {
  preflight(dbPath: string, target: InstalledRelease): Promise<{ pending: number[] }>;
  migrate(dbPath: string, target: InstalledRelease): Promise<{ applied: number[] }>;
  verify(dbPath: string, target: InstalledRelease): Promise<void>;
}

export type UpdateStage =
  | 'validate'
  | 'install'
  | 'preflight'
  | 'hold-traffic'
  | 'stop'
  | 'snapshot'
  | 'migrate'
  | 'switch'
  | 'start'
  | 'health'
  | 'admit'
  | 'rollback'
  | 'complete';

export interface ReleaseStepInput {
  treeRoot: string;
  expectedManifestSha256: string;
}

export interface ApplyReleaseInput {
  treeRoot: string;
  expectedManifestSha256: string;
  jobId: string;
  snapshotsDir: string;
  /**
   * Ordered signed bridge releases installed and migrated before the final target.
   * The final target's manifest must declare a direct path from the last intermediate
   * (or from the installed release when this is absent). The chain runs while traffic
   * is held and the pre-update snapshot remains the single rollback restoration point.
   */
  intermediate?: ReleaseStepInput[];
}

export interface SnapshotReference {
  id: string;
  directory: string;
  manifestSha256: string;
}

export interface ApplyReleaseSuccess {
  ok: true;
  fromVersion: string;
  toVersion: string;
  fromReleaseId: string;
  toReleaseId: string;
  snapshot: SnapshotReference;
}

export interface ApplyReleaseFailure {
  ok: false;
  stage: UpdateStage;
  message: string;
  rolledBack: boolean;
  rollbackError?: string;
  snapshot?: SnapshotReference;
}

export type ApplyReleaseOutcome = ApplyReleaseSuccess | ApplyReleaseFailure;

export interface UpdateTransactionOptions {
  layout: UpdateLayout;
  trustedKeys: UpdateTrustedKey[];
  service: UpdateServiceControl;
  migrations: UpdateMigrationCommands;
  onStage?: (stage: UpdateStage, detail?: string) => void;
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
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, 'r');
    fs.fsyncSync(descriptor);
  } catch {
    // Not every filesystem supports syncing a directory.
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasCurrentLink(unitText: string, currentLink: string): boolean {
  return unitText.split(/\r?\n/).some((line) => line.includes(currentLink));
}

/**
 * The update transaction. It is deliberately independent of systemd and privileges: the
 * service adapter owns stopping, the admission gate and health checks, and the migration
 * adapter executes the new release's runner as the application account. This class owns
 * ordering, the authoritative snapshot and the automatic pre-admission rollback.
 */
export class UpdateTransaction {
  private readonly layout: UpdateLayout;
  private readonly trustedKeys: UpdateTrustedKey[];
  private readonly service: UpdateServiceControl;
  private readonly migrations: UpdateMigrationCommands;
  private readonly onStage: ((stage: UpdateStage, detail?: string) => void) | undefined;

  constructor(options: UpdateTransactionOptions) {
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
    this.migrations = options.migrations;
    this.onStage = options.onStage;
  }

  private stage(stage: UpdateStage, detail?: string): void {
    try {
      this.onStage?.(stage, detail);
    } catch {
      // A status observer must never be able to abort or change a data transaction.
    }
  }

  private failure(
    stage: UpdateStage,
    text: string,
    extra: { rolledBack?: boolean; rollbackError?: string; snapshot?: SnapshotReference } = {},
  ): ApplyReleaseFailure {
    return {
      ok: false,
      stage,
      message: text,
      rolledBack: extra.rolledBack ?? false,
      ...(extra.rollbackError ? { rollbackError: extra.rollbackError } : {}),
      ...(extra.snapshot ? { snapshot: extra.snapshot } : {}),
    };
  }

  private currentRelease(): InstalledRelease {
    const linkStats = lstat(this.layout.currentLink);
    if (!linkStats || !linkStats.isSymbolicLink()) {
      throw new Error('the managed current-release link is missing or not a symbolic link');
    }
    const target = path.resolve(path.dirname(this.layout.currentLink), fs.readlinkSync(this.layout.currentLink));
    const targetStats = lstat(target);
    if (!targetStats || !targetStats.isDirectory() || targetStats.isSymbolicLink()) {
      throw new Error('the current release does not point to a release directory');
    }
    if (!inside(this.layout.releasesDir, target) || target === this.layout.releasesDir) {
      throw new Error('the current release points outside the managed releases directory');
    }
    const loaded = loadReleaseTree(target, { trustedKeys: this.trustedKeys });
    if (path.basename(target) !== loaded.manifest.releaseId) {
      throw new Error('the current release directory does not match its signed release id');
    }
    return { appDir: target, manifest: loaded.manifest, manifestSha256: loaded.manifestSha256 };
  }

  private async switchCurrent(targetDir: string, expectedOld?: string): Promise<void> {
    const stats = lstat(this.layout.currentLink);
    if (stats && !stats.isSymbolicLink()) {
      throw new Error('the current-release path is not a symbolic link');
    }
    if (expectedOld !== undefined) {
      if (!stats) throw new Error('the current-release link disappeared');
      const actual = path.resolve(path.dirname(this.layout.currentLink), fs.readlinkSync(this.layout.currentLink));
      if (actual !== expectedOld) throw new Error('the current release changed during the update');
    }
    const targetStats = lstat(targetDir);
    if (!targetStats || !targetStats.isDirectory() || targetStats.isSymbolicLink()) {
      throw new Error('the target release is not a directory');
    }
    const temporary = path.join(
      path.dirname(this.layout.currentLink),
      `.${path.basename(this.layout.currentLink)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
    );
    fs.symlinkSync(targetDir, temporary);
    try {
      fs.renameSync(temporary, this.layout.currentLink);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
    fsyncDirectory(path.dirname(this.layout.currentLink));
  }

  private validateLayout(): void {
    const directory = (label: string, value: string): void => {
      if (!lstat(value)?.isDirectory()) throw new Error(`${label} is not a directory`);
      if (lstat(value)?.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`);
    };
    const file = (label: string, value: string): void => {
      const stats = lstat(value);
      if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
        throw new Error(`${label} is not a regular file`);
      }
    };
    directory('the releases directory', this.layout.releasesDir);
    directory('the uploads directory', this.layout.uploadsDir);
    file('the database', this.layout.databasePath);
    file('the environment file', this.layout.environmentFile);
    file('the service unit', this.layout.serviceUnitFile);
    if (this.layout.aiEnvironmentFile && lstat(this.layout.aiEnvironmentFile)) {
      file('the AI environment file', this.layout.aiEnvironmentFile);
    }
    const unit = fs.readFileSync(this.layout.serviceUnitFile, 'utf8');
    if (!hasCurrentLink(unit, this.layout.currentLink)) {
      throw new Error('the managed service unit does not use the current-release link');
    }
  }

  private snapshotFiles(): Array<{ name: string; path: string }> {
    const files = [
      { name: 'environment', path: this.layout.environmentFile },
      { name: 'service-unit', path: this.layout.serviceUnitFile },
    ];
    if (this.layout.aiEnvironmentFile && lstat(this.layout.aiEnvironmentFile)) {
      files.push({ name: 'ai-environment', path: this.layout.aiEnvironmentFile });
    }
    return files;
  }

  private restoreTargets(snapshotDirectory: string): {
    databasePath: string;
    directories: Record<string, string>;
    files: Record<string, string>;
  } {
    const manifestPath = path.join(snapshotDirectory, 'manifest.json');
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      directories?: Array<{ name?: unknown }>;
      files?: Array<{ name?: unknown }>;
    };
    const fileTargets: Record<string, string> = {};
    for (const file of parsed.files ?? []) {
      if (file.name === 'environment') fileTargets.environment = this.layout.environmentFile;
      else if (file.name === 'service-unit') fileTargets['service-unit'] = this.layout.serviceUnitFile;
      else if (file.name === 'ai-environment' && this.layout.aiEnvironmentFile) {
        fileTargets['ai-environment'] = this.layout.aiEnvironmentFile;
      } else {
        throw new Error('the snapshot contains an unknown file source');
      }
    }
    const directoryTargets: Record<string, string> = {};
    for (const directory of parsed.directories ?? []) {
      if (directory.name === 'uploads') directoryTargets.uploads = this.layout.uploadsDir;
      else throw new Error('the snapshot contains an unknown directory source');
    }
    return {
      databasePath: this.layout.databasePath,
      directories: directoryTargets,
      files: fileTargets,
    };
  }

  /**
   * Run one update. Every failure before traffic admission attempts to restore the old
   * version. A failure at `admit` is not rolled back automatically because the gate may
   * already have opened and user data may be arriving.
   */
  async apply(input: ApplyReleaseInput): Promise<ApplyReleaseOutcome> {
    let current: InstalledRelease;
    let target: InstalledRelease;
    let stepInputs: ReleaseStepInput[] = [];
    try {
      this.stage('validate');
      if (!JOB_ID.test(input.jobId)) throw new Error('the update job id is invalid');
      const snapshotsDirectory = path.resolve(input.snapshotsDir);
      if (!path.isAbsolute(input.snapshotsDir)) throw new Error('the snapshot directory must be absolute');
      const snapshotPath = path.join(snapshotsDirectory, input.jobId);
      if (lstat(snapshotPath)) throw new Error('the restore point for this job already exists');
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
      this.validateLayout();
      current = this.currentRelease();
      if (input.intermediate !== undefined && input.intermediate.length === 0) {
        throw new Error('the bridge chain is empty');
      }
      stepInputs = [
        ...(input.intermediate ?? []),
        { treeRoot: input.treeRoot, expectedManifestSha256: input.expectedManifestSha256 },
      ];
      const loadedSteps: InstalledRelease[] = [];
      let previousVersion = current.manifest.version;
      const seenReleaseIds = new Set<string>([current.manifest.releaseId]);
      for (const [index, step] of stepInputs.entries()) {
        let loadedStep;
        try {
          loadedStep = loadReleaseTree(step.treeRoot, { trustedKeys: this.trustedKeys });
        } catch (error) {
          throw new Error(`release step ${index + 1} is not trusted: ${message(error)}`);
        }
        if (loadedStep.manifestSha256 !== step.expectedManifestSha256) {
          throw new Error(`release step ${index + 1} has changed since it was planned`);
        }
        if (compareSemver(loadedStep.manifest.version, previousVersion) <= 0) {
          throw new Error(`release step ${index + 1} is not newer than the preceding version`);
        }
        if (loadedStep.manifest.channel !== current.manifest.channel) {
          throw new Error('changing release channels requires an explicit channel change');
        }
        if (!loadedStep.manifest.upgrade.directFrom.includes(previousVersion)) {
          throw new Error(
            `release ${loadedStep.manifest.version} does not provide a direct upgrade from ${previousVersion}`,
          );
        }
        if (seenReleaseIds.has(loadedStep.manifest.releaseId)) {
          throw new Error('a release in the bridge chain is repeated');
        }
        seenReleaseIds.add(loadedStep.manifest.releaseId);
        loadedSteps.push({
          appDir: path.join(this.layout.releasesDir, loadedStep.manifest.releaseId),
          manifest: loadedStep.manifest,
          manifestSha256: loadedStep.manifestSha256,
        });
        previousVersion = loadedStep.manifest.version;
      }
      target = loadedSteps[loadedSteps.length - 1]!;
    } catch (error) {
      return this.failure('validate', message(error));
    }

    let installedSteps: InstalledRelease[] = [];
    try {
      this.stage('install');
      for (const step of stepInputs) {
        const installed = installReleaseTree(step.treeRoot, {
          releasesDir: this.layout.releasesDir,
          trustedKeys: this.trustedKeys,
          expectedManifestSha256: step.expectedManifestSha256,
        });
        installedSteps.push({
          appDir: installed.releaseDir,
          manifest: installed.manifest,
          manifestSha256: installed.manifestSha256,
        });
      }
      for (const step of installedSteps) {
        await this.service.validateRelease?.(step);
      }
      target = installedSteps[installedSteps.length - 1]!;
    } catch (error) {
      return this.failure('install', message(error));
    }

    try {
      this.stage('preflight');
      for (const step of installedSteps) {
        await this.migrations.preflight(this.layout.databasePath, step);
      }
    } catch (error) {
      return this.failure('preflight', message(error));
    }

    let gateHeld = false;
    let snapshot: SnapshotReference | undefined;
    let snapshotDirectory: string | undefined;
    let snapshotFileNames: Set<string> | undefined;
    let currentSwitched = false;
    const oldDir = current.appDir;

    const restoreOldWithoutSnapshot = async (stage: UpdateStage, text: string): Promise<ApplyReleaseFailure> => {
      try {
        await this.service.start();
        await this.service.waitForVersion(current.manifest.version);
        if (gateHeld) {
          await this.service.releaseTraffic();
          gateHeld = false;
        }
        return this.failure(stage, text, { rolledBack: true });
      } catch (rollbackError) {
        return this.failure(stage, text, {
          rolledBack: false,
          rollbackError: message(rollbackError),
        });
      }
    };

    const rollback = async (stage: UpdateStage, text: string): Promise<ApplyReleaseFailure> => {
      this.stage('rollback');
      try {
        await this.service.stop();
        if (snapshot && snapshotDirectory) {
          if (
            this.layout.aiEnvironmentFile &&
            snapshotFileNames &&
            !snapshotFileNames.has('ai-environment') &&
            lstat(this.layout.aiEnvironmentFile)
          ) {
            fs.rmSync(this.layout.aiEnvironmentFile, { force: true });
          }
          restoreSnapshot(snapshotDirectory, this.restoreTargets(snapshotDirectory));
        }
        if (currentSwitched) await this.switchCurrent(oldDir);
        await this.service.start();
        await this.service.waitForVersion(current.manifest.version);
        await this.service.releaseTraffic();
        gateHeld = false;
        return this.failure(stage, text, {
          rolledBack: true,
          ...(snapshot ? { snapshot } : {}),
        });
      } catch (rollbackError) {
        return this.failure(stage, text, {
          rolledBack: false,
          rollbackError: message(rollbackError),
          ...(snapshot ? { snapshot } : {}),
        });
      }
    };

    try {
      this.stage('hold-traffic');
      await this.service.holdTraffic();
      gateHeld = true;
    } catch (error) {
      return this.failure('hold-traffic', message(error));
    }

    try {
      this.stage('stop');
      await this.service.stop();
    } catch (error) {
      return restoreOldWithoutSnapshot('stop', message(error));
    }

    try {
      this.stage('snapshot');
      const destination = path.join(path.resolve(input.snapshotsDir), input.jobId);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      const context: Record<string, string> = {
        kind: 'update',
        jobId: input.jobId,
        fromVersion: current.manifest.version,
        fromReleaseId: current.manifest.releaseId,
        fromAppDir: current.appDir,
        toVersion: target.manifest.version,
        toReleaseId: target.manifest.releaseId,
        toAppDir: target.appDir,
      };
      const capturedFiles = this.snapshotFiles();
      const created = await createSnapshot({
        destination,
        id: input.jobId,
        context,
        databasePath: this.layout.databasePath,
        directories: [{ name: 'uploads', path: this.layout.uploadsDir }],
        files: capturedFiles,
      });
      snapshotDirectory = destination;
      snapshotFileNames = new Set(capturedFiles.map((file) => file.name));
      snapshot = {
        id: input.jobId,
        directory: destination,
        manifestSha256: created.manifestSha256,
      };
    } catch (error) {
      return restoreOldWithoutSnapshot('snapshot', message(error));
    }

    try {
      this.stage('migrate');
      for (const step of installedSteps) {
        await this.migrations.migrate(this.layout.databasePath, step);
        await this.migrations.verify(this.layout.databasePath, step);
      }
    } catch (error) {
      return rollback('migrate', message(error));
    }

    try {
      this.stage('switch');
      await this.switchCurrent(target.appDir, oldDir);
      currentSwitched = true;
    } catch (error) {
      return rollback('switch', message(error));
    }

    try {
      this.stage('start');
      await this.service.start();
    } catch (error) {
      return rollback('start', message(error));
    }

    try {
      this.stage('health');
      await this.service.waitForVersion(target.manifest.version);
    } catch (error) {
      return rollback('health', message(error));
    }

    this.stage('admit');
    try {
      await this.service.releaseTraffic();
      gateHeld = false;
    } catch (error) {
      return this.failure('admit', message(error), {
        rolledBack: false,
        ...(snapshot ? { snapshot } : {}),
      });
    }

    this.stage('complete');
    return {
      ok: true,
      fromVersion: current.manifest.version,
      toVersion: target.manifest.version,
      fromReleaseId: current.manifest.releaseId,
      toReleaseId: target.manifest.releaseId,
      snapshot: snapshot!,
    };
  }
}
