import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateUploadView } from '../shared/updater.js';

export class UploadError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'UploadError';
    this.status = status;
    this.code = code;
  }
}

interface UploadRecord {
  formatVersion: 1;
  uploadId: string;
  name: string;
  size: number;
  chunkSize: number;
  createdAt: string;
}

const UPLOAD_ID = /^[A-Za-z0-9][A-Za-z0-9-]{15,63}$/;
export const UPLOAD_CHUNK_BYTES = 1024 * 1024;

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function atomicWrite(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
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
        // Leave the original failure as the result.
      }
    }
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // The temporary file may never have been created.
    }
  }
}

/**
 * Resumable package upload staging for the web administrator. Bytes are written only by
 * sequential, offset-checked chunks; a completed archive is still untrusted until the
 * release manifest and every file have been verified by the extraction step.
 */
export class UpdateUploadStore {
  private readonly root: string;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: { root: string; maxPackageBytes: number; ttlMs?: number }) {
    this.root = path.resolve(options.root);
    this.maxBytes = options.maxPackageBytes;
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 0) {
      throw new Error('the upload retention must be non-negative');
    }
  }

  /**
   * Remove abandoned partial uploads and crashed download temporaries. A recent session
   * stays resumable; a session older than the retention is removed with its partial bytes.
   */
  cleanup(now = Date.now()): number {
    let entries: string[];
    try {
      entries = fs.readdirSync(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    const recentRecords = new Set<string>();
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.root, name);
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(file);
      } catch {
        continue;
      }
      if (!stats.isFile() || stats.isSymbolicLink()) continue;
      let recordedAge = now - stats.mtimeMs;
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { createdAt?: unknown };
        const created = typeof raw.createdAt === 'string' ? Date.parse(raw.createdAt) : Number.NaN;
        if (Number.isFinite(created)) recordedAge = now - created;
      } catch {
        // An unreadable record is treated by its file age.
      }
      const id = name.slice(0, -'.json'.length);
      if (recordedAge < this.ttlMs) {
        recentRecords.add(id);
        continue;
      }
      fs.rmSync(file, { force: true });
      removed += 1;
      const partFile = path.join(this.root, `${id}.part`);
      if (fs.existsSync(partFile)) {
        fs.rmSync(partFile, { force: true });
        removed += 1;
      }
    }
    for (const name of entries) {
      if (recentRecords.has(name)) continue;
      const target = path.join(this.root, name);
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        continue;
      }
      if (!stats.isFile() || stats.isSymbolicLink()) continue;
      const isPart = name.endsWith('.part') && !name.startsWith('.download-');
      const isDownload = name.startsWith('.download-');
      if (!isPart && !isDownload) continue;
      if (isPart) {
        const id = name.slice(0, -'.part'.length);
        if (recentRecords.has(id)) continue;
      }
      if (now - stats.mtimeMs < this.ttlMs) continue;
      fs.rmSync(target, { force: true });
      removed += 1;
    }
    return removed;
  }

  private ensureRoot(): void {
    const stats = lstat(this.root);
    if (!stats) fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const after = lstat(this.root);
    if (!after || !after.isDirectory() || after.isSymbolicLink()) {
      throw new UploadError(500, 'upload_root', 'the upload staging directory is not safe');
    }
    fs.chmodSync(this.root, 0o700);
  }

  private recordPath(id: string): string {
    return path.join(this.root, `${id}.json`);
  }

  private partPath(id: string): string {
    return path.join(this.root, `${id}.part`);
  }

  private assertId(id: string): void {
    if (!UPLOAD_ID.test(id)) throw new UploadError(400, 'upload_id', 'the upload id is invalid');
  }

  private readRecord(id: string): UploadRecord {
    this.assertId(id);
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.recordPath(id), 'utf8'));
    } catch {
      throw new UploadError(404, 'upload_not_found', 'the upload session was not found');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new UploadError(404, 'upload_not_found', 'the upload session was not found');
    }
    const record = raw as Partial<UploadRecord>;
    if (
      record.formatVersion !== 1 ||
      record.uploadId !== id ||
      typeof record.name !== 'string' ||
      typeof record.size !== 'number' ||
      !Number.isSafeInteger(record.size) ||
      record.size <= 0 ||
      typeof record.chunkSize !== 'number' ||
      !Number.isInteger(record.chunkSize) ||
      record.chunkSize <= 0
    ) {
      throw new UploadError(404, 'upload_not_found', 'the upload session was not found');
    }
    return record as UploadRecord;
  }

  private view(record: UploadRecord): UpdateUploadView {
    let received = 0;
    try {
      const stats = fs.statSync(this.partPath(record.uploadId));
      received = Math.min(stats.size, record.size);
    } catch {
      received = 0;
    }
    return {
      uploadId: record.uploadId,
      name: record.name,
      size: record.size,
      received,
      chunkSize: record.chunkSize,
      complete: received === record.size,
    };
  }

  private serialize<T>(id: string, action: () => T | Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const next = previous.then(action, action);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(id, settled);
    void settled.then(() => {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    });
    return next;
  }

  async create(size: unknown, name: unknown): Promise<UpdateUploadView> {
    if (
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > this.maxBytes
    ) {
      throw new UploadError(400, 'upload_size', 'the package size is outside the allowed range');
    }
    if (typeof name !== 'string' || name.length === 0 || name.length > 200 || /[\u0000-\u001f/\\]/.test(name)) {
      throw new UploadError(400, 'upload_name', 'the package name is invalid');
    }
    this.cleanup();
    this.ensureRoot();
    const uploadId = crypto.randomUUID();
    const record: UploadRecord = {
      formatVersion: 1,
      uploadId,
      name,
      size,
      chunkSize: UPLOAD_CHUNK_BYTES,
      createdAt: new Date().toISOString(),
    };
    const part = this.partPath(uploadId);
    const descriptor = fs.openSync(part, 'wx', 0o600);
    fs.closeSync(descriptor);
    try {
      atomicWrite(this.recordPath(uploadId), `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      fs.rmSync(part, { force: true });
      throw error;
    }
    return this.view(record);
  }

  status(id: string): UpdateUploadView {
    const record = this.readRecord(id);
    return this.view(record);
  }

  append(id: string, offset: unknown, bytes: Buffer): Promise<UpdateUploadView> {
    this.assertId(id);
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      throw new UploadError(400, 'upload_offset', 'the upload offset is invalid');
    }
    return this.serialize(id, () => {
      const record = this.readRecord(id);
      const part = this.partPath(id);
      const stats = lstat(part);
      if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
        throw new UploadError(404, 'upload_not_found', 'the upload data was not found');
      }
      if (stats.size !== offset) {
        throw new UploadError(409, 'upload_offset', 'the upload offset does not match the received bytes');
      }
      if (bytes.length === 0) throw new UploadError(400, 'upload_chunk', 'an upload chunk must not be empty');
      if (bytes.length > record.chunkSize) {
        throw new UploadError(413, 'upload_chunk', 'the upload chunk is too large');
      }
      if (offset + bytes.length > record.size) {
        throw new UploadError(413, 'upload_size', 'the upload exceeds its declared size');
      }
      const descriptor = fs.openSync(part, 'r+');
      try {
        fs.writeSync(descriptor, bytes, 0, bytes.length, offset);
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      return this.view(record);
    });
  }

  /** Run the extraction while holding the upload's chunk lock. */
  complete<T>(id: string, action: (archivePath: string) => Promise<T>): Promise<T> {
    this.assertId(id);
    return this.serialize(id, async () => {
      const record = this.readRecord(id);
      const part = this.partPath(id);
      const stats = lstat(part);
      if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
        throw new UploadError(404, 'upload_not_found', 'the upload data was not found');
      }
      if (stats.size !== record.size) {
        throw new UploadError(400, 'upload_incomplete', 'the package has not been fully uploaded');
      }
      return await action(part);
    });
  }

  archivePath(id: string): string {
    const record = this.readRecord(id);
    const part = this.partPath(id);
    const stats = lstat(part);
    if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
      throw new UploadError(404, 'upload_not_found', 'the upload data was not found');
    }
    if (stats.size !== record.size) {
      throw new UploadError(400, 'upload_incomplete', 'the package has not been fully uploaded');
    }
    return part;
  }

  remove(id: string): void {
    this.assertId(id);
    fs.rmSync(this.recordPath(id), { force: true });
    fs.rmSync(this.partPath(id), { force: true });
  }
}
