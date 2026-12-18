import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

/**
 * A restore point is a complete, self-contained copy of the installation's data. The
 * database is captured with SQLite's backup API and converted to a single-file database;
 * everything else is copied while hashing. A snapshot manifest records the original
 * modes and times and the checksum of every item. Paths of the source installation are
 * not stored in the snapshot, so the snapshot can be moved and its targets chosen only
 * when restoring.
 */
export const SNAPSHOT_FORMAT = 1;
export const SNAPSHOT_MANIFEST = 'manifest.json';
const SNAPSHOT_DATABASE = 'database.sqlite';
const NAME = /^[a-z][a-z0-9._-]{0,47}$/;
const LIMIT = 1_000_000;
const HASH_CHUNK = 1024 * 1024;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

interface SnapshotMetadata {
  mode: number;
  uid: number;
  gid: number;
  mtimeMs: number;
}

export interface SnapshotDirectoryEntry extends SnapshotMetadata {
  /** POSIX-style path relative to the source directory. */
  path: string;
  type: 'directory' | 'file';
  size?: number;
  sha256?: string;
}

export interface SnapshotDirectoryManifest extends SnapshotMetadata {
  name: string;
  entries: SnapshotDirectoryEntry[];
}

export interface SnapshotFileManifest extends SnapshotMetadata {
  name: string;
  size: number;
  sha256: string;
}

export interface SnapshotDatabaseManifest extends SnapshotMetadata {
  size: number;
  sha256: string;
}

export interface SnapshotManifest {
  formatVersion: typeof SNAPSHOT_FORMAT;
  id: string;
  createdAt: string;
  context: Record<string, string>;
  database: SnapshotDatabaseManifest;
  directories: SnapshotDirectoryManifest[];
  files: SnapshotFileManifest[];
  bytes: number;
}

export interface SnapshotInput {
  /** New, absolute directory that will become the snapshot. */
  destination: string;
  id?: string;
  createdAt?: Date;
  context?: Record<string, string>;
  databasePath: string;
  directories?: Array<{ name: string; path: string }>;
  files?: Array<{ name: string; path: string }>;
}

export interface SnapshotResult {
  manifest: SnapshotManifest;
  manifestSha256: string;
}

export interface SnapshotVerifyOptions {
  /** The digest the controller recorded when it created or accepted this snapshot. */
  expectedManifestSha256?: string;
  checkDatabase?: boolean;
}

export interface RestoreTargets {
  databasePath: string;
  directories?: Record<string, string>;
  files?: Record<string, string>;
}

export interface RestoreResult {
  snapshotId: string;
  restoredDirectories: number;
  restoredFiles: number;
  bytes: number;
}

function nowOr(value: Date | undefined): Date {
  return value ?? new Date();
}

function safeName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !NAME.test(value)) {
    throw new SnapshotError(`${label} must be a short lowercase name`);
  }
  return value;
}

function cleanMode(value: number): number {
  return value & 0o777;
}

