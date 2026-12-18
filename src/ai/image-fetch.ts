import { promises as dns } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { sniffImage } from '../server/image-sniff.js';

/**
 * Guarded fetch for image URLs in human message context (K4). The transport is
 * injectable for tests, but the checks in `fetchGuardedImage` always run: http/https
 * only, no userinfo, every resolved address public, redirects re-checked (at most
 * three, no scheme downgrade), a pinned connection address, a five-second timeout, a
 * streamed byte cap and a raster sniff. No cookie, credential or auth header is sent.
 */

export interface ImageTransportRequest {
  url: URL;
  /** The validated address to connect to; the request never re-resolves the name. */
  address: string;
  family: 4 | 6;
  maxBytes: number;
  signal: AbortSignal;
}

export interface ImageTransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Uint8Array;
}

export type ImageTransport = (request: ImageTransportRequest) => Promise<ImageTransportResponse>;

export interface GuardedImage {
  bytes: Uint8Array;
  mime: string;
}

export class ImageFetchError extends Error {
  readonly host: string;
  readonly reason: string;

  constructor(host: string, reason: string) {
    super(`image fetch refused for ${host}: ${reason}`);
    this.name = 'ImageFetchError';
    this.host = host;
    this.reason = reason;
  }
}

interface LookupAddress {
  address: string;
  family: number;
}

export interface GuardedFetchOptions {
  transport?: ImageTransport;
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  timeoutMs?: number;
}

const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 5000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function parseIPv4(ip: string): number[] | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return undefined;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const value = Number(part);
    if (value < 0 || value > 255) return undefined;
    bytes.push(value);
  }
  return bytes;
}

function blockedIPv4(ip: string): boolean {
  const bytes = parseIPv4(ip);
  if (!bytes) return true;
  const [a = 0, b = 0, c = 0] = bytes;
  return (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // 10.0.0.0/8 private
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0 && c === 0) || // protocol assignments
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast and reserved
  );
}

