import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync, backup } from 'node:sqlite';
import type { FileMutationGate } from './file-mutation-gate.js';

const HOOK_VERSION = 1;
const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;
const MAX_REQUEST_BYTES = 16 * 1024;
const BACKUP_METADATA_FILE = '.inumio-backup-metadata.json';

interface StagedMetadataEntry {
  mode: number;
  uid: number;
  gid: number;
  mtimeMs: number;
}

type StagedMetadata = Record<string, StagedMetadataEntry>;

export interface BackupSnapshotHookOptions {
  socketPath: string;
  /** Optional supplementary group allowed to read staged snapshots and connect to the socket. */
  socketGroup?: string;
  stagingRoot: string;
  dbPath: string;
  uploadsDir: string;
  aiEnvFile?: string;
  version: string;
  gate: FileMutationGate;
  gateActive: () => boolean;
  log?: Pick<Console, 'error' | 'warn'>;
}

interface StagingAccess {
  groupGid: number;
  directoryMode: number;
  fileMode: number;
}

function lookupGroupGid(groupName: string): number {
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(groupName)) {
    throw new Error('backup hook socket group name is invalid');
  }
  const entry = fs
    .readFileSync('/etc/group', 'utf8')
    .split('\n')
    .map((line) => line.split(':'))
    .find((fields) => fields[0] === groupName);
  const gid = entry ? Number(entry[2]) : Number.NaN;
  if (!Number.isInteger(gid) || gid < 0) {
    throw new Error(`backup hook socket group ${groupName} does not exist`);
  }
  return gid;
}

function resolveStagingAccess(groupName: string | undefined): StagingAccess | null {
  if (!groupName) return null;
  const groupGid = lookupGroupGid(groupName);
  const groups = typeof process.getgroups === 'function' ? process.getgroups() : [];
  if (process.getgid?.() !== groupGid && !groups.includes(groupGid)) {
    throw new Error(
      `backup hook socket group ${groupName} is not a supplementary group of the product service`,
    );
  }
  return { groupGid, directoryMode: 0o750, fileMode: 0o640 };
}

function applyStagingAccess(target: string, mode: number, access: StagingAccess | null): void {
  if (!access) return;
  fs.chmodSync(target, mode);
  fs.chownSync(target, -1, access.groupGid);
}

function stagedMetadata(stats: fs.Stats): StagedMetadataEntry {
  return {
    mode: stats.mode & 0o7777,
    uid: stats.uid,
    gid: stats.gid,
    mtimeMs: stats.mtimeMs,
  };
}

interface SnapshotManifest {
  formatVersion: number;
  snapshotId: string;
  version: string;
  capturedAt: string;
  fenceStartedAt: string;
  fenceMs: number;
  database: string;
  uploads: string;
  config: string[];
  consistency: string;
  fileStaging: {
    hardLinks: number;
    copies: number;
    directories: number;
  };
}

interface SnapshotResult {
  snapshotId: string;
  directory: string;
  manifest: SnapshotManifest;
}

class SnapshotRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.name = 'SnapshotRequestError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function assertSnapshotId(snapshotId: unknown): string {
  if (typeof snapshotId !== 'string' || !SNAPSHOT_ID_PATTERN.test(snapshotId)) {
    throw new SnapshotRequestError(
      400,
      'invalid-snapshot-id',
      'snapshotId must be 8-200 characters of letters, digits, dot, underscore, colon, or hyphen',
    );
  }
  return snapshotId;
}

async function socketInUse(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (tooLarge) {
        reject(new SnapshotRequestError(413, 'request-too-large', 'the request body is too large'));
        return;
      }
      if (size === 0) {
        reject(new SnapshotRequestError(400, 'invalid-json', 'a JSON request body is required'));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
      } catch {
        reject(new SnapshotRequestError(400, 'invalid-json', 'the request body is not valid JSON'));
      }
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    Connection: 'close',
    ...headers,
  });
  res.end(body);
}

function sendError(res: http.ServerResponse, error: unknown, log: Pick<Console, 'error'>): void {
  if (error instanceof SnapshotRequestError) {
    const headers: Record<string, string> = {};
    if (error.retryAfter !== undefined) headers['Retry-After'] = String(error.retryAfter);
    sendJson(res, error.status, { error: error.code, message: error.message }, headers);
    return;
  }
  log.error('backup snapshot hook failed', error);
  sendJson(res, 500, { error: 'snapshot-failed', message: 'the snapshot could not be completed' });
}

type LinkOutcome = SnapshotManifest['fileStaging'];