function pathKey(file: string): string {
  return path.resolve(file);
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function assertAbsolute(label: string, value: string): string {
  if (!path.isAbsolute(value)) throw new SnapshotError(`${label} must be absolute`);
  return path.resolve(value);
}

function lstatOrNull(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function sourceStat(file: string, label: string): fs.Stats {
  const stats = lstatOrNull(file);
  if (!stats) throw new SnapshotError(`${label} does not exist`);
  if (stats.isSymbolicLink()) throw new SnapshotError(`${label} must not be a symbolic link`);
  if (!stats.isFile() && !stats.isDirectory()) {
    throw new SnapshotError(`${label} must be a regular file or directory`);
  }
  return stats;
}

function validateSegments(relative: string): string[] {
  if (relative.length === 0 || relative.length > 4096) {
    throw new SnapshotError('the snapshot contains an invalid relative path');
  }
  const parts = relative.split('/');
  for (const part of parts) {
    if (part.length === 0 || part === '.' || part === '..' || part.includes('\0')) {
      throw new SnapshotError('the snapshot contains an unsafe relative path');
    }
  }
  return parts;
}

function digestFile(file: string): string {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(HASH_CHUNK);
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

function writeAll(descriptor: number, buffer: Buffer, length: number): void {
  let offset = 0;
  while (offset < length) {
    offset += fs.writeSync(descriptor, buffer, offset, length - offset);
  }
}

/** Copy a file without following links, hashing exactly the bytes copied. */
function copyFileHash(
  source: string,
  destination: string,
  sourceMode: number,
): { size: number; sha256: string } {
  const input = fs.openSync(source, 'r');
  let output: number | undefined;
  try {
    output = fs.openSync(destination, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(HASH_CHUNK);
    let size = 0;
    for (;;) {
      const read = fs.readSync(input, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      writeAll(output, buffer, read);
      size += read;
    }
    fs.fsyncSync(output);
    fs.closeSync(output);
    output = undefined;
    fs.chmodSync(destination, cleanMode(sourceMode));
    return { size, sha256: hash.digest('hex') };
  } finally {
    if (output !== undefined) fs.closeSync(output);
    fs.closeSync(input);
  }
}

function fsyncDirectory(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, 'r');
    fs.fsyncSync(descriptor);
  } catch {
    // Some filesystems do not support fsync on a directory. File contents were synced.
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function fsyncTree(directory: string): void {
  const directories: string[] = [];
  const visit = (current: string): void => {
    directories.push(current);
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) visit(path.join(current, entry.name));
    }
  };
  visit(directory);
  for (const current of directories.reverse()) fsyncDirectory(current);
}

function writeManifest(file: string, manifest: SnapshotManifest): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const descriptor = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  return bytes;
}

function validateMetadata(value: unknown, label: string): SnapshotMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SnapshotError(`${label} has invalid metadata`);
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.mode !== 'number' ||
    !Number.isInteger(record.mode) ||
    record.mode < 0 ||
    record.mode > 0o777 ||
    typeof record.uid !== 'number' ||
    !Number.isInteger(record.uid) ||
    record.uid < 0 ||
    typeof record.gid !== 'number' ||
    !Number.isInteger(record.gid) ||
    record.gid < 0 ||
    typeof record.mtimeMs !== 'number' ||
    !Number.isFinite(record.mtimeMs)
  ) {
    throw new SnapshotError(`${label} has invalid metadata`);
  }
  return { mode: record.mode, uid: record.uid, gid: record.gid, mtimeMs: record.mtimeMs };
}

function validateManifest(raw: unknown): SnapshotManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SnapshotError('the snapshot manifest is not an object');
  }
  const record = raw as Record<string, unknown>;
  if (record.formatVersion !== SNAPSHOT_FORMAT) {
    throw new SnapshotError('the snapshot format is not supported');
  }
  if (typeof record.id !== 'string' || record.id.length === 0 || record.id.length > 128) {
    throw new SnapshotError('the snapshot id is invalid');
  }
  if (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) {
    throw new SnapshotError('the snapshot timestamp is invalid');
  }
  if (!record.context || typeof record.context !== 'object' || Array.isArray(record.context)) {
    throw new SnapshotError('the snapshot context is invalid');
  }
  const context: Record<string, string> = {};
  for (const [key, value] of Object.entries(record.context as Record<string, unknown>)) {
    if (typeof value !== 'string' || key.length === 0 || key.length > 64 || value.length > 512) {
      throw new SnapshotError('the snapshot context is invalid');
    }
    context[key] = value;
  }
  const database = record.database as Record<string, unknown> | undefined;
  if (!database || typeof database !== 'object' || Array.isArray(database)) {
    throw new SnapshotError('the snapshot database is missing');
  }
  const mode = validateMetadata(database, 'database');
  if (
    typeof database.size !== 'number' ||
    !Number.isSafeInteger(database.size) ||
    database.size < 0 ||
    typeof database.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(database.sha256)
  ) {
    throw new SnapshotError('the snapshot database is invalid');
  }
  if (!Array.isArray(record.directories) || !Array.isArray(record.files)) {
    throw new SnapshotError('the snapshot content lists are missing');
  }
  if (record.directories.length + record.files.length > LIMIT) {
    throw new SnapshotError('the snapshot has too many sources');
  }
  const directories: SnapshotDirectoryManifest[] = [];
  let entryCount = 0;
  for (const rawDirectory of record.directories) {
    if (!rawDirectory || typeof rawDirectory !== 'object' || Array.isArray(rawDirectory)) {
      throw new SnapshotError('the snapshot directory is invalid');
    }
    const directory = rawDirectory as Record<string, unknown>;
    const name = safeName(directory.name, 'snapshot directory');
    const meta = validateMetadata(directory, `directory ${name}`);
    if (!Array.isArray(directory.entries)) throw new SnapshotError(`directory ${name} has no entry list`);
    const entries: SnapshotDirectoryEntry[] = [];
    const seen = new Set<string>();
    for (const rawEntry of directory.entries) {
      entryCount += 1;
      if (entryCount > LIMIT) throw new SnapshotError('the snapshot has too many entries');
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new SnapshotError(`directory ${name} has an invalid entry`);
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.path !== 'string') throw new SnapshotError(`directory ${name} has an invalid path`);
      validateSegments(entry.path);
      if (seen.has(entry.path)) throw new SnapshotError(`directory ${name} repeats an entry`);
      seen.add(entry.path);
      const entryMeta = validateMetadata(entry, `entry ${entry.path}`);
      if (entry.type === 'directory') {
        entries.push({ path: entry.path, type: 'directory', ...entryMeta });
      } else if (entry.type === 'file') {
        if (
          typeof entry.size !== 'number' ||
          !Number.isSafeInteger(entry.size) ||
          entry.size < 0 ||
          typeof entry.sha256 !== 'string' ||
          !/^[0-9a-f]{64}$/.test(entry.sha256)
        ) {
          throw new SnapshotError(`entry ${entry.path} has invalid file data`);
        }
        entries.push({
          path: entry.path,
          type: 'file',
          size: entry.size,
          sha256: entry.sha256,
          ...entryMeta,
        });
      } else {
        throw new SnapshotError(`entry ${entry.path} has an invalid type`);
      }
    }
    directories.push({ name, ...meta, entries });
  }
  const files: SnapshotFileManifest[] = [];
  for (const rawFile of record.files) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      throw new SnapshotError('the snapshot file is invalid');
    }
    const file = rawFile as Record<string, unknown>;
    const name = safeName(file.name, 'snapshot file');
    const meta = validateMetadata(file, `file ${name}`);
    if (
      typeof file.size !== 'number' ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      typeof file.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(file.sha256)
    ) {
      throw new SnapshotError(`file ${name} has invalid data`);
    }
    files.push({ name, ...meta, size: file.size, sha256: file.sha256 });
  }
  for (const collection of [directories.map((item) => item.name), files.map((item) => item.name)]) {
    if (new Set(collection).size !== collection.length) {
      throw new SnapshotError('the snapshot repeats a source name');
    }
  }
  if (typeof record.bytes !== 'number' || !Number.isSafeInteger(record.bytes) || record.bytes < 0) {
    throw new SnapshotError('the snapshot byte count is invalid');
  }
  const calculatedBytes =
    (database.size as number) +
    files.reduce((total, file) => total + file.size, 0) +
    directories.reduce(
      (total, directory) =>
        total +
        directory.entries.reduce((sum, entry) => sum + (entry.type === 'file' ? entry.size! : 0), 0),
      0,
    );
  if (calculatedBytes !== record.bytes) {
    throw new SnapshotError('the snapshot byte count does not match its contents');
  }
  return {
    formatVersion: SNAPSHOT_FORMAT,
    id: record.id,
    createdAt: record.createdAt,
    context,
    database: {
      size: database.size,
      sha256: database.sha256,
      ...mode,
    },
    directories,
    files,
    bytes: record.bytes,
  };
}

