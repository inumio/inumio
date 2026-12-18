import {
  UPDATE_CHANNEL_PATTERN,
  UPDATE_FEED_FORMAT,
  UPDATE_PACKAGE_FORMAT,
  UPDATE_FEED_KIND,
  type UpdateErrorCode,
  type UpdateFeed,
  type UpdatePackage,
  type UpdateRelease,
  type UpdateTrustedKey,
} from '../shared/updater.js';
import { compareSemver, isSemver } from '../server/version.js';
import { UpdateVerificationError, verifyUpdateEnvelope } from './signing.js';

const MAX_FEED_BYTES = 1024 * 1024;
const MAX_RELEASES = 2000;
const MAX_NOTES_LENGTH = 20_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;

export class UpdateNetworkError extends Error {
  readonly code = 'network' as const;

  constructor(message: string) {
    super(message);
    this.name = 'UpdateNetworkError';
  }
}

export class UpdateFeedError extends Error {
  readonly code: Extract<UpdateErrorCode, 'feed_invalid' | 'feed_stale' | 'feed_expired'>;

  constructor(
    code: Extract<UpdateErrorCode, 'feed_invalid' | 'feed_stale' | 'feed_expired'>,
    message: string,
  ) {
    super(message);
    this.name = 'UpdateFeedError';
    this.code = code;
  }
}

function objectRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new UpdateFeedError('feed_invalid', `${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function isoDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new UpdateFeedError('feed_invalid', `${label} is not a timestamp`);
  }
  return value;
}

function packageFrom(raw: unknown, index: number): UpdatePackage | undefined {
  if (raw === undefined) return undefined;
  const reference = objectRecord(raw, `release ${index + 1} package`);
  if (reference.format !== UPDATE_PACKAGE_FORMAT) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an unsupported package format`);
  }
  if (
    typeof reference.url !== 'string' ||
    reference.url.length === 0 ||
    reference.url.length > 2048
  ) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an invalid package URL`);
  }
  let url: URL;
  try {
    url = new URL(reference.url);
  } catch {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an invalid package URL`);
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} package URL contains credentials, a query or a fragment`);
  }
  const loopback =
    url.hostname === '127.0.0.1' ||
    url.hostname === '::1' ||
    url.hostname === '[::1]' ||
    url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} package URL must use HTTPS`);
  }
  if (
    typeof reference.size !== 'number' ||
    !Number.isSafeInteger(reference.size) ||
    reference.size <= 0 ||
    typeof reference.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(reference.sha256)
  ) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has invalid package identity`);
  }
  return {
    format: UPDATE_PACKAGE_FORMAT,
    url: url.href,
    size: reference.size,
    sha256: reference.sha256,
  };
}

function releaseFrom(raw: unknown, channel: string, index: number): UpdateRelease {
  const record = objectRecord(raw, `release ${index + 1}`);
  if (typeof record.version !== 'string' || !isSemver(record.version)) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an invalid version`);
  }
  if (record.channel !== channel) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} belongs to another channel`);
  }
  if (typeof record.releaseId !== 'string' || record.releaseId.length < 1 || record.releaseId.length > 128) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an invalid release id`);
  }
  const publishedAt = isoDate(record.publishedAt, `release ${index + 1} publishedAt`);
  if (record.notes !== undefined && (typeof record.notes !== 'string' || record.notes.length > MAX_NOTES_LENGTH)) {
    throw new UpdateFeedError('feed_invalid', `release ${index + 1} has invalid notes`);
  }
  let directFrom: string[] | undefined;
  if (record.directFrom !== undefined) {
    if (
      !Array.isArray(record.directFrom) ||
      record.directFrom.length > 64 ||
      record.directFrom.some((version) => typeof version !== 'string' || !isSemver(version))
    ) {
      throw new UpdateFeedError('feed_invalid', `release ${index + 1} has an invalid directFrom list`);
    }
    directFrom = [...record.directFrom] as string[];
  }
  const packageReference = packageFrom(record.package, index);
  return {
    version: record.version,
    channel,
    releaseId: record.releaseId,
    publishedAt,
    ...(record.notes === undefined ? {} : { notes: record.notes }),
    ...(packageReference ? { package: packageReference } : {}),
    ...(directFrom ? { directFrom } : {}),
  };
}

/**
 * Validate the signed feed at the trust boundary. Unknown future fields are ignored,
 * but every field used for a version decision must have the expected shape.
 */
