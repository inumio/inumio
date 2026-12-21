import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareSemver, isSemver } from '../server/version.js';
import {
  UPDATE_CHANNEL_PATTERN,
  type UpdateTrustedKey,
} from '../shared/updater.js';
import { UpdateVerificationError, verifyUpdateEnvelope } from './signing.js';

export const RELEASE_MANIFEST_KIND = 'inumio.release-manifest';
export const RELEASE_MANIFEST_FORMAT = 1;
export const RELEASE_MANIFEST_FILE = 'inumio-release.json';

/** The CPU architectures a sealed release manifest may declare. */
export type ReleaseArch = 'x64' | 'arm64';

/** The release architecture of the running host, or undefined when unsupported. */
export function hostReleaseArch(): ReleaseArch | undefined {
  if (process.platform !== 'linux') return undefined;
  if (process.arch === 'x64') return 'x64';
  if (process.arch === 'arm64') return 'arm64';
  return undefined;
}

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 200_000;
const MAX_PATH_LENGTH = 4096;
const MAX_DEPTH = 64;
const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MIGRATION_FILE = /^\d+_.+\.sql$/;

export type ReleaseErrorCode = 'manifest_invalid' | 'tree_invalid' | 'trust_unavailable';

export class ReleaseError extends Error {
  readonly code: ReleaseErrorCode;

  constructor(code: ReleaseErrorCode, message: string) {
    super(message);
    this.name = 'ReleaseError';
    this.code = code;
  }
}

export interface ReleaseFileEntry {
  path: string;
  type: 'file';
  mode: number;
  size: number;
  sha256: string;
}

export interface ReleaseSymlinkEntry {
  path: string;
  type: 'symlink';
  target: string;
}

export type ReleaseContentEntry = ReleaseFileEntry | ReleaseSymlinkEntry;

export interface ReleaseMigration {
  version: number;
  file: string;
  sha256: string;
}

export interface ReleaseManifest {
  kind: typeof RELEASE_MANIFEST_KIND;
  formatVersion: typeof RELEASE_MANIFEST_FORMAT;
  product: 'inumio';
  releaseId: string;
  version: string;
  channel: string;
  publishedAt: string;
  sourceCommit?: string;
  platform: { os: 'linux'; arch: ReleaseArch };
  runtime: { node: string };
  schemaVersion: number;
  migrations: ReleaseMigration[];
  files: ReleaseContentEntry[];
  upgrade: { directFrom: string[] };
  data: { uploadsMayChange: boolean; configurationMayChange: boolean };
  notes?: string;
}