function linkOrCopyFile(
  source: string,
  destination: string,
  outcome: LinkOutcome,
  access: StagingAccess | null,
): void {
  if (access) {
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    applyStagingAccess(destination, access.fileMode, access);
    outcome.copies += 1;
    return;
  }
  try {
    fs.linkSync(source, destination);
    outcome.hardLinks += 1;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EMLINK' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') {
      throw error;
    }
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    outcome.copies += 1;
  }
}

function stageTree(
  sourceDirectory: string,
  destinationDirectory: string,
  outcome: LinkOutcome,
  access: StagingAccess | null,
  metadata: StagedMetadata,
  relativeRoot = 'uploads',
): void {
  const root = lstat(sourceDirectory);
  if (!root) throw new Error('the uploads directory does not exist');
  if (root.isSymbolicLink() || !root.isDirectory()) {
    throw new Error('the uploads path is not a plain directory');
  }
  metadata[relativeRoot] = stagedMetadata(root);
  fs.mkdirSync(destinationDirectory, { recursive: true, mode: 0o700 });
  applyStagingAccess(destinationDirectory, access?.directoryMode ?? 0o700, access);
  for (const name of fs.readdirSync(sourceDirectory)) {
    const source = path.join(sourceDirectory, name);
    const destination = path.join(destinationDirectory, name);
    const stats = fs.lstatSync(source);
    if (stats.isSymbolicLink()) {
      throw new Error('symlinks are not allowed in the upload tree');
    }
    if (stats.isDirectory()) {
      outcome.directories += 1;
      metadata[`${relativeRoot}/${name}`] = stagedMetadata(stats);
      stageDirectory(source, destination, outcome, access, metadata, `${relativeRoot}/${name}`);
    } else if (stats.isFile()) {
      metadata[`${relativeRoot}/${name}`] = stagedMetadata(stats);
      linkOrCopyFile(source, destination, outcome, access);
    } else {
      throw new Error('the upload tree contains a file type that cannot be staged');
    }
  }
}

function stageDirectory(
  sourceDirectory: string,
  destinationDirectory: string,
  outcome: LinkOutcome,
  access: StagingAccess | null,
  metadata: StagedMetadata,
  relativeRoot: string,
): void {
  fs.mkdirSync(destinationDirectory, { mode: 0o700 });
  applyStagingAccess(destinationDirectory, access?.directoryMode ?? 0o700, access);
  for (const name of fs.readdirSync(sourceDirectory)) {
    const source = path.join(sourceDirectory, name);
    const destination = path.join(destinationDirectory, name);
    const stats = fs.lstatSync(source);
    if (stats.isSymbolicLink()) {
      throw new Error('symlinks are not allowed in the upload tree');
    }
    if (stats.isDirectory()) {
      outcome.directories += 1;
      metadata[`${relativeRoot}/${name}`] = stagedMetadata(stats);
      stageDirectory(source, destination, outcome, access, metadata, `${relativeRoot}/${name}`);
    } else if (stats.isFile()) {
      metadata[`${relativeRoot}/${name}`] = stagedMetadata(stats);
      linkOrCopyFile(source, destination, outcome, access);
    } else {
      throw new Error('the upload tree contains a file type that cannot be staged');
    }
  }
}

function copyFile(
  source: string,
  destination: string,
  access: StagingAccess | null,
): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  applyStagingAccess(path.dirname(destination), access?.directoryMode ?? 0o700, access);
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  if (access) applyStagingAccess(destination, access.fileMode, access);
  else fs.chmodSync(destination, 0o600);
}

function backupDatabase(sourcePath: string, destinationPath: string): Promise<void> {
  return (async () => {
    const source = new DatabaseSync(sourcePath, { readOnly: true });
    try {
      await backup(source, destinationPath);
    } finally {
      source.close();
    }
    const snapshot = new DatabaseSync(destinationPath);
    try {
      snapshot.exec('PRAGMA journal_mode = DELETE;');
      const check = snapshot.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
      if (check.length !== 1 || check[0]?.integrity_check !== 'ok') {
        throw new Error('the database snapshot failed its integrity check');
      }
    } finally {
      snapshot.close();
    }
  })();
}

export class BackupSnapshotHook {
  private readonly options: BackupSnapshotHookOptions;
  private readonly log: Pick<Console, 'error' | 'warn'>;
  private readonly stagingAccess: StagingAccess | null;
  private server: http.Server | undefined;
  private snapshotInProgress = false;