function assertDistinctPaths(paths: Array<{ label: string; path: string }>): void {
  for (let left = 0; left < paths.length; left += 1) {
    for (let right = left + 1; right < paths.length; right += 1) {
      const a = paths[left]!;
      const b = paths[right]!;
      if (inside(a.path, b.path) || inside(b.path, a.path)) {
        throw new SnapshotError(`${a.label} and ${b.label} overlap`);
      }
    }
  }
}

function assertNoOverlap(paths: string[], label: string): void {
  const resolved = paths.map(pathKey);
  for (let left = 0; left < resolved.length; left += 1) {
    for (let right = left + 1; right < resolved.length; right += 1) {
      if (inside(resolved[left]!, resolved[right]!) || inside(resolved[right]!, resolved[left]!)) {
        throw new SnapshotError(`${label} overlap`);
      }
    }
  }
}

interface CopiedDirectory {
  entries: SnapshotDirectoryEntry[];
  bytes: number;
}

function copyDirectoryContents(
  source: string,
  destination: string,
): CopiedDirectory {
  const entries: SnapshotDirectoryEntry[] = [];
  let bytes = 0;
  const visit = (currentSource: string, currentDestination: string, prefix: string): void => {
    const names = fs.readdirSync(currentSource).sort();
    for (const name of names) {
      const relative = prefix.length === 0 ? name : `${prefix}/${name}`;
      validateSegments(relative);
      const sourcePath = path.join(currentSource, name);
      const destinationPath = path.join(currentDestination, name);
      const stats = fs.lstatSync(sourcePath);
      if (stats.isSymbolicLink()) {
        throw new SnapshotError(`snapshot source contains a symbolic link: ${relative}`);
      }
      if (stats.isDirectory()) {
        fs.mkdirSync(destinationPath, { mode: 0o700 });
        entries.push({
          path: relative,
          type: 'directory',
          mode: cleanMode(stats.mode),
          uid: stats.uid,
          gid: stats.gid,
          mtimeMs: stats.mtimeMs,
        });
        visit(sourcePath, destinationPath, relative);
        continue;
      }
      if (!stats.isFile()) {
        throw new SnapshotError(`snapshot source contains a special file: ${relative}`);
      }
      const copied = copyFileHash(sourcePath, destinationPath, 0o600);
      entries.push({
        path: relative,
        type: 'file',
        size: copied.size,
        sha256: copied.sha256,
        mode: cleanMode(stats.mode),
        uid: stats.uid,
        gid: stats.gid,
        mtimeMs: stats.mtimeMs,
      });
      bytes += copied.size;
    }
  };
  visit(source, destination, '');
  return { entries, bytes };
}

