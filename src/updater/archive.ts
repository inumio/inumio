import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { UPDATE_PACKAGE_FORMAT } from '../shared/updater.js';
import {
  loadReleaseTree,
  RELEASE_MANIFEST_FILE,
  type LoadedRelease,
  type ReleaseManifest,
  type ReleaseTreeSummary,
} from './release.js';

/**
 * Extract a Linux .tar.gz release without running tar or following any entry's links.
 * Only regular files, directories and symlinks are accepted. Symlinks are created after
 * every regular file, so no write can pass through a link present in the archive. The
 * caller must run this in the unprivileged fetch worker; the verified tree is not an
 * installation and its file modes are deliberately not trusted.
 */
export const PACKAGE_FORMAT = UPDATE_PACKAGE_FORMAT;
const BLOCK = 512;
const COPY_CHUNK = 64 * 1024;
const DEFAULT_MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const DEFAULT_MAX_EXTRACTED_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 500_000;
const MAX_LONG_METADATA = 64 * 1024;
const MAX_PATH = 4096;
const MAX_DEPTH = 64;

export class PackageArchiveError extends Error {
  readonly code: 'archive_invalid' | 'archive_limit' | 'archive_unsupported';

  constructor(
    code: 'archive_invalid' | 'archive_limit' | 'archive_unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'PackageArchiveError';
    this.code = code;
  }
}

export interface ReleaseArchiveOptions {
  trustedKeys: import('../shared/updater.js').UpdateTrustedKey[];
  now?: Date;
  maxArchiveBytes?: number;
  maxExtractedBytes?: number;
  maxDecompressedBytes?: number;
  maxEntries?: number;
}

export interface ExtractedRelease {
  /** Directory containing exactly the verified release root. Owned by the caller. */
  workspaceRoot: string;
  /** The verified release root inside workspaceRoot. */
  releaseRoot: string;
  topLevelName: string;
  archiveBytes: number;
  archiveSha256: string;
  manifest: ReleaseManifest;
  manifestSha256: string;
  tree: ReleaseTreeSummary;
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function hashFile(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

class ByteQueue {
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private readonly iterator: AsyncIterator<Buffer>;
  private total = 0;

  constructor(source: AsyncIterable<Buffer>, private readonly maxBytes: number) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  private async fill(count: number): Promise<void> {
    while (this.buffer.length < count && !this.ended) {
      let next: IteratorResult<Buffer>;
      try {
        next = await this.iterator.next();
      } catch {
        throw new PackageArchiveError('archive_invalid', 'the release archive could not be decompressed');
      }
      if (next.done) {
        this.ended = true;
        break;
      }
        const chunk: Buffer = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      if (chunk.length === 0) continue;
      this.total += chunk.length;
      if (this.total > this.maxBytes) {
        throw new PackageArchiveError('archive_limit', 'the release archive expands beyond the configured limit');
      }
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    }
  }

  async read(count: number): Promise<Buffer> {
    if (!Number.isSafeInteger(count) || count < 0) throw new PackageArchiveError('archive_invalid', 'invalid tar read');
    await this.fill(count);
    if (this.buffer.length < count) {
      throw new PackageArchiveError('archive_invalid', 'the release archive is truncated');
    }
    const value = Buffer.from(this.buffer.subarray(0, count));
    this.buffer = this.buffer.subarray(count);
    return value;
  }

  /** Consume the rest of the gzip stream, requiring only tar end padding. */
  async drainZero(): Promise<void> {
    if (this.buffer.some((byte) => byte !== 0)) {
      throw new PackageArchiveError('archive_invalid', 'the release archive has data after its end marker');
    }
    this.buffer = Buffer.alloc(0);
    for (;;) {
      let next: IteratorResult<Buffer>;
      try {
        next = await this.iterator.next();
      } catch {
        throw new PackageArchiveError('archive_invalid', 'the release archive could not be decompressed');
      }
      if (next.done) break;
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      if (chunk.some((byte) => byte !== 0)) {
        throw new PackageArchiveError('archive_invalid', 'the release archive has data after its end marker');
      }
    }
  }
}

function parseOctal(field: Buffer, label: string): number {
  let start = 0;
  let end = field.length;
  while (start < end && (field[start] === 0 || field[start] === 0x20)) start += 1;
  while (end > start && (field[end - 1] === 0 || field[end - 1] === 0x20)) end -= 1;
  if (start === end) return 0;
  if (field[start]! & 0x80) {
    throw new PackageArchiveError('archive_unsupported', `${label} uses a base-256 tar number`);
  }
  let value = 0;
  for (let index = start; index < end; index += 1) {
    const byte = field[index]!;
    if (byte < 0x30 || byte > 0x37) {
      throw new PackageArchiveError('archive_invalid', `${label} is not an octal tar field`);
    }
    value = value * 8 + (byte - 0x30);
    if (!Number.isSafeInteger(value)) {
      throw new PackageArchiveError('archive_limit', `${label} is too large`);
    }
  }
  return value;
}

function cstring(buffer: Buffer, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && buffer[end] !== 0) end += 1;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(start, end));
  } catch {
    throw new PackageArchiveError('archive_invalid', 'a tar name is not valid UTF-8');
  }
}

