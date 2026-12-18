import os from 'node:os';

export interface SetupOrigin {
  label: 'This host' | 'LAN' | 'Public';
  url: string;
}

export interface SetupOriginInput {
  publicUrl: string;
  host: string;
  port: number;
  cookieSecure: boolean;
  lanAddresses: string[];
}

const VIRTUAL_INTERFACE = /^(?:lo|docker\d*|br-[0-9a-f]+|veth|virbr\d*|vmnet\d*|cni\d*|flannel|kube)/i;

function interfaceScore(name: string): number {
  if (/^(?:en|eth)/i.test(name)) return 0;
  if (/^wl/i.test(name)) return 1;
  if (/^(?:bond|br)/i.test(name)) return 2;
  if (/^tailscale/i.test(name)) return 3;
  return 5;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * IPv4 addresses that are useful for telling an operator how to reach this host.
 * Loopback, link-local and common container/bridge interfaces are not "the LAN IP".
 */
export function lanIPv4Addresses(
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string[] {
  const physical: Array<{ address: string; score: number }> = [];
  const fallback: Array<{ address: string; score: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || entry.address.startsWith('169.254.')) continue;
      const candidate = { address: entry.address, score: interfaceScore(name) };
      if (VIRTUAL_INTERFACE.test(name)) fallback.push(candidate);
      else physical.push(candidate);
    }
  }
  const selected = physical.length > 0 ? physical : fallback;
  return unique(
    selected
      .sort((left, right) => left.score - right.score || left.address.localeCompare(right.address))
      .map((entry) => entry.address),
  );
}

function loopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

function privateHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')) return true;
  const match = /^172\.(\d+)\./.exec(host);
  if (match?.[1]) {
    const second = Number(match[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  return host.endsWith('.local') || host.endsWith('.lan');
}

function labelFor(url: string): SetupOrigin['label'] {
  const hostname = new URL(url).hostname;
  if (loopbackHostname(hostname)) return 'This host';
  if (privateHostname(hostname)) return 'LAN';
  return 'Public';
}

function urlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function directOrigin(host: string, port: number): string {
  return `http://${urlHost(host)}:${port}`;
}

/**
 * Origins that reach the same server with the same setup token. A direct HTTP link is
 * only useful when secure cookies are off: a Secure setup cookie cannot follow a LAN
 * HTTP page even though the token link itself loads.
 */
export function setupOrigins(input: SetupOriginInput): SetupOrigin[] {
  const urls: string[] = [input.publicUrl];
  if (!input.cookieSecure) {
    if (input.host === '0.0.0.0') {
      urls.push(directOrigin('127.0.0.1', input.port));
      for (const address of input.lanAddresses) urls.push(directOrigin(address, input.port));
    } else if (input.host === '::') {
      urls.push(directOrigin('::1', input.port));
    } else {
      urls.push(directOrigin(input.host, input.port));
    }
  }
  return unique(urls).map((url) => ({ label: labelFor(url), url }));
}