function applyOwner(file: string, meta: { uid: number; gid: number }): void {
  const uid = typeof process.geteuid === 'function' ? process.geteuid() : -1;
  const gid = typeof process.getegid === 'function' ? process.getegid() : -1;
  if (uid !== 0) {
    const groups = typeof process.getgroups === 'function' ? process.getgroups() : [gid];
    if (meta.uid !== uid || (meta.gid !== gid && !groups.includes(meta.gid))) {
      throw new SnapshotError('restoring this snapshot requires root because its ownership differs');
    }
    if (meta.gid !== gid) fs.chownSync(file, meta.uid, meta.gid);
    return;
  }
  fs.chownSync(file, meta.uid, meta.gid);
}

function setDirectoryMetadata(
  directory: string,
  meta: SnapshotMetadata,
  entries: SnapshotDirectoryEntry[],
  preserveOwnership: boolean,
): void {
  const byPath = new Map(entries.filter((entry) => entry.type === 'directory').map((entry) => [entry.path, entry]));
  const relativeDirectories = [...byPath.keys()].sort((a, b) => b.split('/').length - a.split('/').length);
  for (const relative of relativeDirectories) {
    const entry = byPath.get(relative)!;
    const full = path.join(directory, ...relative.split('/'));
    if (preserveOwnership) applyOwner(full, entry);
    fs.chmodSync(full, entry.mode);
    fs.utimesSync(full, new Date(entry.mtimeMs), new Date(entry.mtimeMs));
  }
  if (preserveOwnership) applyOwner(directory, meta);
  fs.chmodSync(directory, meta.mode);
  fs.utimesSync(directory, new Date(meta.mtimeMs), new Date(meta.mtimeMs));
}

function validateSourceNameSet(inputs: Array<{ name: string; path: string }>, label: string): void {
  const names = new Set<string>();
  for (const input of inputs) {
    safeName(input.name, label);
    if (names.has(input.name)) throw new SnapshotError(`${label} names must be unique`);
    names.add(input.name);
  }
}

/**
 * Create a snapshot. The caller must have stopped the application and any other writer;
 * the SQLite backup itself is consistent, but files cannot be frozen atomically by this
 * module. The completed directory appears only after manifest.json is durable.
 */