function tarChecksum(header: Buffer): number {
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index]!;
  }
  return sum;
}

function parseSegments(value: string, label: string): string[] {
  if (value.length === 0 || value.length > MAX_PATH) {
    throw new PackageArchiveError('archive_invalid', `${label} is empty or too long`);
  }
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) {
    throw new PackageArchiveError('archive_invalid', `${label} is not a portable relative path`);
  }
  const parts = value.split('/');
  if (parts.length > MAX_DEPTH) {
    throw new PackageArchiveError('archive_invalid', `${label} is too deep`);
  }
  for (const part of parts) {
    if (part.length === 0 || part === '.' || part === '..' || part.includes('\0') || /[\u0000-\u001f]/.test(part)) {
      throw new PackageArchiveError('archive_invalid', `${label} has an unsafe segment`);
    }
  }
  return parts;
}

interface SymlinkEntry {
  path: string;
  target: string;
}

interface ArchiveReaderOptions {
  root: string;
  maxExtractedBytes: number;
  maxEntries: number;
}

interface ArchiveReaderResult {
  topLevelName: string;
}

async function readArchive(reader: ByteQueue, options: ArchiveReaderOptions): Promise<ArchiveReaderResult> {
  const kinds = new Map<string, 'dir' | 'file' | 'symlink'>();
  const links: SymlinkEntry[] = [];
  let topLevelName: string | undefined;
  let pendingName: string | undefined;
  let pendingLink: string | undefined;
  let records = 0;
  let extractedBytes = 0;

  const ensureParents = (segments: string[]): void => {
    let relative = '';
    for (const segment of segments.slice(0, -1)) {
      relative = relative.length === 0 ? segment : `${relative}/${segment}`;
      const existing = kinds.get(relative);
      if (existing && existing !== 'dir') {
        throw new PackageArchiveError('archive_invalid', 'an archive file is underneath a non-directory entry');
      }
      if (!existing) {
        fs.mkdirSync(path.join(options.root, ...relative.split('/')), { mode: 0o700 });
        kinds.set(relative, 'dir');
      }
    }
  };

  const place = (segments: string[], kind: 'dir' | 'file' | 'symlink'): void => {
    const archivePath = segments.join('/');
    if (segments.length === 1) {
      if (kind !== 'dir') {
        throw new PackageArchiveError('archive_invalid', 'the archive must have one top-level directory');
      }
      if (topLevelName && topLevelName !== segments[0]) {
        throw new PackageArchiveError('archive_invalid', 'the archive has more than one top-level directory');
      }
    }
    if (!topLevelName) topLevelName = segments[0];
    if (segments[0] !== topLevelName) {
      throw new PackageArchiveError('archive_invalid', 'the archive has more than one top-level directory');
    }
    const existing = kinds.get(archivePath);
    if (existing) {
      if (kind === 'dir' && existing === 'dir') return;
      throw new PackageArchiveError('archive_invalid', `the archive repeats or conflicts at ${archivePath}`);
    }
    ensureParents(segments);
    if (kind === 'dir') {
      fs.mkdirSync(path.join(options.root, ...segments), { mode: 0o700 });
    }
    kinds.set(archivePath, kind);
  };

  for (;;) {
    const header = await reader.read(BLOCK);
    if (header.every((byte) => byte === 0)) {
      await reader.drainZero();
      break;
    }
    if (tarChecksum(header) !== parseOctal(header.subarray(148, 156), 'tar checksum')) {
      throw new PackageArchiveError('archive_invalid', 'a tar header has an invalid checksum');
    }
    const size = parseOctal(header.subarray(124, 136), 'tar size');
    if (size > Number.MAX_SAFE_INTEGER) throw new PackageArchiveError('archive_limit', 'a tar entry is too large');
    const type = String.fromCharCode(header[156] ?? 0);
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;

    records += 1;
    if (records > options.maxEntries) {
      throw new PackageArchiveError('archive_limit', 'the release archive has too many entries');
    }
    if (type === 'L' || type === 'K') {
      if (size === 0 || size > MAX_LONG_METADATA) {
        throw new PackageArchiveError('archive_limit', 'a GNU long name is too large');
      }
      const data = await reader.read(size);
      await reader.read(padding);
      let end = data.length;
      while (end > 0 && data[end - 1] === 0) end -= 1;
      let value: string;
      try {
        value = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, end));
      } catch {
        throw new PackageArchiveError('archive_invalid', 'a GNU long name is not valid UTF-8');
      }
      if (value.includes('\0')) throw new PackageArchiveError('archive_invalid', 'a GNU long name contains NUL');
      if (type === 'L') pendingName = value;
      else pendingLink = value;
      continue;
    }
    if (type === 'x' || type === 'g') {
      throw new PackageArchiveError('archive_unsupported', 'PAX tar headers are not accepted');
    }
    if (type !== '0' && type !== '\0' && type !== '2' && type !== '5') {
      throw new PackageArchiveError('archive_unsupported', `tar entry type ${JSON.stringify(type)} is not accepted`);
    }
    const headerName = cstring(header, 0, 100);
    // Only POSIX ustar has a prefix field here. GNU's old format uses these bytes for
    // other metadata and carries long names in L records instead.
    const prefix =
      header.subarray(257, 263).toString('latin1') === 'ustar\0'
        ? cstring(header, 345, 155)
        : '';
    let rawName = pendingName ?? (prefix.length > 0 && headerName.length > 0 ? `${prefix}/${headerName}` : headerName);
    if (prefix.length > 0 && headerName.length === 0) {
      throw new PackageArchiveError('archive_invalid', 'a tar entry has a prefix but no name');
    }
    pendingName = undefined;
    const linkname = pendingLink ?? cstring(header, 157, 100);
    pendingLink = undefined;
    if (rawName.length === 0) throw new PackageArchiveError('archive_invalid', 'a tar entry has no name');
    const isDirectory = type === '5';
    if (isDirectory && rawName.endsWith('/')) rawName = rawName.slice(0, -1);
    if (!isDirectory && rawName.endsWith('/')) {
      throw new PackageArchiveError('archive_invalid', 'a non-directory tar entry ends with a slash');
    }
    if (isDirectory && size !== 0) {
      throw new PackageArchiveError('archive_invalid', 'a directory tar entry has data');
    }
    const segments = parseSegments(rawName, 'tar entry name');
    if (type === '2') {
      if (size !== 0) throw new PackageArchiveError('archive_invalid', 'a symlink tar entry has data');
      if (
        linkname.length === 0 ||
        linkname.length > MAX_PATH ||
        /[\u0000-\u001f]/.test(linkname) ||
        linkname.includes('\\')
      ) {
        throw new PackageArchiveError('archive_invalid', 'a symlink target is empty, too long or unsafe');
      }
      place(segments, 'symlink');
      if (segments.length === 1) {
        throw new PackageArchiveError('archive_invalid', 'the top-level archive entry cannot be a symlink');
      }
      const relative = segments.slice(1).join('/');
      if (linkname.startsWith('/') || linkname.includes('\\') || linkname.includes('\0')) {
        throw new PackageArchiveError('archive_invalid', 'a symlink target is not a portable relative path');
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), linkname));
      if (resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/')) {
        throw new PackageArchiveError('archive_invalid', 'a symlink target escapes the release root');
      }
      links.push({ path: segments.join('/'), target: linkname });
      continue;
    }
    if (type === '5') {
      place(segments, 'dir');
      continue;
    }
    if (segments.length === 1) {
      throw new PackageArchiveError('archive_invalid', 'the top-level archive entry must be a directory');
    }
    if (extractedBytes + size > options.maxExtractedBytes) {
      throw new PackageArchiveError('archive_limit', 'the release archive expands beyond the configured limit');
    }
    place(segments, 'file');
    const destination = path.join(options.root, ...segments);
    const descriptor = fs.openSync(destination, 'wx', 0o600);
    try {
      let remaining = size;
      while (remaining > 0) {
        const chunk = await reader.read(Math.min(COPY_CHUNK, remaining));
        let offset = 0;
        while (offset < chunk.length) {
          offset += fs.writeSync(descriptor, chunk, offset, chunk.length - offset);
        }
        remaining -= chunk.length;
      }
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    if (padding > 0) await reader.read(padding);
    extractedBytes += size;
  }
  if (!topLevelName) throw new PackageArchiveError('archive_invalid', 'the release archive is empty');
  if (pendingName !== undefined || pendingLink !== undefined) {
    throw new PackageArchiveError('archive_invalid', 'the release archive ends with a dangling long-name record');
  }
  // Every regular file and directory now exists and no symlink has been created.
  for (const link of links) {
    const destination = path.join(options.root, ...link.path.split('/'));
    fs.symlinkSync(link.target, destination);
  }
  return { topLevelName };
}