export interface ReleaseTreeSummary {
  files: number;
  symlinks: number;
  bytes: number;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReleaseError('manifest_invalid', `${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || value.includes('\0')) {
    throw new ReleaseError('manifest_invalid', `${label} is invalid`);
  }
  return value;
}

function mode(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0o777
  ) {
    throw new ReleaseError('manifest_invalid', `${label} has an invalid mode`);
  }
  return value;
}

function relativePath(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    throw new ReleaseError('manifest_invalid', `${label} is not a valid relative path`);
  }
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) {
    throw new ReleaseError('manifest_invalid', `${label} is not a portable relative path`);
  }
  const parts = value.split('/');
  if (parts.length > MAX_DEPTH) {
    throw new ReleaseError('manifest_invalid', `${label} is too deep`);
  }
  for (const part of parts) {
    if (part.length === 0 || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part)) {
      throw new ReleaseError('manifest_invalid', `${label} is not a safe relative path`);
    }
  }
  return value;
}

function symlinkTarget(value: unknown, linkPath: string): string {
  const target = text(value, 'symlink target', MAX_PATH_LENGTH);
  if (
    target.startsWith('/') ||
    target.includes('\\') ||
    target.includes('\0') ||
    /[\u0000-\u001f]/.test(target)
  ) {
    throw new ReleaseError('manifest_invalid', 'a symlink target is not a portable relative path');
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(linkPath), target));
  if (
    resolved === '..' ||
    resolved.startsWith('../') ||
    resolved.startsWith('/') ||
    resolved.split('/').length > MAX_DEPTH
  ) {
    throw new ReleaseError('manifest_invalid', 'a symlink target escapes the release root');
  }
  return target;
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateFiles(raw: unknown): ReleaseContentEntry[] {
  if (!Array.isArray(raw) || raw.length > MAX_FILES) {
    throw new ReleaseError('manifest_invalid', 'the release file list is invalid');
  }
  const entries: ReleaseContentEntry[] = [];
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const item of raw) {
    const entry = record(item, 'release file');
    const entryPath = relativePath(entry.path, 'release file path');
    if (entryPath === RELEASE_MANIFEST_FILE) {
      throw new ReleaseError('manifest_invalid', 'the file list must not contain the manifest itself');
    }
    if (seen.has(entryPath)) {
      throw new ReleaseError('manifest_invalid', 'the release file list repeats a path');
    }
    if (previous !== undefined && comparePaths(previous, entryPath) >= 0) {
      throw new ReleaseError('manifest_invalid', 'the release file list is not sorted');
    }
    previous = entryPath;
    seen.add(entryPath);
    if (entry.type === 'file') {
      const size = entry.size;
      const sha256 = entry.sha256;
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
        throw new ReleaseError('manifest_invalid', `${entryPath} has an invalid size`);
      }
      if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
        throw new ReleaseError('manifest_invalid', `${entryPath} has an invalid digest`);
      }
      entries.push({
        path: entryPath,
        type: 'file',
        mode: mode(entry.mode, entryPath),
        size,
        sha256,
      });
    } else if (entry.type === 'symlink') {
      entries.push({ path: entryPath, type: 'symlink', target: symlinkTarget(entry.target, entryPath) });
    } else {
      throw new ReleaseError('manifest_invalid', `${entryPath} has an invalid type`);
    }
  }
  // A file underneath a symlink would be installed through another path and cannot
  // be reasoned about without following links.
  const links = new Set(
    entries.filter((entry): entry is ReleaseSymlinkEntry => entry.type === 'symlink').map((entry) => entry.path),
  );
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let prefix = '';
    for (let index = 0; index < parts.length - 1; index += 1) {
      prefix = prefix.length === 0 ? parts[index]! : `${prefix}/${parts[index]}`;
      if (links.has(prefix)) {
        throw new ReleaseError('manifest_invalid', `${entry.path} is underneath a symlink`);
      }
    }
  }
  return entries;
}

function validateMigrations(
  raw: unknown,
  files: ReleaseContentEntry[],
): { migrations: ReleaseMigration[]; schemaVersion: number } {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ReleaseError('manifest_invalid', 'the release migration list is empty');
  }
  const byPath = new Map(files.map((entry) => [entry.path, entry]));
  const migrations: ReleaseMigration[] = [];
  const seenVersions = new Set<number>();
  const listed = new Set<string>();
  let previous = -1;
  for (const item of raw) {
    const entry = record(item, 'release migration');
    if (
      typeof entry.version !== 'number' ||
      !Number.isInteger(entry.version) ||
      entry.version <= 0 ||
      typeof entry.file !== 'string' ||
      !MIGRATION_FILE.test(entry.file) ||
      entry.file.includes('/') ||
      entry.file.includes('\\') ||
      typeof entry.sha256 !== 'string' ||
      !SHA256.test(entry.sha256)
    ) {
      throw new ReleaseError('manifest_invalid', 'a release migration entry is invalid');
    }
    const prefix = /^(\d+)_/.exec(entry.file);
    if (!prefix || Number(prefix[1]) !== entry.version) {
      throw new ReleaseError('manifest_invalid', 'a release migration version does not match its file');
    }
    if (entry.version <= previous || seenVersions.has(entry.version)) {
      throw new ReleaseError('manifest_invalid', 'the release migration list is not in version order');
    }
    const declared = byPath.get(`migrations/${entry.file}`);
    if (!declared || declared.type !== 'file' || declared.sha256 !== entry.sha256) {
      throw new ReleaseError('manifest_invalid', `${entry.file} does not match the release file list`);
    }
    previous = entry.version;
    seenVersions.add(entry.version);
    listed.add(`migrations/${entry.file}`);
    migrations.push({ version: entry.version, file: entry.file, sha256: entry.sha256 });
  }
  for (const entry of files) {
    if (entry.path.startsWith('migrations/') && MIGRATION_FILE.test(entry.path.slice('migrations/'.length))) {
      if (!listed.has(entry.path)) {
        throw new ReleaseError('manifest_invalid', `${entry.path} is not listed as a migration`);
      }
    }
  }
  return { migrations, schemaVersion: previous };
}

/**
 * Parse and validate the signed payload. Signature and trust are checked by
 * `verifyReleaseManifestDocument`; this function is also used after that check.
 */
export function parseReleaseManifest(payload: unknown): ReleaseManifest {
  const value = record(payload, 'release manifest');
  if (value.kind !== RELEASE_MANIFEST_KIND) {
    throw new ReleaseError('manifest_invalid', 'the document is not a release manifest');
  }
  if (value.formatVersion !== RELEASE_MANIFEST_FORMAT) {
    throw new ReleaseError('manifest_invalid', 'the release manifest format is not supported');
  }
  if (value.product !== 'inumio') {
    throw new ReleaseError('manifest_invalid', 'the release manifest is for another product');
  }
  const releaseId = text(value.releaseId, 'release id', 128);
  if (!RELEASE_ID.test(releaseId)) throw new ReleaseError('manifest_invalid', 'the release id is invalid');
  if (typeof value.version !== 'string' || !isSemver(value.version)) {
    throw new ReleaseError('manifest_invalid', 'the release version is not SemVer');
  }
  if (typeof value.channel !== 'string' || !UPDATE_CHANNEL_PATTERN.test(value.channel)) {
    throw new ReleaseError('manifest_invalid', 'the release channel is invalid');
  }
  if (typeof value.publishedAt !== 'string' || !Number.isFinite(Date.parse(value.publishedAt))) {
    throw new ReleaseError('manifest_invalid', 'the release timestamp is invalid');
  }
  if (
    value.sourceCommit !== undefined &&
    (typeof value.sourceCommit !== 'string' || !/^[0-9a-f]{7,64}$/.test(value.sourceCommit))
  ) {
    throw new ReleaseError('manifest_invalid', 'the release source commit is invalid');
  }
  const platform = record(value.platform, 'release platform');
  if (platform.os !== 'linux' || (platform.arch !== 'x64' && platform.arch !== 'arm64')) {
    throw new ReleaseError('manifest_invalid', 'this release is not for a supported platform');
  }
  const runtime = record(value.runtime, 'release runtime');
  if (typeof runtime.node !== 'string' || !isSemver(runtime.node)) {
    throw new ReleaseError('manifest_invalid', 'the release runtime version is invalid');
  }
  const files = validateFiles(value.files);
  const migrations = validateMigrations(value.migrations, files);
  if (
    typeof value.schemaVersion !== 'number' ||
    !Number.isInteger(value.schemaVersion) ||
    value.schemaVersion !== migrations.schemaVersion
  ) {
    throw new ReleaseError('manifest_invalid', 'the release schema version does not match its migrations');
  }
  const upgrade = record(value.upgrade, 'release upgrade policy');
  if (!Array.isArray(upgrade.directFrom) || upgrade.directFrom.length > 10_000) {
    throw new ReleaseError('manifest_invalid', 'the upgrade policy is invalid');
  }
  const directFrom: string[] = [];
  const seenFrom = new Set<string>();
  for (const item of upgrade.directFrom) {
    if (typeof item !== 'string' || !isSemver(item) || seenFrom.has(item)) {
      throw new ReleaseError('manifest_invalid', 'the upgrade policy has an invalid source version');
    }
    if (compareSemver(item, value.version) === 0) {
      throw new ReleaseError('manifest_invalid', 'a release cannot upgrade directly from itself');
    }
    seenFrom.add(item);
    directFrom.push(item);
  }
  const data = record(value.data, 'release data policy');
  if (typeof data.uploadsMayChange !== 'boolean' || typeof data.configurationMayChange !== 'boolean') {
    throw new ReleaseError('manifest_invalid', 'the release data policy is invalid');
  }
  if (value.notes !== undefined && (typeof value.notes !== 'string' || value.notes.length > 20_000)) {
    throw new ReleaseError('manifest_invalid', 'the release notes are invalid');
  }
  return {
    kind: RELEASE_MANIFEST_KIND,
    formatVersion: RELEASE_MANIFEST_FORMAT,
    product: 'inumio',
    releaseId,
    version: value.version,
    channel: value.channel,
    publishedAt: value.publishedAt,
    ...(value.sourceCommit === undefined ? {} : { sourceCommit: value.sourceCommit as string }),
    platform: { os: 'linux', arch: platform.arch as ReleaseArch },
    runtime: { node: runtime.node },
    schemaVersion: migrations.schemaVersion,
    migrations: migrations.migrations,
    files,
    upgrade: { directFrom },
    data: {
      uploadsMayChange: data.uploadsMayChange,
      configurationMayChange: data.configurationMayChange,
    },
    ...(value.notes === undefined ? {} : { notes: value.notes }),
  };
}

export function verifyReleaseManifestDocument(
  envelope: unknown,
  options: { trustedKeys: UpdateTrustedKey[]; now?: Date },
): ReleaseManifest {
  let payload: unknown;
  try {
    payload = verifyUpdateEnvelope(envelope, {
      kind: RELEASE_MANIFEST_KIND,
      role: 'release',
      trustedKeys: options.trustedKeys,
      ...(options.now ? { now: options.now } : {}),
    });
  } catch (error) {
    if (error instanceof UpdateVerificationError) {
      throw new ReleaseError(
        error.code === 'trust_unavailable' ? 'trust_unavailable' : 'manifest_invalid',
        error.message,
      );
    }
    throw error;
  }
  return parseReleaseManifest(payload);
}

function digestFile(file: string): string {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function assertTreeRoot(root: string): string {
  const resolved = path.resolve(root);
  const stats = lstat(resolved);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new ReleaseError('tree_invalid', 'the release tree is not a directory');
  }
  return resolved;
}

function collectEntries(root: string): Map<string, ReleaseContentEntry> {
  const entries = new Map<string, ReleaseContentEntry>();
  const visit = (directory: string, prefix: string): void => {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix.length === 0 ? name : `${prefix}/${name}`;
      relativePath(relative, 'release tree path');
      const full = path.join(directory, name);
      const stats = fs.lstatSync(full);
      if (stats.isSymbolicLink()) {
        entries.set(relative, {
          path: relative,
          type: 'symlink',
          target: symlinkTarget(fs.readlinkSync(full), relative),
        });
      } else if (stats.isDirectory()) {
        visit(full, relative);
      } else if (stats.isFile()) {
        entries.set(relative, {
          path: relative,
          type: 'file',
          mode: stats.mode & 0o777,
          size: stats.size,
          sha256: digestFile(full),
        });
      } else {
        throw new ReleaseError('tree_invalid', `the release tree contains a special file: ${relative}`);
      }
    }
  };
  visit(root, '');
  entries.delete(RELEASE_MANIFEST_FILE);
  return entries;
}

/** Build the signed-content list for a staged release tree. The manifest is excluded. */
export function collectReleaseFiles(root: string): ReleaseContentEntry[] {
  const base = assertTreeRoot(root);
  return [...collectEntries(base).values()].sort((left, right) => comparePaths(left.path, right.path));
}

/**
 * Verify every installed file against the signed list. Only the manifest itself is
 * exempt. Extra files, type changes, changed content and symlinks that leave the root are
 * refused. Directories are implied by file paths; empty extra directories are harmless.
 */
export function verifyReleaseTree(root: string, manifest: ReleaseManifest): ReleaseTreeSummary {
  const base = assertTreeRoot(root);
  const actual = collectEntries(base);
  const listed = new Map(manifest.files.map((entry) => [entry.path, entry]));
  let files = 0;
  let symlinks = 0;
  let bytes = 0;
  for (const [entryPath, expected] of listed) {
    const found = actual.get(entryPath);
    if (!found) throw new ReleaseError('tree_invalid', `${entryPath} is missing from the release tree`);
    if (found.type !== expected.type) {
      throw new ReleaseError('tree_invalid', `${entryPath} has a different type from its manifest entry`);
    }
    if (expected.type === 'file') {
      if (found.type !== 'file' || found.size !== expected.size || found.sha256 !== expected.sha256) {
        throw new ReleaseError('tree_invalid', `${entryPath} does not match its manifest digest`);
      }
      files += 1;
      bytes += found.size;
    } else {
      if (found.type !== 'symlink' || found.target !== expected.target) {
        throw new ReleaseError('tree_invalid', `${entryPath} points somewhere other than its manifest entry`);
      }
      symlinks += 1;
    }
  }
  for (const entryPath of actual.keys()) {
    if (!listed.has(entryPath)) throw new ReleaseError('tree_invalid', `${entryPath} is not in the release manifest`);
  }
  return { files, symlinks, bytes };
}

export interface LoadedRelease {
  manifest: ReleaseManifest;
  manifestSha256: string;
  tree?: ReleaseTreeSummary;
}

/**
 * Read a release directory, verify the manifest with release-role trust and, by default,
 * verify every content file against it.
 */
export function loadReleaseTree(
  root: string,
  options: { trustedKeys: UpdateTrustedKey[]; now?: Date; verifyTree?: boolean },
): LoadedRelease {
  const base = assertTreeRoot(root);
  const manifestFile = path.join(base, RELEASE_MANIFEST_FILE);
  const stats = lstat(manifestFile);
  if (!stats || !stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_MANIFEST_BYTES) {
    throw new ReleaseError('manifest_invalid', 'the release manifest is missing or not a regular file');
  }
  const bytes = fs.readFileSync(manifestFile);
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ReleaseError('manifest_invalid', 'the release manifest is not valid JSON');
  }
  const manifest = verifyReleaseManifestDocument(envelope, {
    trustedKeys: options.trustedKeys,
    ...(options.now ? { now: options.now } : {}),
  });
  const tree = options.verifyTree === false ? undefined : verifyReleaseTree(base, manifest);
  return {
    manifest,
    manifestSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    ...(tree ? { tree } : {}),
  };
}