export async function createSnapshot(input: SnapshotInput): Promise<SnapshotResult> {
  const destination = assertAbsolute('snapshot destination', input.destination);
  const databasePath = assertAbsolute('database path', input.databasePath);
  const directories = (input.directories ?? []).map((source) => ({
    name: source.name,
    path: assertAbsolute(`directory ${source.name}`, source.path),
  }));
  const files = (input.files ?? []).map((source) => ({
    name: source.name,
    path: assertAbsolute(`file ${source.name}`, source.path),
  }));
  validateSourceNameSet(directories, 'directory source');
  validateSourceNameSet(files, 'file source');
  const databaseStats = sourceStat(databasePath, 'database');
  if (!databaseStats.isFile()) throw new SnapshotError('database path is not a file');
  const sourcePaths = [
    { label: 'database', path: databasePath },
    ...directories.map((source) => ({ label: `directory ${source.name}`, path: source.path })),
    ...files.map((source) => ({ label: `file ${source.name}`, path: source.path })),
  ];
  assertDistinctPaths(sourcePaths);
  for (const source of sourcePaths) {
    if (inside(source.path, destination)) {
      throw new SnapshotError(`snapshot destination is inside ${source.label}`);
    }
  }
  for (const source of directories) {
    const stats = sourceStat(source.path, `directory ${source.name}`);
    if (!stats.isDirectory()) throw new SnapshotError(`directory ${source.name} is not a directory`);
  }
  for (const source of files) {
    const stats = sourceStat(source.path, `file ${source.name}`);
    if (!stats.isFile()) throw new SnapshotError(`file ${source.name} is not a regular file`);
  }
  const context: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.context ?? {})) {
    if (key.length === 0 || key.length > 64 || value.length > 512) {
      throw new SnapshotError('snapshot context is invalid');
    }
    context[key] = value;
  }
  const createdAt = nowOr(input.createdAt);
  const id = input.id ?? crypto.randomUUID();
  if (id.length === 0 || id.length > 128) throw new SnapshotError('snapshot id is invalid');
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (lstatOrNull(destination)) throw new SnapshotError('snapshot destination already exists');
  const temporary = path.join(
    parent,
    `.${path.basename(destination)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  fs.mkdirSync(temporary, { mode: 0o700 });
  try {
    fs.chmodSync(temporary, 0o700);
    const manifest: SnapshotManifest = {
      formatVersion: SNAPSHOT_FORMAT,
      id,
      createdAt: createdAt.toISOString(),
      context,
      database: {
        size: 0,
        sha256: '',
        mode: cleanMode(databaseStats.mode),
        uid: databaseStats.uid,
        gid: databaseStats.gid,
        mtimeMs: databaseStats.mtimeMs,
      },
      directories: [],
      files: [],
      bytes: 0,
    };

    const snapshotDatabase = path.join(temporary, SNAPSHOT_DATABASE);
    const source = new DatabaseSync(databasePath, { readOnly: true });
    try {
      await backup(source, snapshotDatabase);
    } finally {
      source.close();
    }
    const snapshotDb = new DatabaseSync(snapshotDatabase);
    try {
      snapshotDb.exec('PRAGMA journal_mode = DELETE;');
      const check = snapshotDb.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
      if (check.length !== 1 || check[0]?.integrity_check !== 'ok') {
        throw new SnapshotError('the database snapshot failed its integrity check');
      }
    } finally {
      snapshotDb.close();
    }
    fs.chmodSync(snapshotDatabase, 0o600);
    fs.utimesSync(snapshotDatabase, new Date(databaseStats.mtimeMs), new Date(databaseStats.mtimeMs));
    manifest.database.size = fs.statSync(snapshotDatabase).size;
    manifest.database.sha256 = digestFile(snapshotDatabase);
    manifest.bytes += manifest.database.size;

    if (directories.length > 0) fs.mkdirSync(path.join(temporary, 'data'), { mode: 0o700 });
    for (const source of directories) {
      const target = path.join(temporary, 'data', source.name);
      fs.mkdirSync(target, { mode: 0o700 });
      fs.chmodSync(target, 0o700);
      const copied = copyDirectoryContents(source.path, target);
      const stats = fs.statSync(source.path);
      manifest.directories.push({
        name: source.name,
        entries: copied.entries,
        mode: cleanMode(stats.mode),
        uid: stats.uid,
        gid: stats.gid,
        mtimeMs: stats.mtimeMs,
      });
      manifest.bytes += copied.bytes;
      setDirectoryMetadata(
        target,
        { mode: 0o700, uid: stats.uid, gid: stats.gid, mtimeMs: stats.mtimeMs },
        copied.entries,
        false,
      );
    }

    if (files.length > 0) fs.mkdirSync(path.join(temporary, 'files'), { mode: 0o700 });
    for (const source of files) {
      const stats = fs.statSync(source.path);
      const target = path.join(temporary, 'files', source.name);
      const copied = copyFileHash(source.path, target, 0o600);
      manifest.files.push({
        name: source.name,
        size: copied.size,
        sha256: copied.sha256,
        mode: cleanMode(stats.mode),
        uid: stats.uid,
        gid: stats.gid,
        mtimeMs: stats.mtimeMs,
      });
      manifest.bytes += copied.size;
    }

    const manifestBytes = writeManifest(path.join(temporary, SNAPSHOT_MANIFEST), manifest);
    fsyncTree(temporary);
    fs.renameSync(temporary, destination);
    fsyncDirectory(parent);
    return {
      manifest,
      manifestSha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
    };
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

function assertSnapshotDatabaseFile(file: string, expected: SnapshotDatabaseManifest): void {
  const stats = lstatOrNull(file);
  if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
    throw new SnapshotError('the snapshot database is missing');
  }
  if (stats.size !== expected.size || digestFile(file) !== expected.sha256) {
    throw new SnapshotError('the snapshot database does not match its manifest');
  }
  const header = Buffer.alloc(100);
  const descriptor = fs.openSync(file, 'r');
  try {
    const read = fs.readSync(descriptor, header, 0, header.length, 0);
    if (read < 100 || header.subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') {
      throw new SnapshotError('the snapshot database is not a SQLite database');
    }
    if (header[18] !== 1 || header[19] !== 1) {
      throw new SnapshotError('the snapshot database is not a single-file (non-WAL) database');
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

function verifyDirectoryTree(
  root: string,
  manifest: SnapshotDirectoryManifest,
): void {
  const stats = lstatOrNull(root);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new SnapshotError(`the snapshot directory ${manifest.name} is missing`);
  }
  const expected = new Map(manifest.entries.map((entry) => [entry.path, entry]));
  const actual = new Set<string>();
  const visit = (directory: string, prefix: string): void => {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix.length === 0 ? name : `${prefix}/${name}`;
      validateSegments(relative);
      actual.add(relative);
      const file = path.join(directory, name);
      const entryStats = fs.lstatSync(file);
      if (entryStats.isSymbolicLink()) {
        throw new SnapshotError('the snapshot contains a symbolic link');
      }
      const expectedEntry = expected.get(relative);
      if (!expectedEntry) throw new SnapshotError('the snapshot has an unexpected file');
      if (expectedEntry.type === 'directory') {
        if (!entryStats.isDirectory()) throw new SnapshotError(`snapshot entry ${relative} is not a directory`);
        visit(file, relative);
      } else {
        if (!entryStats.isFile()) throw new SnapshotError(`snapshot entry ${relative} is not a file`);
        if (entryStats.size !== expectedEntry.size || digestFile(file) !== expectedEntry.sha256) {
          throw new SnapshotError(`snapshot entry ${relative} does not match its manifest`);
        }
      }
    }
  };
  visit(root, '');
  if (actual.size !== expected.size) {
    throw new SnapshotError('the snapshot is missing a file');
  }
}

/**
 * Verify every byte and the database structure before it is trusted for restoration.
 * The manifest has no self-authentication; a controller may pin the digest it recorded
 * when the snapshot was accepted via expectedManifestSha256.
 */
export function verifySnapshot(snapshotDirectory: string, options: SnapshotVerifyOptions = {}): SnapshotManifest {
  const directory = assertAbsolute('snapshot directory', snapshotDirectory);
  const rootStats = sourceStat(directory, 'snapshot directory');
  if (!rootStats.isDirectory()) throw new SnapshotError('snapshot path is not a directory');
  const manifestFile = path.join(directory, SNAPSHOT_MANIFEST);
  const manifestStats = sourceStat(manifestFile, 'snapshot manifest');
  if (!manifestStats.isFile() || manifestStats.size > 32 * 1024 * 1024) {
    throw new SnapshotError('the snapshot manifest is not a regular file');
  }
  const manifestBytes = fs.readFileSync(manifestFile);
  if (
    options.expectedManifestSha256 !== undefined &&
    crypto.createHash('sha256').update(manifestBytes).digest('hex') !== options.expectedManifestSha256
  ) {
    throw new SnapshotError('the snapshot manifest does not match the recorded digest');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  } catch {
    throw new SnapshotError('the snapshot manifest is not valid JSON');
  }
  const manifest = validateManifest(raw);
  const allowed = new Set<string>([SNAPSHOT_MANIFEST, SNAPSHOT_DATABASE]);
  if (manifest.directories.length > 0) allowed.add('data');
  if (manifest.files.length > 0) allowed.add('files');
  for (const entry of fs.readdirSync(directory)) {
    if (!allowed.has(entry)) throw new SnapshotError('the snapshot contains an unexpected file');
  }
  const databaseFile = path.join(directory, SNAPSHOT_DATABASE);
  assertSnapshotDatabaseFile(databaseFile, manifest.database);
  if (options.checkDatabase !== false) {
    const db = new DatabaseSync(databaseFile, { readOnly: true });
    try {
      const rows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
      if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') {
        throw new SnapshotError('the snapshot database failed its integrity check');
      }
    } finally {
      db.close();
    }
  }
  if (manifest.directories.length > 0) {
    const dataRoot = path.join(directory, 'data');
    const stats = lstatOrNull(dataRoot);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw new SnapshotError('the snapshot data directory is missing');
    }
    const expected = new Set(manifest.directories.map((item) => item.name));
    for (const name of fs.readdirSync(dataRoot)) {
      if (!expected.has(name)) throw new SnapshotError('the snapshot data directory has an unexpected entry');
    }
  }
  if (manifest.files.length > 0) {
    const filesRoot = path.join(directory, 'files');
    const stats = lstatOrNull(filesRoot);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw new SnapshotError('the snapshot files directory is missing');
    }
    const expected = new Set(manifest.files.map((item) => item.name));
    for (const name of fs.readdirSync(filesRoot)) {
      if (!expected.has(name)) throw new SnapshotError('the snapshot files directory has an unexpected entry');
    }
  }
  for (const directoryManifest of manifest.directories) {
    verifyDirectoryTree(path.join(directory, 'data', directoryManifest.name), directoryManifest);
  }
  for (const fileManifest of manifest.files) {
    const file = path.join(directory, 'files', fileManifest.name);
    const stats = lstatOrNull(file);
    if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
      throw new SnapshotError(`snapshot file ${fileManifest.name} is missing`);
    }
    if (stats.size !== fileManifest.size || digestFile(file) !== fileManifest.sha256) {
      throw new SnapshotError(`snapshot file ${fileManifest.name} does not match its manifest`);
    }
  }
  return manifest;
}

function assertRestoreTarget(value: unknown, label: string): string {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new SnapshotError(`${label} must be an absolute path`);
  }
  const resolved = path.resolve(value);
  if (resolved === path.parse(resolved).root) throw new SnapshotError(`${label} must not be the filesystem root`);
  return resolved;
}

function assertParentDirectory(file: string, label: string): void {
  const parent = path.dirname(file);
  const stats = lstatOrNull(parent);
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
    throw new SnapshotError(`${label} parent directory must already exist and not be a symbolic link`);
  }
}

interface StagedTarget {
  finalPath: string;
  path: string;
}

function stagedPathFor(target: string, token: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.restore-${token}.tmp`);
}