function parseIPv6(ip: string): number[] | undefined {
  let input = ip.toLowerCase();
  const zone = input.indexOf('%');
  if (zone >= 0) input = input.slice(0, zone);
  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    const v4 = parseIPv4(input.slice(lastColon + 1));
    if (!v4) return undefined;
    const high = ((v4[0] ?? 0) << 8) | (v4[1] ?? 0);
    const low = ((v4[2] ?? 0) << 8) | (v4[3] ?? 0);
    input = `${input.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = input.split('::');
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return undefined;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return undefined;
  const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (groups.length !== 8) return undefined;
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return undefined;
    const value = Number.parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes;
}

function blockedIPv6(ip: string): boolean {
  const bytes = parseIPv6(ip);
  if (!bytes) return true;
  const zeroPrefix = bytes.slice(0, 12).every((value) => value === 0);
  if (zeroPrefix && bytes.slice(12).every((value) => value === 0)) return true; // ::
  if (zeroPrefix && bytes[12] === 0 && bytes[13] === 0 && bytes[14] === 0 && bytes[15] === 1) {
    return true; // ::1
  }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d.
  const mapped = bytes.slice(0, 10).every((value) => value === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped || zeroPrefix) {
    return blockedIPv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  if ((first & 0xfe) === 0xfc) return true; // fc00::/7 unique-local
  if (first === 0xfe && (second & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (first === 0xfe && (second & 0xc0) === 0xc0) return true; // fec0::/10 site-local
  if (first === 0xff) return true; // multicast
  return false;
}

export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return blockedIPv4(address);
  if (family === 6) return blockedIPv6(address);
  return true;
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

function validateUrl(url: URL): string | undefined {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'scheme not allowed';
  if (url.username || url.password) return 'userinfo not allowed';
  if (!url.hostname) return 'missing host';
  return undefined;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

async function lookupHost(hostname: string): Promise<LookupAddress[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

/** Production transport: connect to the pinned address, stream under the byte cap. */
async function transportImage(request: ImageTransportRequest): Promise<ImageTransportResponse> {
  const { url, address, family, maxBytes, signal } = request;
  const secure = url.protocol === 'https:';
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  const options: https.RequestOptions = {
    host: address,
    family,
    port,
    path: `${url.pathname || '/'}${url.search}`,
    method: 'GET',
    headers: {
      Host: url.host,
      Accept: 'image/*',
    },
    servername: secure ? hostnameOf(url) : undefined,
    signal,
  };
  return new Promise<ImageTransportResponse>((resolve, reject) => {
    const req = (secure ? https : http).request(options, (res) => {
      const status = res.statusCode ?? 0;
      const contentLength = res.headers['content-length'];
      if (
        REDIRECT_STATUSES.has(status) === false &&
        contentLength !== undefined &&
        Number(contentLength) > maxBytes
      ) {
        res.destroy();
        req.destroy();
        reject(new ImageFetchError(url.host, 'too large'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          req.destroy();
          reject(new ImageFetchError(url.host, 'too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on('error', (error) => reject(error));
    });
    req.on('error', (error) => reject(error));
    req.end();
  });
}

/**
 * Resolve and fetch one image URL. Every failure throws `ImageFetchError` with the
 * host and a fixed reason (never the query string); the caller skips that image.
 */
export async function fetchGuardedImage(
  rawUrl: string,
  maxBytes: number,
  options: GuardedFetchOptions = {},
): Promise<GuardedImage> {
  const transport = options.transport ?? transportImage;
  const lookup = options.lookup ?? lookupHost;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    clearTimeout(timer);
    throw new ImageFetchError('invalid URL', 'invalid URL');
  }

  try {
    for (let redirects = 0; ; redirects += 1) {
      const host = hostnameOf(current);
      const invalid = validateUrl(current);
      if (invalid) throw new ImageFetchError(host || 'invalid URL', invalid);
      const addressFamily = net.isIP(host);
      let addresses: LookupAddress[];
      if (addressFamily === 4 || addressFamily === 6) {
        addresses = [{ address: host, family: addressFamily }];
      } else {
        try {
          addresses = await lookup(host);
        } catch {
          throw new ImageFetchError(host, 'DNS lookup failed');
        }
      }
      if (addresses.length === 0) throw new ImageFetchError(host, 'no address');
      if (addresses.some((entry) => isBlockedAddress(entry.address))) {
        throw new ImageFetchError(host, 'blocked address');
      }
      const chosen = addresses[0];
      if (!chosen) throw new ImageFetchError(host, 'no address');
      let response: ImageTransportResponse;
      try {
        response = await new Promise<ImageTransportResponse>((resolve, reject) => {
          const onAbort = (): void => reject(new ImageFetchError(host, 'timeout'));
          if (controller.signal.aborted) {
            onAbort();
            return;
          }
          controller.signal.addEventListener('abort', onAbort, { once: true });
          transport({
            url: current,
            address: chosen.address,
            family: chosen.family === 6 ? 6 : 4,
            maxBytes,
            signal: controller.signal,
          }).then(
            (value) => {
              controller.signal.removeEventListener('abort', onAbort);
              resolve(value);
            },
            (error: unknown) => {
              controller.signal.removeEventListener('abort', onAbort);
              reject(error);
            },
          );
        });
      } catch (error) {
        if (controller.signal.aborted) throw new ImageFetchError(host, 'timeout');
        if (error instanceof ImageFetchError) throw error;
        throw new ImageFetchError(host, 'fetch failed');
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        if (redirects >= MAX_REDIRECTS) throw new ImageFetchError(host, 'too many redirects');
        const location = headerValue(response.headers, 'location');
        if (!location) throw new ImageFetchError(host, 'redirect without location');
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new ImageFetchError(host, 'invalid redirect');
        }
        if (current.protocol === 'https:' && next.protocol !== 'https:') {
          throw new ImageFetchError(host, 'scheme downgrade');
        }
        current = next;
        continue;
      }
      if (response.status !== 200) throw new ImageFetchError(host, `http ${response.status}`);
      if (response.body.length > maxBytes) throw new ImageFetchError(host, 'too large');
      const sniffed = sniffImage(response.body);
      if (!sniffed) throw new ImageFetchError(host, 'not a raster image');
      return { bytes: response.body, mime: sniffed.mime };
    }
  } catch (error) {
    if (error instanceof ImageFetchError) throw error;
    if (controller.signal.aborted) {
      throw new ImageFetchError(hostnameOf(current), 'timeout');
    }
    throw new ImageFetchError(hostnameOf(current), 'fetch failed');
  } finally {
    clearTimeout(timer);
  }
}
