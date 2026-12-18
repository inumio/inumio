import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateTrustedKey } from '../shared/updater.js';
import {
  loadReleaseTree,
  RELEASE_MANIFEST_FILE,
  ReleaseError,
  type ReleaseManifest,
} from './release.js';

export class ReleaseInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseInstallError';
  }
}

export interface InstallReleaseOptions {
  releasesDir: string;
  trustedKeys: UpdateTrustedKey[];
  expectedManifestSha256?: string;
}

export interface InstalledReleaseTree {
  releaseDir: string;
  manifest: ReleaseManifest;
  manifestSha256: string;
  reused: boolean;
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

/** Read a regular source file without following a symbolic link and hash what was read. */
function copyCheckedFile(
  source: string,
  destination: string,
  expected: { size: number; sha256: string; mode: number },
): void {
  const stats = lstat(source);
  if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
    throw new ReleaseInstallError(`${path.basename(source)} is not a regular file in the verified tree`);
  }
  if (stats.size !== expected.size) {
    throw new ReleaseInstallError(`${path.basename(source)} changed after verification`);
  }
  const input = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let output: number | undefined;
  try {
    output = fs.openSync(destination, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    for (;;) {
      const read = fs.readSync(input, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += read;
      hash.update(buffer.subarray(0, read));
      let offset = 0;
      while (offset < read) {
        offset += fs.writeSync(output, buffer, offset, read - offset);
      }
    }
    if (total !== expected.size || hash.digest('hex') !== expected.sha256) {
      throw new ReleaseInstallError(`${path.basename(source)} changed after verification`);
    }
    fs.chmodSync(destination, expected.mode);
    fs.fsyncSync(output);
  } finally {
    if (output !== undefined) fs.closeSync(output);
    fs.closeSync(input);
  }
}

function ensureDirectory(directory: string): void {
  if (!lstat(directory)) fs.mkdirSync(directory, { mode: 0o755 });
  fs.chmodSync(directory, 0o755);
}

function fsyncDirectory(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, 'r');
    fs.fsyncSync(descriptor);
  } catch {
    // Directory fsync is not available on every filesystem; copied files are synced.
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/**
 * Copy a verified release tree into the controller-owned releases store, checking every
 * copied byte against the signed list. The visible directory appears only after a
 * complete verification; an existing directory is reused only when its signed identity
 * is exactly the requested release.
 */
export function installReleaseTree(
  treeRoot: string,
  options: InstallReleaseOptions,
): InstalledReleaseTree {
  const sourceRoot = path.resolve(treeRoot);
  const releasesDirectory = path.resolve(options.releasesDir);
  if (!fs.existsSync(releasesDirectory)) {
    fs.mkdirSync(releasesDirectory, { recursive: true, mode: 0o755 });
  }
  const releasesStats = lstat(releasesDirectory);
  if (!releasesStats || !releasesStats.isDirectory() || releasesStats.isSymbolicLink()) {
    throw new ReleaseInstallError('the releases directory is not a directory');
  }
  let loaded;
  try {
    loaded = loadReleaseTree(sourceRoot, { trustedKeys: options.trustedKeys });
  } catch (error) {
    if (error instanceof ReleaseError) throw new ReleaseInstallError(error.message);
    throw error;
  }
  if (
    options.expectedManifestSha256 !== undefined &&
    loaded.manifestSha256 !== options.expectedManifestSha256
  ) {
    throw new ReleaseInstallError('the manifest digest does not match the plan');
  }
  const releaseDir = path.join(releasesDirectory, loaded.manifest.releaseId);
  if (!inside(releasesDirectory, releaseDir) || releaseDir === releasesDirectory) {
    throw new ReleaseInstallError('the release id does not name a directory inside the releases store');
  }
  const existing = lstat(releaseDir);
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new ReleaseInstallError('the release directory is not a directory');
    }
    let old;
    try {
      old = loadReleaseTree(releaseDir, { trustedKeys: options.trustedKeys });
    } catch {
      throw new ReleaseInstallError('a different or incomplete release already uses this release id');
    }
    if (old.manifestSha256 !== loaded.manifestSha256 || old.manifest.releaseId !== loaded.manifest.releaseId) {
      throw new ReleaseInstallError('a different release already uses this release id');
    }
    return {
      releaseDir,
      manifest: old.manifest,
      manifestSha256: old.manifestSha256,
      reused: true,
    };
  }