function writeStagedFile(
  source: string,
  target: string,
  expected: { sha256: string; mode: number; uid: number; gid: number; mtimeMs: number },
): void {
  const copied = copyFileHash(source, target, 0o600);
  if (copied.sha256 !== expected.sha256) {
    throw new SnapshotError('the snapshot changed while it was being restored');
  }
  applyOwner(target, expected);
  fs.chmodSync(target, expected.mode);
  fs.utimesSync(target, new Date(expected.mtimeMs), new Date(expected.mtimeMs));
}

function existingTargetType(file: string, label: string): 'file' | 'directory' | undefined {
  const stats = lstatOrNull(file);
  if (!stats) return undefined;
  if (stats.isSymbolicLink()) throw new SnapshotError(`${label} must not be a symbolic link`);
  if (stats.isFile()) return 'file';
  if (stats.isDirectory()) return 'directory';
  throw new SnapshotError(`${label} is not a regular file or directory`);
}

/**
 * Restore a verified snapshot into targets chosen by the caller. The caller must have
 * stopped every writer. All content is staged beside its target and fsynced before the
 * first current file is moved; a failure while swapping puts the old files back. The
 * old files are deleted after success, so a caller wanting a restored-rollback point
 * must take a snapshot of the current installation first. Power-loss recovery during
 * the swap belongs to the controller journal, not this synchronous function.
 */
