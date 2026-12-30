import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { UpdateJobView } from '../shared/updater.js';
import type { ApplyReleaseInput, ApplyReleaseOutcome, ApplyReleaseFailure, UpdateStage } from './transaction.js';
import type { RollbackInput, RollbackOutcome, RollbackStage } from './rollback.js';
import { RELEASE_MANIFEST_FILE, RELEASE_MANIFEST_KIND } from './release.js';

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
  /** The managed release store and its current-release link, when installed. */
  releasesDir?: string;
  currentLink?: string;
  /** The application service account's group; the control socket is group-accessible to it. */
  serviceGid: number;
  runUpdate: UpdateRunner;
  runRollback?: RollbackRunner;
  /** Maximum request body accepted by the control socket. */
  maxBodyBytes?: number;
  /** How long a failed or otherwise unreferenced prepared tree may remain in staging. */
  stagingTtlMs?: number;
  /** Restore-point/job retention. Defaults keep three update restore points and one safety copy. */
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
  releasePreparationId?: string;
  releaseExpectedManifestSha256?: string;
  rollbackStage?: string;
}

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_SNAPSHOT_KEEP_LATEST = 3;
const SAFETY_SNAPSHOT_KEEP_LATEST = 1;
const DEFAULT_JOB_HISTORY_MS = 365 * 24 * 60 * 60 * 1000;
const DEFAULT_STAGING_TTL_MS = 24 * 60 * 60 * 1000;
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
  private readonly releasesDir: string | undefined;
  private readonly currentLink: string | undefined;
  private readonly serviceGid: number;
  private readonly runUpdate: UpdateRunner;
  private readonly runRollback: RollbackRunner | undefined;
  private readonly maxBodyBytes: number;
  private readonly stagingTtlMs: number;
  private readonly snapshotKeepLatest: number;
  private readonly snapshotMaxAgeMs: number | undefined;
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
    if ((options.releasesDir === undefined) !== (options.currentLink === undefined)) {
      throw new Error('the controller release store and current link must be provided together');
    }
    this.releasesDir =
      options.releasesDir === undefined ? undefined : path.resolve(options.releasesDir);
    this.currentLink =
      options.currentLink === undefined ? undefined : path.resolve(options.currentLink);
    this.serviceGid = options.serviceGid;
    this.runUpdate = options.runUpdate;
    this.runRollback = options.runRollback;
    this.maxBodyBytes = options.maxBodyBytes ?? MAX_BODY;
    this.stagingTtlMs = options.stagingTtlMs ?? DEFAULT_STAGING_TTL_MS;
    if (!Number.isFinite(this.stagingTtlMs) || this.stagingTtlMs < 0) {
      throw new Error('the prepared-tree retention must be non-negative');
    }
    this.snapshotKeepLatest = options.retention?.snapshotKeepLatest ?? DEFAULT_SNAPSHOT_KEEP_LATEST;
    this.snapshotMaxAgeMs = options.retention?.snapshotMaxAgeMs;
    this.jobHistoryMs = options.retention?.jobHistoryMs ?? DEFAULT_JOB_HISTORY_MS;
    if (!Number.isInteger(this.snapshotKeepLatest) || this.snapshotKeepLatest < 1) {
      throw new Error('the snapshot keep-latest retention must be a positive integer');
    }
    if (
      this.snapshotMaxAgeMs !== undefined &&
      (!Number.isFinite(this.snapshotMaxAgeMs) || this.snapshotMaxAgeMs < 0)
    ) {
      throw new Error('the snapshot max age retention must be non-negative');
    }
    for (const [label, value] of [['job history', this.jobHistoryMs]] as const) {
      if (!Number.isFinite(value) || value < 0) throw new Error(`the ${label} retention must be non-negative`);
    }
    if (!path.isAbsolute(options.socketPath) || !path.isAbsolute(options.stagingDir)) {
      throw new Error('the controller paths must be absolute');
    }
    if (
      (options.releasesDir !== undefined && !path.isAbsolute(options.releasesDir)) ||
      (options.currentLink !== undefined && !path.isAbsolute(options.currentLink))
    ) {
      throw new Error('the controller release paths must be absolute');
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

  private releaseDirectoryAvailable(releaseId: string | undefined): boolean | undefined {
    if (!releaseId) return undefined;
    if (this.releasesDir === undefined) return undefined;
    if (path.basename(releaseId) !== releaseId) return false;
    const directory = path.join(this.releasesDir, releaseId);
    if (!inside(this.releasesDir, directory) || directory === this.releasesDir) return false;
    const stats = lstat(directory);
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
      releasePreparationId: _releasePrep,
      releaseExpectedManifestSha256: _releaseSha,
      rollbackStage: _stage,
      ...view
    } = job;
    const restoreAvailable = job.snapshotId ? this.snapshotDirectoryAvailable(job.snapshotDirectory) : undefined;
    const reinstatementAvailable = job.safetySnapshotId
      ? this.snapshotDirectoryAvailable(job.safetySnapshotDirectory)
      : undefined;
    const fromReleaseAvailable = this.releaseDirectoryAvailable(job.fromReleaseId);
    return {
      ...view,
      ...(restoreAvailable === undefined ? {} : { restoreAvailable }),
      ...(reinstatementAvailable === undefined ? {} : { reinstatementAvailable }),
      ...(fromReleaseAvailable === undefined ? {} : { fromReleaseAvailable }),
    };
  }

  private writeJob(job: StoredJob): void {
    atomicWrite(this.jobPath(job.id), `${JSON.stringify(job, null, 2)}\n`);
  }

  /**
   * A job is unfinished until its operator recovery, if any, has been recorded. Such
   * jobs pin both their staged trees and every snapshot they may restore. A recovered
   * interrupted job is terminal, so only its ordinary diagnostic window remains.
   */
  private jobNeedsRecovery(job: StoredJob): boolean {
    if (job.state === 'queued' || job.state === 'running' || job.recoveryRequired === true) {
      return true;
    }
    return job.state === 'interrupted' && job.recoveredAt === undefined;
  }

  /**
   * Keep the newest update restore points and the newest rollback safety copy. Update
   * restore points are the three stepwise undo points; only the newest safety copy can
   * be reinstated. Unfinished jobs keep everything they may still need, including the
   * snapshot path reserved for a transaction that has not recorded its outcome yet.
   */
  cleanupRetention(now = Date.now()): { snapshotsRemoved: number; jobsRemoved: number } {
    const keep = new Set<string>();
    const updateCandidates: Array<{ directory: string; updated: number }> = [];
    const safetyCandidates: Array<{ directory: string; updated: number }> = [];
    for (const job of this.jobs.values()) {
      if (this.jobNeedsRecovery(job)) {
        for (const directory of [
          job.snapshotDirectory,
          job.safetySnapshotDirectory,
          job.restoreSnapshotDirectory,
          path.join(this.snapshotsDir, job.id),
        ]) {
          if (directory) keep.add(path.resolve(directory));
        }
        continue;
      }
      if (job.state !== 'succeeded') continue;
      const directory = job.kind === 'rollback' ? job.safetySnapshotDirectory : job.snapshotDirectory;
      if (!directory) continue;
      const updated = Date.parse(job.updatedAt ?? '');
      if (!Number.isFinite(updated)) continue;
      const candidate = {
        directory: path.resolve(directory),
        updated,
      };
      if (job.kind === 'rollback') safetyCandidates.push(candidate);
      else updateCandidates.push(candidate);
    }
    const keepNewest = (candidates: Array<{ directory: string; updated: number }>, count: number): void => {
      candidates
        .sort((left, right) => right.updated - left.updated)
        .slice(0, count)
        .filter(
          (candidate) =>
            this.snapshotMaxAgeMs === undefined || now - candidate.updated < this.snapshotMaxAgeMs,
        )
        .forEach((candidate) => keep.add(candidate.directory));
    };
    keepNewest(updateCandidates, this.snapshotKeepLatest);
    keepNewest(safetyCandidates, SAFETY_SNAPSHOT_KEEP_LATEST);
    if (this.activeJobId) keep.add(path.join(this.snapshotsDir, this.activeJobId));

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
    const latestSuccessful = [...this.jobs.values()]
      .filter((job) => job.state === 'succeeded')
      .sort((left, right) => Date.parse(right.updatedAt ?? '') - Date.parse(left.updatedAt ?? ''))[0];
    for (const job of [...this.jobs.values()]) {
      if (this.jobNeedsRecovery(job) || job.id === latestSuccessful?.id) continue;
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
   * Successful jobs release their staged trees immediately. Failed jobs keep them for
   * the diagnostic window, and unfinished/recovery jobs keep them until resolved. The
   * staging root is app-writable, so this never follows symlinks.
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
    const completed = new Set<string>();
    for (const job of this.jobs.values()) {
      const updated = Date.parse(job.updatedAt ?? '');
      const diagnostic =
        job.state === 'failed' || job.state === 'rolled_back' || job.state === 'interrupted';
      const recent = Number.isFinite(updated) && now - updated < this.stagingTtlMs;
      const preparations: string[] = [];
      if (job.preparationId) preparations.push(job.preparationId);
      if (job.releasePreparationId) preparations.push(job.releasePreparationId);
      for (const step of job.intermediate ?? []) preparations.push(step.preparationId);
      if (job.state === 'succeeded') {
        for (const preparation of preparations) completed.add(preparation);
        continue;
      }
      if (!this.jobNeedsRecovery(job) && !(diagnostic && recent)) continue;
      for (const preparation of preparations) keep.add(preparation);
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
      if (!completed.has(entry.name) && now - stats.mtimeMs < this.stagingTtlMs) continue;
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

  private currentReleaseId(): string | undefined {
    if (!this.releasesDir || !this.currentLink) return undefined;
    const link = lstat(this.currentLink);
    if (!link?.isSymbolicLink()) return undefined;
    let target: string;
    try {
      target = path.resolve(path.dirname(this.currentLink), fs.readlinkSync(this.currentLink));
    } catch {
      return undefined;
    }
    if (!inside(this.releasesDir, target) || target === this.releasesDir) return undefined;
    return path.basename(target);
  }

  /** The release the instance was serving immediately before the current one. */
  private previousReleaseId(currentReleaseId: string): string | undefined {
    return [...this.jobs.values()]
      .filter(
        (job) =>
          job.state === 'succeeded' &&
          job.toReleaseId === currentReleaseId &&
          job.fromReleaseId !== undefined &&
          job.fromReleaseId !== currentReleaseId,
      )
      .sort((left, right) => Date.parse(right.updatedAt ?? '') - Date.parse(left.updatedAt ?? ''))[0]
      ?.fromReleaseId;
  }

  private managedReleaseDirectory(directory: string, releaseId: string): boolean {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(directory, RELEASE_MANIFEST_FILE), 'utf8'));
    } catch {
      return false;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const manifest = raw as Record<string, unknown>;
    return (
      manifest.kind === RELEASE_MANIFEST_KIND &&
      manifest.releaseId === releaseId &&
      typeof manifest.version === 'string'
    );
  }

  /**
   * Keep the active release and the one the instance was serving immediately before it.
   * Bridge-path intermediates, failed targets and releases whose restore points have
   * aged out are removed. The restore flow reacquires an older release on demand.
   */
  cleanupReleases(): number {
    if (!this.releasesDir || !this.currentLink) return 0;
    if (this.activeJobId) return 0;
    if ([...this.jobs.values()].some((job) => this.jobNeedsRecovery(job))) return 0;
    const currentId = this.currentReleaseId();
    if (!currentId) return 0;
    const keep = new Set<string>([currentId]);
    const previous = this.previousReleaseId(currentId);
    if (previous) keep.add(previous);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.releasesDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (keep.has(entry.name)) continue;
      const target = path.join(this.releasesDir, entry.name);
      if (!inside(this.releasesDir, target) || target === this.releasesDir) continue;
      if (!this.managedReleaseDirectory(target, entry.name)) continue;
      try {
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
        console.log(`update controller removed unused release ${entry.name}`);
      } catch (error) {
        console.error(
          `update controller could not remove release ${entry.name}:`,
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
        let releasePreparation:
          | { preparationId: string; expectedManifestSha256: string }
          | undefined;
        if (parsed.preparationId !== undefined || parsed.expectedManifestSha256 !== undefined) {
          if (
            typeof parsed.preparationId !== 'string' ||
            !PREPARATION_ID.test(parsed.preparationId) ||
            typeof parsed.expectedManifestSha256 !== 'string' ||
            !SHA256.test(parsed.expectedManifestSha256)
          ) {
            respond(400, {
              error: 'the restore release preparation is invalid',
              code: 'bad_request',
            });
            return;
          }
          const preparedRoot = path.join(this.stagingDir, parsed.preparationId);
          const preparedStats = lstat(preparedRoot);
          if (
            !inside(this.realStaging(), preparedRoot) ||
            !preparedStats ||
            !preparedStats.isDirectory() ||
            preparedStats.isSymbolicLink()
          ) {
            respond(400, {
              error: 'the prepared restore release is not available',
              code: 'preparation_missing',
            });
            return;
          }
          releasePreparation = {
            preparationId: parsed.preparationId,
            expectedManifestSha256: parsed.expectedManifestSha256,
          };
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
          ...(releasePreparation
            ? {
                releasePreparationId: releasePreparation.preparationId,
                releaseExpectedManifestSha256: releasePreparation.expectedManifestSha256,
              }
            : {}),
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

  private finishExecution(): void {
    this.activeJobId = undefined;
    try {
      this.cleanupPreparedTrees();
      this.cleanupRetention();
      this.cleanupReleases();
    } catch (error) {
      console.error('update controller cleanup failed:', error instanceof Error ? error.message : String(error));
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
        this.finishExecution();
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
            ...(job.releasePreparationId && job.releaseExpectedManifestSha256
              ? {
                  release: {
                    treeRoot: path.join(this.stagingDir, job.releasePreparationId),
                    expectedManifestSha256: job.releaseExpectedManifestSha256,
                  },
                }
              : {}),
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
        this.finishExecution();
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
      this.finishExecution();
      return;
    }
    if (treeRoot === undefined || job.expectedManifestSha256 === undefined) {
      mark({
        state: 'failed',
        stage: 'validate',
        message: 'the update job is missing its prepared tree',
        recoveryRequired: false,
      });
      this.finishExecution();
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
      this.finishExecution();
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
    this.finishExecution();
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.ensureDirectories();
    this.loadJobs();
    this.cleanupPreparedTrees();
    this.cleanupRetention();
    this.cleanupReleases();
    this.cleanupTimer = setInterval(() => {
      try {
        this.cleanupPreparedTrees();
        this.cleanupRetention();
        this.cleanupReleases();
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
