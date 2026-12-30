import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkMigrations } from '../server/db.js';
import { compareSemver } from '../server/version.js';
import type { UpdateJobView, UpdateTrustedKey } from '../shared/updater.js';
import { extractReleasePackage } from './archive.js';
import { hostReleaseArch, type ReleaseArch, type ReleaseManifest } from './release.js';

export interface PreparedRelease {
  preparationId: string;
  directory: string;
  manifest: ReleaseManifest;
  manifestSha256: string;
  archiveSha256: string;
  archiveBytes: number;
}

export interface ReleasePlan {
  pendingMigrations: number[];
  blockers: string[];
  warnings: string[];
}

/** Host CPU names as an operator would recognize them from `uname -m`. */
function archLabel(arch: ReleaseArch): string {
  return arch === 'x64' ? 'x86_64' : 'aarch64';
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Extract and verify an uploaded package into a quarantine workspace on the controller's
 * staging filesystem, then publish the verified tree under a new preparation id. The
 * root controller re-verifies the whole tree when it installs it; this unprivileged
 * preparation is only the browser's planning step.
 */
export async function prepareUploadedRelease(
  archivePath: string,
  stagingDir: string,
  trustedKeys: UpdateTrustedKey[],
): Promise<PreparedRelease> {
  const staging = path.resolve(stagingDir);
  const stagingStats = lstat(staging);
  if (!stagingStats || !stagingStats.isDirectory() || stagingStats.isSymbolicLink()) {
    throw new Error('the update staging directory is not available');
  }
  if (!trustedKeys.some((key) => key.role === 'release')) {
    throw new Error('this installation has no trusted release key');
  }
  const workspace = fs.mkdtempSync(path.join(staging, '.incoming-'));
  fs.chmodSync(workspace, 0o700);
  let preparedDirectory: string | undefined;
  try {
    const extracted = await extractReleasePackage(archivePath, workspace, { trustedKeys });
    const preparationId = crypto.randomUUID();
    preparedDirectory = path.join(staging, preparationId);
    if (lstat(preparedDirectory)) throw new Error('the preparation directory already exists');
    fs.renameSync(extracted.releaseRoot, preparedDirectory);
    fs.rmSync(workspace, { recursive: true, force: true });
    return {
      preparationId,
      directory: preparedDirectory,
      manifest: extracted.manifest,
      manifestSha256: extracted.manifestSha256,
      archiveSha256: extracted.archiveSha256,
      archiveBytes: extracted.archiveBytes,
    };
  } catch (error) {
    fs.rmSync(workspace, { recursive: true, force: true });
    if (preparedDirectory) fs.rmSync(preparedDirectory, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Version and schema preflight against the live database. Data-dependent SQL conflicts
 * are not executed here; they are caught by the migration transaction, which restores
 * the pre-update snapshot on failure. Every blocker here is a reason not to start.
 */
export function planPreparedRelease(input: {
  manifest: ReleaseManifest;
  directory: string;
  currentVersion: string;
  currentChannel: string;
  databasePath: string;
}): ReleasePlan {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const { manifest } = input;
  if (compareSemver(manifest.version, input.currentVersion) <= 0) {
    blockers.push(
      `Version ${manifest.version} is not newer than the installed ${input.currentVersion}.`,
    );
  }
  if (manifest.channel !== input.currentChannel) {
    blockers.push(
      `This package belongs to the ${manifest.channel} channel, while this installation follows ${input.currentChannel}.`,
    );
  }
  if (!manifest.upgrade.directFrom.includes(input.currentVersion)) {
    blockers.push(
      `Release ${manifest.version} does not declare a direct upgrade from ${input.currentVersion}.`,
    );
  }
  const hostArch = hostReleaseArch();
  if (!hostArch) {
    blockers.push('This release can only be installed on Linux x86_64 or aarch64.');
  } else if (hostArch !== manifest.platform.arch) {
    blockers.push(
      `This package is built for Linux ${archLabel(manifest.platform.arch)}; this host is Linux ${archLabel(hostArch)}.`,
    );
  }
  let pendingMigrations: number[] = [];
  try {
    const db = new DatabaseSync(input.databasePath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      pendingMigrations = checkMigrations(
        db,
        path.join(input.directory, 'migrations'),
      ).pending.map((migration) => migration.version);
    } finally {
      db.close();
    }
  } catch (error) {
    blockers.push(
      `The database is not compatible with this release: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (pendingMigrations.length > 0) {
    warnings.push(
      `${pendingMigrations.length} database migration${pendingMigrations.length === 1 ? '' : 's'} will run while Inumio is unavailable.`,
    );
  }
  warnings.push('Data compatibility is checked again immediately before installation; a failed migration restores the previous version.');
  return { pendingMigrations, blockers, warnings };
}

/**
 * Plan an older signed release that is being acquired solely to satisfy a retained
 * restore point. It must be the exact release the restore point recorded, and the
 * restore point must still apply to the installed version; no upgrade path is involved.
 */
export function planPreparedRestoreRelease(input: {
  manifest: ReleaseManifest;
  sourceJob: UpdateJobView;
  currentVersion: string;
  currentChannel: string;
}): ReleasePlan {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const { manifest, sourceJob } = input;
  const reinstating = sourceJob.kind === 'rollback';
  if (sourceJob.state !== 'succeeded') {
    blockers.push('The selected update did not complete successfully.');
  }
  if (reinstating) {
    if (!sourceJob.safetySnapshotId || sourceJob.reinstatementAvailable === false) {
      blockers.push('Its saved safety copy is no longer retained.');
    }
  } else if (!sourceJob.snapshotId || sourceJob.restoreAvailable === false) {
    blockers.push('Its saved restore point is no longer retained.');
  }
  if (!sourceJob.fromVersion || !sourceJob.fromReleaseId) {
    blockers.push('The selected update has no release to restore.');
  }
  if (sourceJob.toVersion !== input.currentVersion) {
    blockers.push(
      'This restore point does not match the currently installed version; restore newer points first.',
    );
  }
  if (sourceJob.fromVersion !== manifest.version) {
    blockers.push(
      `This package is Inumio v${manifest.version}, but the restore point needs v${sourceJob.fromVersion ?? 'unknown'}.`,
    );
  }
  if (sourceJob.fromReleaseId !== manifest.releaseId) {
    blockers.push('This package is not the release recorded by the restore point.');
  }
  if (sourceJob.fromReleaseAvailable === true) {
    blockers.push('That release is already available on the server; no download or upload is needed.');
  }
  if (manifest.channel !== input.currentChannel) {
    blockers.push(
      `This package belongs to the ${manifest.channel} channel, while this installation follows ${input.currentChannel}.`,
    );
  }
  const hostArch = hostReleaseArch();
  if (!hostArch) {
    blockers.push('This release can only be installed on Linux x86_64 or aarch64.');
  } else if (hostArch !== manifest.platform.arch) {
    blockers.push(
      `This package is built for Linux ${archLabel(manifest.platform.arch)}; this host is Linux ${archLabel(hostArch)}.`,
    );
  }
  return { pendingMigrations: [], blockers, warnings };
}