/**
 * Extract and verify one release archive into a fresh private workspace. The archive is
 * parsed as a stream; no tar utility is invoked and no link is followed. After the
 * archive is closed and all links are placed, the complete tree must match the signed
 * release manifest. Any failure removes the workspace.
 */
export async function extractReleasePackage(
  archivePath: string,
  workspace: string,
  options: ReleaseArchiveOptions,
): Promise<ExtractedRelease> {
  const archive = path.resolve(archivePath);
  const base = path.resolve(workspace);
  const stats = lstat(archive);
  if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
    throw new PackageArchiveError('archive_invalid', 'the release archive is missing or not a regular file');
  }
  const maxArchive = options.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  const maxExtracted = options.maxExtractedBytes ?? DEFAULT_MAX_EXTRACTED_BYTES;
  const maxDecompressed =
    options.maxDecompressedBytes ?? maxExtracted + 512 * 1024 * 1024;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (stats.size > maxArchive) {
    throw new PackageArchiveError('archive_limit', 'the release archive is larger than the configured limit');
  }
  const baseStats = lstat(base);
  if (!baseStats || !baseStats.isDirectory() || baseStats.isSymbolicLink()) {
    throw new PackageArchiveError('archive_invalid', 'the extraction workspace must be a directory');
  }
  const extractionRoot = fs.mkdtempSync(path.join(base, 'release-'));
  fs.chmodSync(extractionRoot, 0o700);
  let source: fs.ReadStream | undefined;
  let gunzip: ReturnType<typeof createGunzip> | undefined;
  try {
    source = fs.createReadStream(archive);
    gunzip = createGunzip();
    source.on('error', (error) => gunzip?.destroy(error));
    source.pipe(gunzip);
    const queue = new ByteQueue(gunzip, maxDecompressed);
    const { topLevelName } = await readArchive(queue, {
      root: extractionRoot,
      maxExtractedBytes: maxExtracted,
      maxEntries,
    });
    const rootEntries = fs.readdirSync(extractionRoot);
    if (rootEntries.length !== 1 || rootEntries[0] !== topLevelName) {
      throw new PackageArchiveError('archive_invalid', 'the release archive must contain exactly one top-level directory');
    }
    const releaseRoot = path.join(extractionRoot, topLevelName);
    const rootStats = lstat(releaseRoot);
    if (!rootStats || !rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      throw new PackageArchiveError('archive_invalid', 'the release top-level entry is not a directory');
    }
    const loaded: LoadedRelease = loadReleaseTree(releaseRoot, {
      trustedKeys: options.trustedKeys,
      ...(options.now ? { now: options.now } : {}),
    });
    if (!loaded.tree) throw new PackageArchiveError('archive_invalid', 'the release tree was not verified');
    const archiveSha256 = await hashFile(archive);
    return {
      workspaceRoot: extractionRoot,
      releaseRoot,
      topLevelName,
      archiveBytes: stats.size,
      archiveSha256,
      manifest: loaded.manifest,
      manifestSha256: loaded.manifestSha256,
      tree: loaded.tree,
    };
  } catch (error) {
    try {
      gunzip?.destroy();
    } catch {
      // The original error is the useful one.
    }
    try {
      source?.destroy();
    } catch {
      // The original error is the useful one.
    }
    fs.rmSync(extractionRoot, { recursive: true, force: true });
    throw error;
  }
}
