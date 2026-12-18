import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { UpdateJobState, UpdateJobView } from '../shared/updater.js';
import type { ApplyReleaseInput, ApplyReleaseOutcome, ApplyReleaseFailure, UpdateStage } from './transaction.js';
import type { RollbackInput, RollbackOutcome, RollbackStage } from './rollback.js';

export type UpdateRunner = (
  input: ApplyReleaseInput,
  onStage: (stage: UpdateStage, detail?: string) => void,
) => Promise<ApplyReleaseOutcome>;

export type RollbackRunner = (
  input: RollbackInput,
  onStage: (stage: RollbackStage, detail?: string) => void,
) => Promise<RollbackOutcome>;

export interface UpdateControllerOptions {
  socketPath: string;
  stagingDir: string;
  jobsDir: string;
  snapshotsDir: string;
  /** The application service account's group; the control socket is group-accessible to it. */
  serviceGid: number;
  runUpdate: UpdateRunner;
  runRollback?: RollbackRunner;
  /** Maximum request body accepted by the control socket. */
  maxBodyBytes?: number;
  /** How long an unreferenced prepared tree may remain in the staging root. */
  stagingTtlMs?: number;
  /** Snapshot/job retention. Defaults keep ten restore points and 90 days of snapshots. */
  retention?: {
    snapshotKeepLatest?: number;
    snapshotMaxAgeMs?: number;
    jobHistoryMs?: number;
  };
}

interface StoredJob extends UpdateJobView {
  formatVersion: 1;
  preparationId?: string;
  expectedManifestSha256?: string;
  intermediate?: Array<{ preparationId: string; expectedManifestSha256: string }>;
  snapshotDirectory?: string;
  snapshotManifestSha256?: string;
  snapshotJobId?: string;
  expectedSnapshotManifestSha256?: string;
  restoreSnapshotDirectory?: string;
  safetySnapshotDirectory?: string;
  safetySnapshotManifestSha256?: string;
  rollbackStage?: string;
}

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_SNAPSHOT_KEEP_LATEST = 10;
const DEFAULT_SNAPSHOT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_JOB_HISTORY_MS = 365 * 24 * 60 * 60 * 1000;
const PREPARATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_BODY = 64 * 1024;

function nowIso(): string {
  return new Date().toISOString();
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

function fsyncDirectory(directory: string): void {
  try {
    const descriptor = fs.openSync(directory, 'r');
    try {
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // Not every filesystem supports directory fsync.
  }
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
    fsyncDirectory(path.dirname(file));
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The original error is the useful one.
      }
    }
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // Nothing remains to clean when the temporary file was not created.
    }
  }
}

function parseBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the request body must be an object');
  return value as Record<string, unknown>;
}

/**
 * Root-side control plane for updates. It owns a single active job, a durable job record
 * for every attempt and the Unix socket the application uses. It does not decide web
 * authorization; the application authenticates its administrator before calling this
 * root-owned socket.
 */
export class UpdateController {
  readonly socketPath: string;
  readonly stagingDir: string;
  readonly jobsDir: string;
  readonly snapshotsDir: string;
  private readonly serviceGid: number;
  private readonly runUpdate: UpdateRunner;
  private readonly runRollback: RollbackRunner | undefined;
  private readonly maxBodyBytes: number;
  private readonly stagingTtlMs: number;
  private readonly snapshotKeepLatest: number;
  private readonly snapshotMaxAgeMs: number;
  private readonly jobHistoryMs: number;
  private server: http.Server | undefined;
  private cleanupTimer: NodeJS.Timeout | undefined;
  private readonly jobs = new Map<string, StoredJob>();
  private activeJobId: string | undefined;