  constructor(options: BackupSnapshotHookOptions) {
    this.options = options;
    this.log = options.log ?? console;
    for (const [label, value] of [
      ['socketPath', options.socketPath],
      ['stagingRoot', options.stagingRoot],
      ['dbPath', options.dbPath],
      ['uploadsDir', options.uploadsDir],
    ] as const) {
      if (!path.isAbsolute(value)) throw new Error(`the backup hook ${label} must be absolute`);
    }
    if (options.socketGroup !== undefined && typeof options.socketGroup !== 'string') {
      throw new Error('the backup hook socket group must be a name');
    }
    this.stagingAccess = resolveStagingAccess(options.socketGroup);
    if (
      isWithin(options.uploadsDir, options.stagingRoot)
      || isWithin(options.stagingRoot, options.uploadsDir)
      || options.uploadsDir === options.stagingRoot
    ) {
      throw new Error('the backup staging directory must not overlap the uploads directory');
    }
    if (isWithin(options.uploadsDir, options.socketPath) || options.socketPath === options.uploadsDir) {
      throw new Error('the backup hook socket must not be inside the uploads directory');
    }
    if (options.aiEnvFile && (isWithin(options.uploadsDir, options.aiEnvFile) || isWithin(options.stagingRoot, options.aiEnvFile))) {
      throw new Error('the AI environment file must not be inside the uploads or staging directory');
    }
  }