  const temporary = path.join(
    releasesDirectory,
    `.${path.basename(releaseDir)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  fs.mkdirSync(temporary, { mode: 0o755 });
  try {
    const files = loaded.manifest.files;
    const directories = new Set<string>();
    const ensureParents = (parts: string[]): void => {
      let parent = temporary;
      for (const part of parts.slice(0, -1)) {
        parent = path.join(parent, part);
        if (directories.has(parent)) continue;
        const existing = lstat(parent);
        if (existing) {
          if (!existing.isDirectory() || existing.isSymbolicLink()) {
            throw new ReleaseInstallError('a release path parent is not a directory');
          }
        } else {
          fs.mkdirSync(parent, { mode: 0o755 });
        }
        fs.chmodSync(parent, 0o755);
        directories.add(parent);
      }
    };
    for (const entry of files) {
      if (entry.type !== 'file') continue;
      const parts = entry.path.split('/');
      ensureParents(parts);
      copyCheckedFile(path.join(sourceRoot, ...parts), path.join(temporary, ...parts), {
        size: entry.size,
        sha256: entry.sha256,
        mode: entry.mode,
      });
    }
    for (const entry of files) {
      if (entry.type !== 'symlink') continue;
      const parts = entry.path.split('/');
      ensureParents(parts);
      const destination = path.join(temporary, ...parts);
      if (lstat(destination)) throw new ReleaseInstallError('a symlink target path already exists');
      fs.symlinkSync(entry.target, destination);
    }
    // The manifest is not in its own file list, so copy it separately and verify its
    // digest against what was loaded from the source tree.
    const sourceManifest = path.join(sourceRoot, RELEASE_MANIFEST_FILE);
    const manifestStats = lstat(sourceManifest);
    if (!manifestStats || !manifestStats.isFile() || manifestStats.isSymbolicLink()) {
      throw new ReleaseInstallError('the source manifest is not a regular file');
    }
    const manifestBytes = fs.readFileSync(sourceManifest);
    if (
      crypto.createHash('sha256').update(manifestBytes).digest('hex') !== loaded.manifestSha256
    ) {
      throw new ReleaseInstallError('the source manifest changed while it was being installed');
    }
    fs.writeFileSync(path.join(temporary, RELEASE_MANIFEST_FILE), manifestBytes, { mode: 0o644 });
    fs.chmodSync(path.join(temporary, RELEASE_MANIFEST_FILE), 0o644);
    fs.chmodSync(temporary, 0o755);
    for (const directory of directories) fsyncDirectory(directory);
    fsyncDirectory(temporary);
    const installed = loadReleaseTree(temporary, { trustedKeys: options.trustedKeys });
    if (installed.manifestSha256 !== loaded.manifestSha256) {
      throw new ReleaseInstallError('the installed manifest does not match the plan');
    }
    if (lstat(releaseDir)) {
      const raced = loadReleaseTree(releaseDir, { trustedKeys: options.trustedKeys });
      if (raced.manifestSha256 !== loaded.manifestSha256) {
        throw new ReleaseInstallError('a different release appeared while installing');
      }
      fs.rmSync(temporary, { recursive: true, force: true });
      return { releaseDir, manifest: raced.manifest, manifestSha256: raced.manifestSha256, reused: true };
    }
    fs.renameSync(temporary, releaseDir);
    fsyncDirectory(releasesDirectory);
    return {
      releaseDir,
      manifest: loaded.manifest,
      manifestSha256: loaded.manifestSha256,
      reused: false,
    };
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    if (error instanceof ReleaseInstallError) throw error;
    if (error instanceof ReleaseError) throw new ReleaseInstallError(error.message);
    throw error;
  }
}