export function parseUpdateFeed(
  payload: unknown,
  options: { channel: string; now?: Date },
): UpdateFeed {
  const record = objectRecord(payload, 'feed');
  if (record.kind !== UPDATE_FEED_KIND) {
    throw new UpdateFeedError('feed_invalid', 'the document is not an update feed');
  }
  if (record.formatVersion !== UPDATE_FEED_FORMAT) {
    throw new UpdateFeedError('feed_invalid', 'the update feed format is not supported');
  }
  if (typeof record.channel !== 'string' || !UPDATE_CHANNEL_PATTERN.test(record.channel)) {
    throw new UpdateFeedError('feed_invalid', 'the update feed has an invalid channel');
  }
  if (record.channel !== options.channel) {
    throw new UpdateFeedError('feed_invalid', 'the update feed belongs to another channel');
  }
  if (
    typeof record.sequence !== 'number' ||
    !Number.isSafeInteger(record.sequence) ||
    record.sequence < 0
  ) {
    throw new UpdateFeedError('feed_invalid', 'the update feed has an invalid sequence');
  }
  const publishedAt = isoDate(record.publishedAt, 'feed publishedAt');
  const expiresAt = isoDate(record.expiresAt, 'feed expiresAt');
  if (Date.parse(expiresAt) <= Date.parse(publishedAt)) {
    throw new UpdateFeedError('feed_invalid', 'the update feed expires before it was published');
  }
  const now = (options.now ?? new Date()).getTime();
  if (now > Date.parse(expiresAt)) {
    throw new UpdateFeedError('feed_expired', 'the update feed has expired');
  }
  if (!Array.isArray(record.releases) || record.releases.length > MAX_RELEASES) {
    throw new UpdateFeedError('feed_invalid', 'the update feed has an invalid release list');
  }
  const releases: UpdateRelease[] = [];
  const versions = new Set<string>();
  const releaseIds = new Set<string>();
  for (const [index, raw] of record.releases.entries()) {
    const release = releaseFrom(raw, options.channel, index);
    if (versions.has(release.version)) {
      throw new UpdateFeedError('feed_invalid', 'the update feed repeats a version');
    }
    if (releaseIds.has(release.releaseId)) {
      throw new UpdateFeedError('feed_invalid', 'the update feed repeats a release id');
    }
    versions.add(release.version);
    releaseIds.add(release.releaseId);
    releases.push(release);
  }
  return {
    kind: UPDATE_FEED_KIND,
    formatVersion: UPDATE_FEED_FORMAT,
    channel: options.channel,
    sequence: record.sequence,
    publishedAt,
    expiresAt,
    releases,
  };
}

/** The newest signed release that is newer than the running version. */
export function selectUpdate(feed: UpdateFeed, currentVersion: string): UpdateRelease | undefined {
  let selected: UpdateRelease | undefined;
  for (const release of feed.releases) {
    if (compareSemver(release.version, currentVersion) <= 0) continue;
    if (!selected || compareSemver(release.version, selected.version) > 0) selected = release;
  }
  return selected;
}

function assertFeedTransport(url: URL, production: boolean): void {
  if (url.username !== '' || url.password !== '') {
    throw new UpdateFeedError('feed_invalid', 'update feed URLs must not contain credentials');
  }
  if (url.protocol === 'https:') return;
  const loopback =
    url.hostname === '127.0.0.1' ||
    url.hostname === '::1' ||
    url.hostname === '[::1]' ||
    url.hostname === 'localhost';
  if (url.protocol === 'http:' && loopback && !production) return;
  throw new UpdateFeedError('feed_invalid', 'the update feed must use HTTPS');
}

export function validateUpdateFeedUrl(value: string, production: boolean): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UpdateFeedError('feed_invalid', 'the update feed URL is invalid');
  }
  if (url.hash !== '' || url.search !== '') {
    throw new UpdateFeedError('feed_invalid', 'the update feed URL must not contain a query or fragment');
  }
  assertFeedTransport(url, production);
  return url;
}

async function readLimited(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    throw new UpdateFeedError('feed_invalid', 'the update feed is too large');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new UpdateFeedError('feed_invalid', 'the update feed is too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/**
 * Fetch and verify the one configured feed. The administrator's click is the only
 * caller; this function opens a single connection and follows at most three
 * same-origin redirects. It sends no cookies, credentials, workspace identifier or
 * version, and refuses a redirect that leaves the configured origin.
 */
export async function fetchUpdateFeed(options: {
  feedUrl: string;
  channel: string;
  trustedKeys: UpdateTrustedKey[];
  production: boolean;
  now?: Date;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<UpdateFeed> {
  const initial = validateUpdateFeedUrl(options.feedUrl, options.production);
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);
  let url = initial;
  let response: Response | undefined;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: {
          accept: 'application/json',
          'cache-control': 'no-store',
          'user-agent': 'inumio-update-check',
        },
      });
    } catch {
      throw new UpdateNetworkError('The update feed could not be reached.');
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || redirects === MAX_REDIRECTS) {
        throw new UpdateFeedError('feed_invalid', 'the update feed redirected too many times');
      }
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new UpdateFeedError('feed_invalid', 'the update feed returned an invalid redirect');
      }
      if (next.origin !== initial.origin) {
        throw new UpdateFeedError('feed_invalid', 'the update feed redirected to another origin');
      }
      validateUpdateFeedUrl(next.href, options.production);
      url = next;
      continue;
    }
    break;
  }
  if (!response) throw new UpdateNetworkError('The update feed could not be reached.');
  if (response.status !== 200) {
    throw new UpdateNetworkError(`The update feed answered with HTTP ${response.status}.`);
  }
  let bytes: Buffer;
  try {
    bytes = await readLimited(response, MAX_FEED_BYTES);
  } catch (error) {
    if (error instanceof UpdateFeedError) throw error;
    throw new UpdateNetworkError('The update feed response could not be read.');
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new UpdateFeedError('feed_invalid', 'the update feed is not valid JSON');
  }
  let payload: unknown;
  try {
    payload = verifyUpdateEnvelope(envelope, {
      kind: UPDATE_FEED_KIND,
      role: 'feed',
      trustedKeys: options.trustedKeys,
      ...(options.now ? { now: options.now } : {}),
    });
  } catch (error) {
    if (error instanceof UpdateVerificationError) {
      throw new UpdateFeedError('feed_invalid', error.message);
    }
    throw new UpdateFeedError('feed_invalid', 'the update feed could not be verified');
  }
  return parseUpdateFeed(payload, {
    channel: options.channel,
    ...(options.now ? { now: options.now } : {}),
  });
}
