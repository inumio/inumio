import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  UPDATE_PACKAGE_FORMAT,
  type UpdateAttempt,
  type UpdatePackage,
  type UpdateRelease,
} from '../shared/updater.js';

const MAX_STATE_BYTES = 512 * 1024;

export class UpdateStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateStateError';
  }
}

export interface UpdateHighWater {
  feedUrl: string;
  channel: string;
  sequence: number;
  at: string;
}

export interface UpdateState {
  formatVersion: 1;
  /** Automatic periodic checks. Missing in older state files means off. */
  autoCheck: boolean;
  lastAttempt?: UpdateAttempt;
  lastSuccessful?: UpdateAttempt;
  highWater?: UpdateHighWater;
  /** The last available release announced to administrators; avoids repeat toasts. */
  notifiedReleaseId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function packageReference(raw: unknown): UpdatePackage | undefined {
  if (!isRecord(raw) || raw.format !== UPDATE_PACKAGE_FORMAT) return undefined;
  if (
    typeof raw.url !== 'string' ||
    raw.url.length === 0 ||
    raw.url.length > 2048 ||
    typeof raw.size !== 'number' ||
    !Number.isSafeInteger(raw.size) ||
    raw.size <= 0 ||
    typeof raw.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(raw.sha256)
  ) {
    return undefined;
  }
  try {
    const url = new URL(raw.url);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.hash !== ''
    ) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return { format: UPDATE_PACKAGE_FORMAT, url: raw.url, size: raw.size, sha256: raw.sha256 };
}

function releaseRecord(raw: unknown): UpdateRelease | undefined {
  if (!isRecord(raw)) return undefined;
  if (
    typeof raw.version !== 'string' ||
    typeof raw.channel !== 'string' ||
    typeof raw.releaseId !== 'string' ||
    typeof raw.publishedAt !== 'string'
  ) {
    return undefined;
  }
  let directFrom: string[] | undefined;
  if (raw.directFrom !== undefined) {
    if (
      !Array.isArray(raw.directFrom) ||
      raw.directFrom.length > 64 ||
      raw.directFrom.some((version) => typeof version !== 'string')
    ) {
      return undefined;
    }
    directFrom = [...raw.directFrom] as string[];
  }
  const packageRef = raw.package === undefined ? undefined : packageReference(raw.package);
  if (raw.package !== undefined && !packageRef) return undefined;
  return {
    version: raw.version,
    channel: raw.channel,
    releaseId: raw.releaseId,
    publishedAt: raw.publishedAt,
    ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}),
    ...(packageRef ? { package: packageRef } : {}),
    ...(directFrom ? { directFrom } : {}),
  };
}

function checkAttempt(raw: unknown): UpdateAttempt | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at))) return undefined;
  if (typeof raw.currentVersion !== 'string') return undefined;
  if (raw.outcome !== 'available' && raw.outcome !== 'up-to-date' && raw.outcome !== 'error') {
    return undefined;
  }
  if (raw.outcome === 'error') {
    if (typeof raw.message !== 'string' || typeof raw.code !== 'string') return undefined;
    return {
      at: raw.at,
      currentVersion: raw.currentVersion,
      outcome: 'error',
      code: raw.code as UpdateAttempt['code'],
      message: raw.message,
    };
  }
  if (raw.outcome === 'up-to-date') {
    // An up-to-date attempt has no release or path. Requiring a release here would make
    // the state unwritable-but-unreadable and block every later check.
    if (raw.release !== undefined || raw.path !== undefined) return undefined;
    return {
      at: raw.at,
      currentVersion: raw.currentVersion,
      outcome: 'up-to-date',
    };
  }
  const release = releaseRecord(raw.release);
  if (!release) return undefined;
  let path: UpdateRelease[] | undefined;
  if (raw.path !== undefined) {
    if (!Array.isArray(raw.path) || raw.path.length < 1 || raw.path.length > 64) return undefined;
    const entries: UpdateRelease[] = [];
    for (const entry of raw.path) {
      const parsed = releaseRecord(entry);
      if (!parsed) return undefined;
      entries.push(parsed);
    }
    const last = entries[entries.length - 1];
    if (!last || last.version !== release.version || last.releaseId !== release.releaseId) {
      return undefined;
    }
    path = entries;
  }
  return {
    at: raw.at,
    currentVersion: raw.currentVersion,
    outcome: 'available',
    release,
    ...(path ? { path } : {}),
  };
}

