import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { UpdatePackage } from '../shared/updater.js';

export class UpdateDownloadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'UpdateDownloadError';
    this.code = code;
  }
}

export interface DownloadUpdatePackageOptions {
  directory: string;
  allowedOrigins: string[];
  maxBytes: number;
  production: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface DownloadedPackage {
  path: string;
  bytes: number;
  sha256: string;
}

function isLoopback(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]' || hostname === 'localhost';
}

function validateLocation(
  value: URL,
  production: boolean,
  allowQuery: boolean,
): URL {
  if (value.username !== '' || value.password !== '' || value.hash !== '') {
    throw new UpdateDownloadError('download_url', 'The package URL is not safe.');
  }
  if (value.protocol !== 'https:' && !(value.protocol === 'http:' && !production && isLoopback(value.hostname))) {
    throw new UpdateDownloadError('download_url', 'The package must be downloaded over HTTPS.');
  }
  if (!allowQuery && (value.search !== '' || value.pathname.endsWith('/'))) {
    throw new UpdateDownloadError('download_url', 'The package URL is not exact.');
  }
  return value;
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Fetch exactly the package reference that a signed feed supplied. Redirects are followed
 * manually so every hop stays inside the configured asset origins; the response is
 * streamed to a private file, capped, and checked against the signed size and SHA-256
 * before the caller may extract it.
 */
export async function downloadUpdatePackage(
  reference: UpdatePackage,
  options: DownloadUpdatePackageOptions,
): Promise<DownloadedPackage> {
  if (reference.size <= 0 || reference.size > options.maxBytes) {
    throw new UpdateDownloadError('download_size', 'The package is outside the allowed size range.');
  }
  if (!/^[0-9a-f]{64}$/.test(reference.sha256)) {
    throw new UpdateDownloadError('download_identity', 'The package reference has an invalid digest.');
  }
  const allowed = new Set(options.allowedOrigins.map((origin) => new URL(origin).origin));
  if (allowed.size === 0) {
    throw new UpdateDownloadError('download_origin', 'No package download origins are configured.');
  }
  let current = validateLocation(new URL(reference.url), options.production, false);
  if (!allowed.has(current.origin)) {
    throw new UpdateDownloadError('download_origin', 'The package is not on a configured download origin.');
  }
  const directory = path.resolve(options.directory);
  const directoryStats = lstat(directory);
  if (!directoryStats) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = lstat(directory);
  if (!root || !root.isDirectory() || root.isSymbolicLink()) {
    throw new UpdateDownloadError('download_directory', 'The package download directory is not safe.');
  }
  fs.chmodSync(directory, 0o700);
  const destination = path.join(directory, `.download-${crypto.randomUUID()}.part`);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new UpdateDownloadError('download_timeout', 'The package download timed out.')),
    options.timeoutMs ?? 10 * 60 * 1000,
  );
  let descriptor: number | undefined;
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    let response: Response | undefined;
    for (let redirects = 0; ; redirects += 1) {
      if (redirects > 5) {
        throw new UpdateDownloadError('download_redirect', 'The package download redirected too many times.');
      }
      response = await fetchImpl(current.href, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal,
        headers: { accept: 'application/octet-stream', 'accept-encoding': 'identity' },
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      if (!location) {
        throw new UpdateDownloadError('download_redirect', 'The package download redirect has no destination.');
      }
      await response.body?.cancel().catch(() => undefined);
      current = validateLocation(new URL(location, current), options.production, true);
      if (!allowed.has(current.origin)) {
        throw new UpdateDownloadError('download_origin', 'The package redirected to an unconfigured origin.');
      }
    }
    if (!response) throw new UpdateDownloadError('download_network', 'The package download did not start.');
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpdateDownloadError('download_server', 'The package server refused the download.');
    }
    if (!response.body) {
      throw new UpdateDownloadError('download_server', 'The package server returned no content.');
    }
    const declared = response.headers.get('content-length');
    if (declared !== null) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0 || length > reference.size) {
        throw new UpdateDownloadError('download_size', 'The package server declared the wrong size.');
      }
    }
    descriptor = fs.openSync(destination, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    let total = 0;
    const stream = Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
    );
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > reference.size) {
        throw new UpdateDownloadError('download_size', 'The package is larger than its signed size.');
      }
      hash.update(buffer);
      let written = 0;
      while (written < buffer.length) {
        written += fs.writeSync(descriptor, buffer, written, buffer.length - written);
      }
    }
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    const sha256 = hash.digest('hex');
    if (total !== reference.size || sha256 !== reference.sha256) {
      throw new UpdateDownloadError('download_verify', 'The downloaded package did not match its signed digest.');
    }
    return { path: destination, bytes: total, sha256 };
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The original failure is more useful.
      }
    }
    fs.rmSync(destination, { force: true });
    if (error instanceof UpdateDownloadError) throw error;
    if (controller.signal.aborted) {
      throw new UpdateDownloadError('download_timeout', 'The package download timed out.');
    }
    throw new UpdateDownloadError('download_network', 'The package download failed.');
  } finally {
    clearTimeout(timeout);
  }
}