export function restoreSnapshot(
  snapshotDirectory: string,
  targets: RestoreTargets,
): RestoreResult {
  const directory = assertAbsolute('snapshot directory', snapshotDirectory);
  const manifest = verifySnapshot(directory);
  const databasePath = assertRestoreTarget(targets.databasePath, 'database target');
  const directories = Object.entries(targets.directories ?? {}).map(([name, target]) => ({
    name,
    target: assertRestoreTarget(target, `directory target ${name}`),
  }));
  const files = Object.entries(targets.files ?? {}).map(([name, target]) => ({
    name,
    target: assertRestoreTarget(target, `file target ${name}`),
  }));
  if (
    directories.length !== manifest.directories.length ||
    directories.some((entry) => !manifest.directories.some((item) => item.name === entry.name))
  ) {
    throw new SnapshotError('every snapshot directory needs exactly one restore target');
  }
  if (
    files.length !== manifest.files.length ||
    files.some((entry) => !manifest.files.some((item) => item.name === entry.name))
  ) {
    throw new SnapshotError('every snapshot file needs exactly one restore target');
  }
  const allTargets = [
    databasePath,
    ...directories.map((entry) => entry.target),
    ...files.map((entry) => entry.target),
  ];
  assertNoOverlap(allTargets, 'restore targets');
  for (const target of allTargets) {
    if (inside(directory, target) || inside(target, directory)) {
      throw new SnapshotError('a restore target overlaps the snapshot itself');
    }
  }
  assertParentDirectory(databasePath, 'database target');
  if (existingTargetType(databasePath, 'database target') === 'directory') {
    throw new SnapshotError('the database target is a directory');
  }
  for (const entry of directories) {
    assertParentDirectory(entry.target, `directory target ${entry.name}`);
    if (existingTargetType(entry.target, `directory target ${entry.name}`) === 'file') {
      throw new SnapshotError(`directory target ${entry.name} is a file`);
    }
  }
  for (const entry of files) {
    assertParentDirectory(entry.target, `file target ${entry.name}`);
    if (existingTargetType(entry.target, `file target ${entry.name}`) === 'directory') {
      throw new SnapshotError(`file target ${entry.name} is a directory`);
    }
  }

  const token = crypto.randomBytes(8).toString('hex');
  const staged: StagedTarget[] = [];
  const stagingPaths: string[] = [];
  const databaseSides = ['-wal', '-shm', '-journal'].map((suffix) => `${databasePath}${suffix}`);
  for (const side of databaseSides) {
    const sideStats = lstatOrNull(side);
    if (sideStats?.isDirectory()) throw new SnapshotError('a database sidecar path is a directory');
  }
  try {
    const directoryManifests = new Map(manifest.directories.map((entry) => [entry.name, entry]));
    for (const entry of directories) {
      const directoryManifest = directoryManifests.get(entry.name)!;
      const staging = stagedPathFor(entry.target, token);
      if (lstatOrNull(staging)) throw new SnapshotError('a restore staging path already exists');
      stagingPaths.push(staging);
      fs.mkdirSync(staging, { mode: 0o700 });
      const sourceRoot = path.join(directory, 'data', entry.name);
      const ordered = [...directoryManifest.entries].sort(
        (a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path),
      );
      for (const item of ordered) {
        const targetFile = path.join(staging, ...item.path.split('/'));
        if (item.type === 'directory') {
          fs.mkdirSync(targetFile, { recursive: true, mode: 0o700 });
          continue;
        }
        fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });
        const source = path.join(sourceRoot, ...item.path.split('/'));
        writeStagedFile(source, targetFile, {
          sha256: item.sha256!,
          mode: item.mode,
          uid: item.uid,
          gid: item.gid,
          mtimeMs: item.mtimeMs,
        });
      }
      setDirectoryMetadata(staging, directoryManifest, directoryManifest.entries, true);
      fsyncTree(staging);
      staged.push({ finalPath: entry.target, path: staging });
    }
    for (const entry of files) {
      const fileManifest = manifest.files.find((item) => item.name === entry.name)!;
      const staging = stagedPathFor(entry.target, token);
      if (lstatOrNull(staging)) throw new SnapshotError('a restore staging path already exists');
      stagingPaths.push(staging);
      writeStagedFile(path.join(directory, 'files', entry.name), staging, {
        sha256: fileManifest.sha256,
        mode: fileManifest.mode,
        uid: fileManifest.uid,
        gid: fileManifest.gid,
        mtimeMs: fileManifest.mtimeMs,
      });
      staged.push({ finalPath: entry.target, path: staging });
    }
    const databaseStaging = stagedPathFor(databasePath, token);
    if (lstatOrNull(databaseStaging)) throw new SnapshotError('a restore staging path already exists');
    stagingPaths.push(databaseStaging);
    writeStagedFile(path.join(directory, SNAPSHOT_DATABASE), databaseStaging, {
      sha256: manifest.database.sha256,
      mode: manifest.database.mode,
      uid: manifest.database.uid,
      gid: manifest.database.gid,
      mtimeMs: manifest.database.mtimeMs,
    });
    staged.push({ finalPath: databasePath, path: databaseStaging });
  } catch (error) {
    for (const staging of stagingPaths) fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  const backupToken = crypto.randomBytes(8).toString('hex');
  const backups: Array<{ original: string; backup: string }> = [];
  const installed: string[] = [];
  const toMove = [...staged.map((item) => item.finalPath), ...databaseSides];
  try {
    for (const original of toMove) {
      if (!lstatOrNull(original)) continue;
      const backup = path.join(
        path.dirname(original),
        `.${path.basename(original)}.restore-old-${backupToken}.tmp`,
      );
      if (lstatOrNull(backup)) throw new SnapshotError('a restore backup path already exists');
      fs.renameSync(original, backup);
      backups.push({ original, backup });
    }
    for (const item of staged) {
      fs.renameSync(item.path, item.finalPath);
      installed.push(item.finalPath);
      fsyncDirectory(path.dirname(item.finalPath));
    }
  } catch (error) {
    for (const file of installed.reverse()) {
      try {
        fs.rmSync(file, { recursive: true, force: true });
      } catch {
        // Keep trying the other targets.
      }
    }
    for (const item of backups.reverse()) {
      try {
        fs.renameSync(item.backup, item.original);
      } catch {
        // A failed undo is reported below; the files remain at their backup path.
      }
    }
    for (const staging of stagingPaths) fs.rmSync(staging, { recursive: true, force: true });
    throw new SnapshotError(
      `the restore failed while switching files: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  for (const item of backups) {
    try {
      fs.rmSync(item.backup, { recursive: true, force: true });
    } catch {
      // The restore is already complete; a leftover backup is safer than a false failure.
    }
  }
  for (const item of staged) fsyncDirectory(path.dirname(item.finalPath));
  return {
    snapshotId: manifest.id,
    restoredDirectories: directories.length,
    restoredFiles: files.length + 1,
    bytes: manifest.bytes,
  };
}