  async start(): Promise<void> {
    if (this.server) throw new Error('the backup hook is already listening');
    const stagingStats = lstat(this.options.stagingRoot);
    if (stagingStats) {
      if (stagingStats.isSymbolicLink() || !stagingStats.isDirectory()) {
        throw new Error('the backup staging path is not a plain directory');
      }
    } else {
      fs.mkdirSync(this.options.stagingRoot, { recursive: true, mode: 0o700 });
    }
    fs.chmodSync(this.options.stagingRoot, this.stagingAccess?.directoryMode ?? 0o700);
    if (this.stagingAccess) {
      fs.chownSync(this.options.stagingRoot, -1, this.stagingAccess.groupGid);
    }
    const socketDirectory = path.dirname(this.options.socketPath);
    const directoryStats = lstat(socketDirectory);
    if (!directoryStats || directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
      throw new Error('the backup hook socket directory is not a plain directory');
    }
    if (this.stagingAccess) {
      fs.chmodSync(socketDirectory, 0o710);
      fs.chownSync(socketDirectory, -1, this.stagingAccess.groupGid);
    }
    const existing = lstat(this.options.socketPath);
    if (existing) {
      if (!existing.isSocket()) {
        throw new Error('the backup hook socket path exists and is not a socket');
      }
      if (await socketInUse(this.options.socketPath)) {
        throw new Error('the backup hook socket is already in use');
      }
      fs.unlinkSync(this.options.socketPath);
    }
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    server.on('clientError', (_error, socket) => {
      socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.options.socketPath);
    });
    fs.chmodSync(this.options.socketPath, this.stagingAccess ? 0o660 : 0o600);
    if (this.stagingAccess) {
      fs.chownSync(this.options.socketPath, -1, this.stagingAccess.groupGid);
    }
    this.server = server;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
    const stats = lstat(this.options.socketPath);
    if (stats?.isSocket()) {
      try {
        fs.unlinkSync(this.options.socketPath);
      } catch {
        // A stale socket is cleaned by the next start.
      }
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const rawUrl = req.url ?? '/';
      const url = new URL(rawUrl, 'http://backup-hook');
      if (url.pathname === '/v1/status' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          hook: 'backup',
          version: HOOK_VERSION,
          snapshotInProgress: this.snapshotInProgress,
          updateGateActive: this.options.gateActive(),
        });
        return;
      }
      if (url.pathname === '/v1/snapshot' && req.method === 'POST') {
        if (this.options.gateActive()) {
          throw new SnapshotRequestError(503, 'update-gate-active', 'an update is in progress', 5);
        }
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new SnapshotRequestError(400, 'invalid-request', 'the request body must be a JSON object');
        }
        const snapshotId = assertSnapshotId((body as { snapshotId?: unknown }).snapshotId);
        const result = await this.takeSnapshot(snapshotId);
        sendJson(res, 201, result);
        return;
      }
      const releaseMatch = /^\/v1\/snapshot\/([^/]+)$/.exec(url.pathname);
      if (releaseMatch && req.method === 'DELETE') {
        let snapshotId: string;
        try {
          snapshotId = decodeURIComponent(releaseMatch[1] ?? '');
        } catch {
          throw new SnapshotRequestError(400, 'invalid-snapshot-id', 'the snapshotId in the path is not valid');
        }
        assertSnapshotId(snapshotId);
        const released = this.releaseSnapshot(snapshotId);
        if (!released) throw new SnapshotRequestError(404, 'snapshot-not-found', 'the snapshot is not staged');
        sendJson(res, 200, { snapshotId, released: true });
        return;
      }
      if (url.pathname === '/v1/snapshot' || releaseMatch) {
        throw new SnapshotRequestError(405, 'method-not-allowed', 'the method is not allowed');
      }
      throw new SnapshotRequestError(404, 'not-found', 'the requested operation does not exist');
    } catch (error) {
      sendError(res, error, this.log);
    }
  }

  private async takeSnapshot(snapshotId: string): Promise<SnapshotResult> {
    if (this.snapshotInProgress) {
      throw new SnapshotRequestError(409, 'snapshot-in-progress', 'another snapshot is already being staged');
    }
    const finalDirectory = path.join(this.options.stagingRoot, snapshotId);
    if (lstat(finalDirectory)) {
      throw new SnapshotRequestError(409, 'snapshot-exists', 'a staged snapshot with this ID already exists');
    }
    this.snapshotInProgress = true;
    let fenceStarted = false;
    let temporary: string | undefined;
    try {
      await this.options.gate.beginFence();
      fenceStarted = true;
      const fenceStartedAt = new Date().toISOString();
      const started = performance.now();
      temporary = fs.mkdtempSync(path.join(this.options.stagingRoot, '.incoming-'));
      fs.chmodSync(temporary, this.stagingAccess?.directoryMode ?? 0o700);
      if (this.stagingAccess) {
        fs.chownSync(temporary, -1, this.stagingAccess.groupGid);
      }
      const metadata: StagedMetadata = {
        'database.sqlite': stagedMetadata(fs.statSync(this.options.dbPath)),
      };
      await backupDatabase(this.options.dbPath, path.join(temporary, 'database.sqlite'));
      applyStagingAccess(
        path.join(temporary, 'database.sqlite'),
        this.stagingAccess?.fileMode ?? 0o600,
        this.stagingAccess,
      );
      const fileStaging: LinkOutcome = { hardLinks: 0, copies: 0, directories: 0 };
      stageTree(
        this.options.uploadsDir,
        path.join(temporary, 'uploads'),
        fileStaging,
        this.stagingAccess,
        metadata,
      );
      const config: string[] = [];
      if (this.options.aiEnvFile && fs.existsSync(this.options.aiEnvFile)) {
        metadata['config/ai.env'] = stagedMetadata(fs.statSync(this.options.aiEnvFile));
        copyFile(
          this.options.aiEnvFile,
          path.join(temporary, 'config', 'ai.env'),
          this.stagingAccess,
        );
        config.push('config/ai.env');
      }
      const fenceMs = Math.max(0, Math.round(performance.now() - started));
      const manifest: SnapshotManifest = {
        formatVersion: 1,
        snapshotId,
        version: this.options.version,
        capturedAt: fenceStartedAt,
        fenceStartedAt,
        fenceMs,
        database: 'database.sqlite',
        uploads: 'uploads',
        config,
        consistency: 'online-sqlite-backup-with-file-mutation-fence',
        fileStaging,
      };
      fs.writeFileSync(
        path.join(temporary, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        { mode: this.stagingAccess?.fileMode ?? 0o600 },
      );
      applyStagingAccess(
        path.join(temporary, 'manifest.json'),
        this.stagingAccess?.fileMode ?? 0o600,
        this.stagingAccess,
      );
      const metadataPath = path.join(temporary, BACKUP_METADATA_FILE);
      fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, {
        mode: this.stagingAccess?.fileMode ?? 0o600,
      });
      applyStagingAccess(
        metadataPath,
        this.stagingAccess?.fileMode ?? 0o600,
        this.stagingAccess,
      );
      fs.renameSync(temporary, finalDirectory);
      temporary = undefined;
      return { snapshotId, directory: finalDirectory, manifest };
    } finally {
      try {
        if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
      } finally {
        if (fenceStarted) this.options.gate.endFence();
        this.snapshotInProgress = false;
      }
    }
  }

  private releaseSnapshot(snapshotId: string): boolean {
    const directory = path.join(this.options.stagingRoot, snapshotId);
    const stats = lstat(directory);
    if (!stats) return false;
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new SnapshotRequestError(409, 'invalid-snapshot', 'the staged snapshot is not a plain directory');
    }
    fs.rmSync(directory, { recursive: true, force: true });
    return true;
  }
}