  constructor(options: UpdateControllerOptions) {
    this.socketPath = path.resolve(options.socketPath);
    this.stagingDir = path.resolve(options.stagingDir);
    this.jobsDir = path.resolve(options.jobsDir);
    this.snapshotsDir = path.resolve(options.snapshotsDir);
    this.serviceGid = options.serviceGid;
    this.runUpdate = options.runUpdate;
    this.runRollback = options.runRollback;
    this.maxBodyBytes = options.maxBodyBytes ?? MAX_BODY;
    this.stagingTtlMs = options.stagingTtlMs ?? 7 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(this.stagingTtlMs) || this.stagingTtlMs < 0) {
      throw new Error('the prepared-tree retention must be non-negative');
    }
    this.snapshotKeepLatest = options.retention?.snapshotKeepLatest ?? DEFAULT_SNAPSHOT_KEEP_LATEST;
    this.snapshotMaxAgeMs = options.retention?.snapshotMaxAgeMs ?? DEFAULT_SNAPSHOT_MAX_AGE_MS;
    this.jobHistoryMs = options.retention?.jobHistoryMs ?? DEFAULT_JOB_HISTORY_MS;
    if (!Number.isInteger(this.snapshotKeepLatest) || this.snapshotKeepLatest < 1) {
      throw new Error('the snapshot keep-latest retention must be a positive integer');
    }
    for (const [label, value] of [
      ['snapshot max age', this.snapshotMaxAgeMs],
      ['job history', this.jobHistoryMs],
    ] as const) {
      if (!Number.isFinite(value) || value < 0) throw new Error(`the ${label} retention must be non-negative`);
    }
    if (!path.isAbsolute(options.socketPath) || !path.isAbsolute(options.stagingDir)) {
      throw new Error('the controller paths must be absolute');
    }
    if (!Number.isInteger(this.serviceGid) || this.serviceGid < 0) {
      throw new Error('the application group id is invalid');
    }
    for (const [left, right] of [
      [this.stagingDir, this.snapshotsDir],
      [this.stagingDir, this.jobsDir],
      [this.jobsDir, this.snapshotsDir],
    ] as const) {
      if (inside(left, right) || inside(right, left)) {
        throw new Error('the controller staging, jobs and snapshot directories must not overlap');
      }
    }
  }

  private jobPath(id: string): string {
    return path.join(this.jobsDir, `${id}.json`);
  }

  private snapshotDirectoryAvailable(directory: string | undefined): boolean {
    if (!directory) return false;
    const resolved = path.resolve(directory);
    if (!inside(this.snapshotsDir, resolved) || resolved === this.snapshotsDir) return false;
    const stats = lstat(resolved);
    return Boolean(stats && stats.isDirectory() && !stats.isSymbolicLink());
  }

  private view(job: StoredJob): UpdateJobView {
    const {
      formatVersion: _format,
      preparationId: _prep,
      expectedManifestSha256: _sha,
      intermediate: _intermediate,
      snapshotDirectory: _dir,
      snapshotManifestSha256: _snapshotSha,
      snapshotJobId: _snapshotJobId,
      expectedSnapshotManifestSha256: _expectedSnapshotSha,
      restoreSnapshotDirectory: _restoreDir,
      safetySnapshotDirectory: _safetyDir,
      safetySnapshotManifestSha256: _safetySha,
      rollbackStage: _stage,
      ...view
    } = job;
    const restoreAvailable = job.snapshotId ? this.snapshotDirectoryAvailable(job.snapshotDirectory) : undefined;
    const reinstatementAvailable = job.safetySnapshotId
      ? this.snapshotDirectoryAvailable(job.safetySnapshotDirectory)
      : undefined;
    return {
      ...view,
      ...(restoreAvailable === undefined ? {} : { restoreAvailable }),
      ...(reinstatementAvailable === undefined ? {} : { reinstatementAvailable }),
    };
  }

  private writeJob(job: StoredJob): void {
    atomicWrite(this.jobPath(job.id), `${JSON.stringify(job, null, 2)}\n`);
  }

  /**
   * Retain restore points by count and age, then remove old terminal job records. Active,
   * interrupted and recovery jobs are never touched. The newest keep-latest restore points
   * are always kept even when older than the age limit, and every retained restore point
   * keeps the job record that can reach it. A job whose files were removed stays in history
   * only until its ordinary history age and its view marks the action unavailable.
   */
  cleanupRetention(now = Date.now()): { snapshotsRemoved: number; jobsRemoved: number } {
    const snapshots = new Set<string>();
    const restorable: Array<{ directory: string; updated: number }> = [];
    for (const job of this.jobs.values()) {
      const protectedJob =
        job.state === 'queued' ||
        job.state === 'running' ||
        job.state === 'interrupted' ||
        job.recoveryRequired === true;
      const updateDirectory = job.kind === 'update' ? job.snapshotDirectory : undefined;
      const safetyDirectory = job.kind === 'rollback' ? job.safetySnapshotDirectory : undefined;
      if (protectedJob) {
        for (const directory of [updateDirectory, safetyDirectory]) {
          if (directory) snapshots.add(path.resolve(directory));
        }
        continue;
      }
      const restoreDirectory = job.kind === 'update' ? updateDirectory : safetyDirectory;
      if (job.state !== 'succeeded' || !restoreDirectory) continue;
      const updated = Date.parse(job.updatedAt ?? '');
      restorable.push({ directory: path.resolve(restoreDirectory), updated: Number.isFinite(updated) ? updated : 0 });
    }
    const keep = new Set<string>(snapshots);
    for (const candidate of restorable.filter((item) => now - item.updated < this.snapshotMaxAgeMs)) {
      keep.add(candidate.directory);
    }
    restorable
      .sort((left, right) => right.updated - left.updated)
      .slice(0, this.snapshotKeepLatest)
      .forEach((candidate) => keep.add(candidate.directory));

    let snapshotsRemoved = 0;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.snapshotsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      entries = [];
    }
    for (const entry of entries) {
      const target = path.join(this.snapshotsDir, entry.name);
      const resolved = path.resolve(target);
      if (keep.has(resolved)) continue;
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink() || !stats.isDirectory()) continue;
      if (now - stats.mtimeMs < this.snapshotMaxAgeMs) continue;
      try {
        fs.rmSync(target, { recursive: true, force: true });
        snapshotsRemoved += 1;
      } catch (error) {
        console.error(
          `update controller could not remove snapshot ${entry.name}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    let jobsRemoved = 0;
    for (const job of [...this.jobs.values()]) {
      const protectedJob =
        job.state === 'queued' ||
        job.state === 'running' ||
        job.state === 'interrupted' ||
        job.recoveryRequired === true;
      if (protectedJob) continue;
      const updated = Date.parse(job.updatedAt ?? '');
      const recent = Number.isFinite(updated) && now - updated < this.jobHistoryMs;
      const retainedSnapshot = [job.snapshotDirectory, job.safetySnapshotDirectory]
        .filter((directory): directory is string => Boolean(directory))
        .some((directory) => keep.has(path.resolve(directory)));
      if (recent || retainedSnapshot) continue;
      try {
        fs.rmSync(this.jobPath(job.id), { force: true });
        this.jobs.delete(job.id);
        jobsRemoved += 1;
      } catch (error) {
        console.error(
          `update controller could not remove job ${job.id}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return { snapshotsRemoved, jobsRemoved };
  }

  /**
   * Remove old prepared trees that no queued/running/interrupted/recovery job or recent
   * terminal job still needs. The staging root is app-writable, so this never follows
   * symlinks; only the directory entry itself would be removed if it were not one.
   */
  cleanupPreparedTrees(now = Date.now()): number {
    const staging = this.realStaging();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(staging, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    const keep = new Set<string>();
    for (const job of this.jobs.values()) {
      const updated = Date.parse(job.updatedAt ?? '');
      const pending =
        job.state === 'queued' ||
        job.state === 'running' ||
        job.state === 'interrupted' ||
        job.recoveryRequired === true;
      const recent = Number.isFinite(updated) && now - updated < this.stagingTtlMs;
      if (!pending && !recent) continue;
      if (job.preparationId) keep.add(job.preparationId);
      for (const step of job.intermediate ?? []) keep.add(step.preparationId);
    }
    let removed = 0;
    for (const entry of entries) {
      if (keep.has(entry.name)) continue;
      const target = path.join(staging, entry.name);
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue;
      if (!stats.isDirectory() && !stats.isFile()) continue;
      if (now - stats.mtimeMs < this.stagingTtlMs) continue;
      try {
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
      } catch (error) {
        console.error(
          `update controller could not remove prepared tree ${entry.name}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return removed;
  }

  private loadJobs(): void {
    const files = fs.readdirSync(this.jobsDir).filter((file) => file.endsWith('.json'));
    for (const file of files) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(path.join(this.jobsDir, file), 'utf8'));
      } catch {
        console.warn(`update controller: ignoring unreadable job record ${file}`);
        continue;
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const job = raw as StoredJob;
      if (
        job.formatVersion !== 1 ||
        typeof job.id !== 'string' ||
        job.id !== file.slice(0, -'.json'.length) ||
        !JOB_ID.test(job.id)
      ) {
        continue;
      }
      job.kind = job.kind === 'rollback' ? 'rollback' : 'update';
      if (job.state === 'queued' || job.state === 'running') {
        // A controller restart cannot tell how far an interrupted transaction got. Do
        // not silently resume, stop the service, or clear the gate: an operator must
        // inspect the recorded stage and restore point.
        job.state = 'interrupted';
        job.recoveryRequired = true;
        job.message = `The update controller restarted during stage ${job.stage ?? 'unknown'}. Inspect the installation before starting another update.`;
        job.updatedAt = nowIso();
        try {
          this.writeJob(job);
        } catch {
          // Keep loading the record even if the correction cannot be persisted.
        }
      }
      this.jobs.set(job.id, job);
    }
  }

  private ensureDirectories(): void {
    fs.mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.snapshotsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(this.socketPath), { recursive: true, mode: 0o750 });
    if (!lstat(this.stagingDir)) {
      fs.mkdirSync(this.stagingDir, { recursive: true, mode: 0o770 });
    }
    for (const { directory, mode } of [
      { directory: this.jobsDir, mode: 0o700 },
      { directory: this.snapshotsDir, mode: 0o700 },
      { directory: this.stagingDir, mode: 0o770 },
    ]) {
      const stats = lstat(directory);
      if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
        throw new Error('a controller state path is not a directory');
      }
      fs.chmodSync(directory, mode);
    }
    if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
      fs.chownSync(this.stagingDir, 0, this.serviceGid);
      fs.chmodSync(this.stagingDir, 0o770);
    }
  }

  private async prepareSocket(): Promise<void> {
    const directory = path.dirname(this.socketPath);
    const stats = lstat(directory);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error('the controller socket directory is not a directory');
    }
    if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
      fs.chownSync(directory, 0, this.serviceGid);
      fs.chmodSync(directory, 0o750);
    }
    const existing = lstat(this.socketPath);
    if (!existing) return;
    if (!existing.isSocket()) {
      throw new Error('the controller socket path exists and is not a socket');
    }
    const inUse = await new Promise<boolean>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      const finish = (value: boolean): void => {
        socket.destroy();
        resolve(value);
      };
      socket.once('connect', () => finish(true));
      socket.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') finish(false);
        else reject(error);
      });
      socket.setTimeout(300, () => finish(true));
    });
    if (inUse) throw new Error('an update controller is already listening on this socket');
    const still = lstat(this.socketPath);
    if (still?.isSocket()) fs.rmSync(this.socketPath, { force: true });
  }

  private blockingJob(): StoredJob | undefined {
    return [...this.jobs.values()].find((job) => job.recoveryRequired === true);
  }

  private async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const respond = (status: number, value: unknown): void => {
      const body = JSON.stringify(value);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body)),
        'Cache-Control': 'no-store',
      });
      res.end(body);
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/v1/status' && req.method === 'GET') {
        const jobs = [...this.jobs.values()]
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
          .slice(0, 20)
          .map((job) => this.view(job));
        respond(200, {
          ok: true,
          ...(this.activeJobId ? { activeJob: this.view(this.jobs.get(this.activeJobId)!) } : {}),
          jobs,
        });
        return;
      }
      if (url.pathname === '/v1/history' && req.method === 'GET') {
        const jobs = [...this.jobs.values()]
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
          .slice(0, 200)
          .map((job) => this.view(job));
        respond(200, { ok: true, jobs });
        return;
      }
      if (url.pathname === '/v1/jobs' && req.method === 'POST') {
        if (this.activeJobId) {
          respond(409, { error: 'an update job is already in progress', code: 'job_active' });
          return;
        }
        const blocked = this.blockingJob();
        if (blocked) {
          respond(409, {
            error: 'a previous update needs operator recovery before another can start',
            code: 'recovery_required',
          });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.length;
          if (size > this.maxBodyBytes) {
            respond(413, { error: 'the request is too large', code: 'too_large' });
            return;
          }
          chunks.push(bytes);
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = parseBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          respond(400, { error: 'the request body is not valid JSON', code: 'bad_request' });
          return;
        }
        const preparationId = parsed.preparationId;
        const expectedManifestSha256 = parsed.expectedManifestSha256;
        if (typeof preparationId !== 'string' || !PREPARATION_ID.test(preparationId)) {
          respond(400, { error: 'the preparation id is invalid', code: 'bad_request' });
          return;
        }
        if (
          typeof expectedManifestSha256 !== 'string' ||
          !SHA256.test(expectedManifestSha256)
        ) {
          respond(400, { error: 'the manifest digest is invalid', code: 'bad_request' });
          return;
        }
        const treeRoot = path.join(this.stagingDir, preparationId);
        const treeStats = lstat(treeRoot);
        if (
          !inside(this.realStaging(), treeRoot) ||
          !treeStats ||
          !treeStats.isDirectory() ||
          treeStats.isSymbolicLink()
        ) {
          respond(400, { error: 'the prepared release is not available', code: 'preparation_missing' });
          return;
        }
        const intermediate: Array<{ preparationId: string; expectedManifestSha256: string }> = [];
        if (parsed.intermediate !== undefined) {
          if (!Array.isArray(parsed.intermediate) || parsed.intermediate.length > 64) {
            respond(400, { error: 'the bridge chain is invalid', code: 'bad_request' });
            return;
          }
          for (const rawStep of parsed.intermediate) {
            if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
              respond(400, { error: 'a bridge step is invalid', code: 'bad_request' });
              return;
            }
            const step = rawStep as Record<string, unknown>;
            if (
              typeof step.preparationId !== 'string' ||
              !PREPARATION_ID.test(step.preparationId) ||
              typeof step.expectedManifestSha256 !== 'string' ||
              !SHA256.test(step.expectedManifestSha256)
            ) {
              respond(400, { error: 'a bridge step is invalid', code: 'bad_request' });
              return;
            }
            const stepRoot = path.join(this.stagingDir, step.preparationId);
            const stepStats = lstat(stepRoot);
            if (
              !inside(this.realStaging(), stepRoot) ||
              !stepStats ||
              !stepStats.isDirectory() ||
              stepStats.isSymbolicLink()
            ) {
              respond(400, { error: 'a prepared bridge release is not available', code: 'preparation_missing' });
              return;
            }
            if (step.preparationId === preparationId) {
              respond(400, { error: 'the target release cannot also be a bridge step', code: 'bad_request' });
              return;
            }
            intermediate.push({
              preparationId: step.preparationId,
              expectedManifestSha256: step.expectedManifestSha256,
            });
          }
        }
        const id = crypto.randomUUID();
        const at = nowIso();
        const job: StoredJob = {
          formatVersion: 1,
          id,
          kind: 'update',
          state: 'queued',
          createdAt: at,
          updatedAt: at,
          preparationId,
          expectedManifestSha256,
          ...(intermediate.length > 0 ? { intermediate } : {}),
        };
        this.jobs.set(id, job);
        this.activeJobId = id;
        try {
          this.writeJob(job);
        } catch {
          this.jobs.delete(id);
          this.activeJobId = undefined;
          respond(500, { error: 'the update job could not be recorded', code: 'state_unwritable' });
          return;
        }
        respond(202, { job: this.view(job) });
        setImmediate(() => void this.execute(id, treeRoot));
        return;
      }
      if (url.pathname === '/v1/rollbacks' && req.method === 'POST') {
        if (!this.runRollback) {
          respond(501, { error: 'manual rollback is not configured', code: 'rollback_unavailable' });
          return;
        }
        if (this.activeJobId) {
          respond(409, { error: 'an update job is already in progress', code: 'job_active' });
          return;
        }
        const blocked = this.blockingJob();
        if (blocked) {
          respond(409, {
            error: 'a previous update needs operator recovery before another can start',
            code: 'recovery_required',
          });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.length;
          if (size > this.maxBodyBytes) {
            respond(413, { error: 'the request is too large', code: 'too_large' });
            return;
          }
          chunks.push(bytes);
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = parseBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          respond(400, { error: 'the request body is not valid JSON', code: 'bad_request' });
          return;
        }
        if (typeof parsed.snapshotJobId !== 'string' || !JOB_ID.test(parsed.snapshotJobId)) {
          respond(400, { error: 'the snapshot job id is invalid', code: 'bad_request' });
          return;
        }
        const source = this.jobs.get(parsed.snapshotJobId);
        const sourceIsUpdate = (source?.kind ?? 'update') === 'update';
        const sourceIsSafety = source?.kind === 'rollback';
        const sourceSnapshotId = sourceIsUpdate ? source?.snapshotId : source?.safetySnapshotId;
        const sourceSnapshotDirectory = sourceIsUpdate
          ? source?.snapshotDirectory
          : source?.safetySnapshotDirectory;
        const sourceSnapshotDigest = sourceIsUpdate
          ? source?.snapshotManifestSha256
          : source?.safetySnapshotManifestSha256;
        if (
          !source ||
          (!sourceIsUpdate && !sourceIsSafety) ||
          source.state !== 'succeeded' ||
          !sourceSnapshotId ||
          !sourceSnapshotDirectory ||
          !sourceSnapshotDigest ||
          !source.fromVersion ||
          !source.fromReleaseId ||
          !source.toVersion ||
          !source.toReleaseId
        ) {
          respond(409, { error: 'that completed job has no usable restore point', code: 'restore_point_missing' });
          return;
        }
        const snapshotDirectory = path.resolve(sourceSnapshotDirectory);
        if (!inside(this.snapshotsDir, snapshotDirectory) || snapshotDirectory === this.snapshotsDir) {
          respond(409, { error: 'the recorded restore point is outside the controller state', code: 'restore_point_missing' });
          return;
        }
        if (!this.snapshotDirectoryAvailable(snapshotDirectory)) {
          respond(409, { error: 'that restore point has been removed by retention', code: 'restore_point_missing' });
          return;
        }
        const id = crypto.randomUUID();
        const at = nowIso();
        const job: StoredJob = {
          formatVersion: 1,
          id,
          kind: 'rollback',
          state: 'queued',
          createdAt: at,
          updatedAt: at,
          restoreOf: source.id,
          fromVersion: source.toVersion,
          fromReleaseId: source.toReleaseId,
          toVersion: source.fromVersion,
          toReleaseId: source.fromReleaseId,
          snapshotJobId: source.id,
          expectedSnapshotManifestSha256: sourceSnapshotDigest,
          restoreSnapshotDirectory: snapshotDirectory,
        };
        this.jobs.set(id, job);
        this.activeJobId = id;
        try {
          this.writeJob(job);
        } catch {
          this.jobs.delete(id);
          this.activeJobId = undefined;
          respond(500, { error: 'the rollback job could not be recorded', code: 'state_unwritable' });
          return;
        }
        respond(202, { job: this.view(job) });
        setImmediate(() => void this.execute(id));
        return;
      }
      const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(url.pathname);
      if (jobMatch && req.method === 'GET') {
        const id = decodeURIComponent(jobMatch[1] ?? '');
        const job = this.jobs.get(id);
        if (!job) {
          respond(404, { error: 'update job not found', code: 'not_found' });
          return;
        }
        respond(200, { job: this.view(job) });
        return;
      }
      respond(404, { error: 'not found', code: 'not_found' });
    } catch (error) {
      console.error('update controller request failed', error instanceof Error ? error.message : String(error));
      if (!res.headersSent) {
        respond(500, { error: 'the update controller failed', code: 'internal' });
      } else {
        res.destroy();
      }
    }
  }

  private realStaging(): string {
    try {
      return fs.realpathSync(this.stagingDir);
    } catch {
      return this.stagingDir;
    }
  }

  private async execute(id: string, treeRoot?: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    const mark = (patch: Partial<StoredJob>): void => {
      Object.assign(job, patch, { updatedAt: nowIso() });
      try {
        this.writeJob(job);
      } catch (error) {
        console.error('update controller could not persist job state:', error instanceof Error ? error.message : String(error));
      }
    };
    mark({ state: 'running' });
    if (job.kind === 'rollback') {
      if (
        !this.runRollback ||
        !job.snapshotJobId ||
        !job.restoreSnapshotDirectory ||
        !job.expectedSnapshotManifestSha256
      ) {
        mark({
          state: 'failed',
          stage: 'validate',
          message: 'the rollback job is missing its restore point',
          recoveryRequired: false,
        });
        this.activeJobId = undefined;
        return;
      }
      let rollbackOutcome: RollbackOutcome;
      try {
        rollbackOutcome = await this.runRollback(
          {
            jobId: id,
            snapshotJobId: job.snapshotJobId,
            snapshotDirectory: job.restoreSnapshotDirectory,
            expectedSnapshotManifestSha256: job.expectedSnapshotManifestSha256,
            snapshotsDir: this.snapshotsDir,
          },
          (stage) => {
            if (stage === 'complete') return;
            mark({ stage });
          },
        );
      } catch (error) {
        mark({
          state: 'interrupted',
          recoveryRequired: true,
          message: `The update controller failed unexpectedly during stage ${job.stage ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`,
        });
        this.activeJobId = undefined;
        return;
      }
      if (rollbackOutcome.ok) {
        mark({
          state: 'succeeded',
          stage: 'complete',
          fromVersion: rollbackOutcome.fromVersion,
          toVersion: rollbackOutcome.toVersion,
          fromReleaseId: rollbackOutcome.fromReleaseId,
          toReleaseId: rollbackOutcome.toReleaseId,
          safetySnapshotId: rollbackOutcome.safetySnapshot.id,
          safetySnapshotDirectory: rollbackOutcome.safetySnapshot.directory,
          safetySnapshotManifestSha256: rollbackOutcome.safetySnapshot.manifestSha256,
          recoveryRequired: false,
          message: undefined,
          rollbackError: undefined,
        });
      } else {
        mark({
          state: 'failed',
          stage: rollbackOutcome.stage,
          message: rollbackOutcome.message,
          rollbackError: rollbackOutcome.rollbackError,
          recoveryRequired: rollbackOutcome.recoveryRequired,
          safetySnapshotId: rollbackOutcome.safetySnapshot?.id,
          safetySnapshotDirectory: rollbackOutcome.safetySnapshot?.directory,
          safetySnapshotManifestSha256: rollbackOutcome.safetySnapshot?.manifestSha256,
        });
      }
      console.log(
        `rollback job ${id}: ${job.state}${job.fromVersion ? ` ${job.fromVersion} -> ${job.toVersion}` : ''}`,
      );
      this.activeJobId = undefined;
      return;
    }
    if (treeRoot === undefined || job.expectedManifestSha256 === undefined) {
      mark({
        state: 'failed',
        stage: 'validate',
        message: 'the update job is missing its prepared tree',
        recoveryRequired: false,
      });
      this.activeJobId = undefined;
      return;
    }
    let outcome: ApplyReleaseOutcome;
    try {
      outcome = await this.runUpdate(
        {
          treeRoot,
          expectedManifestSha256: job.expectedManifestSha256,
          ...(job.intermediate && job.intermediate.length > 0
            ? {
                intermediate: job.intermediate.map((step) => ({
                  treeRoot: path.join(this.stagingDir, step.preparationId),
                  expectedManifestSha256: step.expectedManifestSha256,
                })),
              }
            : {}),
          jobId: id,
          snapshotsDir: this.snapshotsDir,
        },
        (stage, _detail) => {
          if (stage === 'complete') return;
          mark({ stage });
        },
      );
    } catch (error) {
      mark({
        state: 'interrupted',
        recoveryRequired: true,
        message: `The update controller failed unexpectedly during stage ${job.stage ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`,
      });
      this.activeJobId = undefined;
      return;
    }
    if (outcome.ok) {
      mark({
        state: 'succeeded',
        stage: 'complete',
        fromVersion: outcome.fromVersion,
        toVersion: outcome.toVersion,
        fromReleaseId: outcome.fromReleaseId,
        toReleaseId: outcome.toReleaseId,
        snapshotId: outcome.snapshot.id,
        snapshotDirectory: outcome.snapshot.directory,
        snapshotManifestSha256: outcome.snapshot.manifestSha256,
        recoveryRequired: false,
        message: undefined,
        rollbackError: undefined,
      });
    } else {
      const failure = outcome as ApplyReleaseFailure;
      const safeStages = new Set(['validate', 'install', 'preflight', 'hold-traffic']);
      const recoveryRequired =
        !failure.rolledBack &&
        (failure.rollbackError !== undefined || !safeStages.has(failure.stage) || failure.stage === 'admit');
      mark({
        state: failure.rolledBack ? 'rolled_back' : 'failed',
        stage: failure.stage,
        message: failure.message,
        rollbackError: failure.rollbackError,
        recoveryRequired,
        snapshotId: failure.snapshot?.id,
        snapshotDirectory: failure.snapshot?.directory,
        snapshotManifestSha256: failure.snapshot?.manifestSha256,
      });
    }
    console.log(
      `update job ${id}: ${job.state}${job.fromVersion ? ` ${job.fromVersion} -> ${job.toVersion}` : ''}`,
    );
    this.activeJobId = undefined;
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.ensureDirectories();
    this.loadJobs();
    this.cleanupPreparedTrees();
    this.cleanupRetention();
    this.cleanupTimer = setInterval(() => {
      try {
        this.cleanupPreparedTrees();
        this.cleanupRetention();
      } catch (error) {
        console.error('update controller cleanup failed:', error instanceof Error ? error.message : String(error));
      }
    }, 6 * 60 * 60 * 1000);
    this.cleanupTimer.unref();
    await this.prepareSocket();
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      server.once('error', onError);
      server.listen(this.socketPath, () => {
        server.off('error', onError);
        resolve();
      });
    });
    try {
      fs.chmodSync(this.socketPath, 0o660);
      if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
        fs.chownSync(this.socketPath, 0, this.serviceGid);
      }
    } catch (error) {
      server.close();
      fs.rmSync(this.socketPath, { force: true });
      throw error;
    }
    this.server = server;
  }

  async close(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    if (this.activeJobId) {
      const job = this.jobs.get(this.activeJobId);
      if (job) {
        job.state = 'interrupted';
        job.recoveryRequired = true;
        job.message = 'The update controller stopped before the job completed. Inspect the installation before starting another update.';
        job.updatedAt = nowIso();
        try {
          this.writeJob(job);
        } catch {
          // The on-disk record may still say running; startup recovery will mark it.
        }
      }
      this.activeJobId = undefined;
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(this.socketPath, { force: true });
  }
}