export function emptyUpdateState(): UpdateState {
  return { formatVersion: 1, autoCheck: false };
}

/** A check without durable history must not silently become a new history. */
export function readUpdateState(file: string): UpdateState {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyUpdateState();
    throw new UpdateStateError('the update state could not be read');
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_STATE_BYTES) {
    throw new UpdateStateError('the update state is not a readable regular file');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new UpdateStateError('the update state is not valid JSON');
  }
  if (!isRecord(raw) || raw.formatVersion !== 1) {
    throw new UpdateStateError('the update state format is not supported');
  }
  const state: UpdateState = { formatVersion: 1, autoCheck: false };
  if (raw.autoCheck !== undefined) {
    if (typeof raw.autoCheck !== 'boolean') {
      throw new UpdateStateError('the update state has an invalid automatic check setting');
    }
    state.autoCheck = raw.autoCheck;
  }
  if (raw.notifiedReleaseId !== undefined) {
    if (
      typeof raw.notifiedReleaseId !== 'string' ||
      raw.notifiedReleaseId.length < 1 ||
      raw.notifiedReleaseId.length > 128
    ) {
      throw new UpdateStateError('the update state has an invalid notification marker');
    }
    state.notifiedReleaseId = raw.notifiedReleaseId;
  }
  if (raw.lastAttempt !== undefined) {
    const attempt = checkAttempt(raw.lastAttempt);
    if (!attempt) throw new UpdateStateError('the update state has an invalid last attempt');
    state.lastAttempt = attempt;
  }
  if (raw.lastSuccessful !== undefined) {
    const attempt = checkAttempt(raw.lastSuccessful);
    if (!attempt || attempt.outcome === 'error') {
      throw new UpdateStateError('the update state has an invalid last success');
    }
    state.lastSuccessful = attempt;
  }
  if (raw.highWater !== undefined) {
    if (!isRecord(raw.highWater)) throw new UpdateStateError('the update state has an invalid high-water mark');
    const feedUrl = raw.highWater.feedUrl;
    const channel = raw.highWater.channel;
    const sequence = raw.highWater.sequence;
    const at = raw.highWater.at;
    if (
      typeof feedUrl !== 'string' ||
      typeof channel !== 'string' ||
      typeof sequence !== 'number' ||
      !Number.isSafeInteger(sequence) ||
      sequence < 0 ||
      typeof at !== 'string' ||
      !Number.isFinite(Date.parse(at))
    ) {
      throw new UpdateStateError('the update state has an invalid high-water mark');
    }
    state.highWater = { feedUrl, channel, sequence, at };
  }
  return state;
}

/** Replace the state file atomically and durably; a half-written JSON file is never named. */
export function writeUpdateState(file: string, state: UpdateState): void {
  const directory = path.dirname(file);
  try {
    const parent = fs.lstatSync(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new UpdateStateError('the update state directory is not safe');
    }
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
      throw new UpdateStateError('the update state path is not a regular file');
    }
  } catch (error) {
    if (error instanceof UpdateStateError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new UpdateStateError('the update state directory could not be read');
    }
  }
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
    try {
      const directoryDescriptor = fs.openSync(directory, 'r');
      try {
        fs.fsyncSync(directoryDescriptor);
      } finally {
        fs.closeSync(directoryDescriptor);
      }
    } catch {
      // Some filesystems do not support fsync on a directory. The file itself is durable.
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Nothing useful remains to do.
      }
    }
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Leave no temporary file only when it was created.
    }
    if (error instanceof UpdateStateError) throw error;
    throw new UpdateStateError('the update state could not be saved');
  }
}
