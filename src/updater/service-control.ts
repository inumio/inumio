import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { InstalledRelease, UpdateServiceControl } from './transaction.js';

export interface SystemctlResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type SystemctlRunner = (args: string[]) => Promise<SystemctlResult>;

export interface SystemdServiceOptions {
  unit: string;
  gatePath: string;
  /** Loopback origin of the application, for example http://127.0.0.1:3300. */
  healthBaseUrl: string;
  systemctlPath?: string;
  /** Optional unit that serves the maintenance page while the application is stopped. */
  maintenanceUnit?: string;
  runSystemctl?: SystemctlRunner;
  fetchImpl?: typeof fetch;
  gateTimeoutMs?: number;
  healthTimeoutMs?: number;
  /** How long a handoff waits for the next listener to bind the public port. */
  handoverTimeoutMs?: number;
  pollMs?: number;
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
    // Directory fsync is not available on every filesystem.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Count the TCP listeners bound to one port. The updater needs to prove the next
 * front owns the port before it releases the previous one; both bind with
 * SO_REUSEPORT, so an additional LISTEN socket means both are holding the address.
 */
function listeningSocketCount(port: number): number | undefined {
  let readable = false;
  let count = 0;
  for (const source of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try {
      text = fs.readFileSync(source, 'utf8');
      readable = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return undefined;
    }
    for (const line of text.split('\n')) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 4 || fields[3] !== '0A') continue;
      const local = fields[1];
      if (!local) continue;
      const separator = local.lastIndexOf(':');
      if (separator < 0) continue;
      if (Number.parseInt(local.slice(separator + 1), 16) === port) count += 1;
    }
  }
  return readable ? count : undefined;
}

function defaultSystemctl(systemctlPath: string): SystemctlRunner {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        systemctlPath,
        ['--no-ask-password', '--no-pager', ...args],
        { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          const status =
            error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? Number((error as unknown as { code: number }).code)
              : error
                ? 1
                : 0;
          resolve({
            status,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? error?.message ?? ''),
          });
        },
      );
    });
}

/**
 * The production service adapter. It changes no unit files: the managed unit reads the
 * stable current link. User traffic is held through the application's root-controlled
 * gate marker and the adapter proves the application acknowledged the gate before the
 * transaction may stop it. Health and the gate probe go directly to the loopback origin,
 * never through the public reverse proxy. When a maintenance front is configured, the
 * adapter lets it share the public port with the application and observes that a second
 * listener exists before releasing the first, so the stop/start handoffs do not leave
 * the address unbound.
 */
export class SystemdServiceControl implements UpdateServiceControl {
  private readonly unit: string;
  private readonly maintenanceUnit: string | undefined;
  private readonly gatePath: string;
  private readonly healthBaseUrl: string;
  private readonly port: number;
  private readonly run: SystemctlRunner;
  private readonly fetchImpl: typeof fetch;
  private readonly gateTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly handoverTimeoutMs: number;
  private readonly pollMs: number;

  constructor(options: SystemdServiceOptions) {
    if (!/^[A-Za-z0-9_.@-]+$/.test(options.unit)) throw new Error('the service unit name is invalid');
    if (options.maintenanceUnit !== undefined && !/^[A-Za-z0-9_.@-]+$/.test(options.maintenanceUnit)) {
      throw new Error('the maintenance unit name is invalid');
    }
    this.unit = options.unit;
    this.maintenanceUnit = options.maintenanceUnit;
    this.gatePath = path.resolve(options.gatePath);
    const parsed = new URL(options.healthBaseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('the local health origin must use HTTP or HTTPS');
    }
    this.healthBaseUrl = parsed.origin;
    this.port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new Error('the local health origin must include a valid port');
    }
    this.run = options.runSystemctl ?? defaultSystemctl(options.systemctlPath ?? 'systemctl');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.gateTimeoutMs = options.gateTimeoutMs ?? 5_000;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 60_000;
    this.handoverTimeoutMs = options.handoverTimeoutMs ?? 10_000;
    this.pollMs = options.pollMs ?? 100;
  }

  private async command(args: string[]): Promise<void> {
    const result = await this.run(args);
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(-600);
      throw new Error(`systemctl ${args[0] ?? ''} failed${detail ? `: ${detail}` : ''}`);
    }
  }

  private async request(route: string): Promise<Response | undefined> {
    try {
      return await this.fetchImpl(`${this.healthBaseUrl}${route}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(2_000),
        headers: {
          accept: 'application/json',
          'cache-control': 'no-store',
          connection: 'close',
        },
      });
    } catch {
      return undefined;
    }
  }

  private async healthReady(): Promise<boolean> {
    const response = await this.request('/api/health');
    if (!response || response.status !== 200) return false;
    try {
      const payload = (await response.json()) as { ok?: unknown };
      return payload.ok === true;
    } catch {
      return false;
    }
  }

  private async maintenanceServing(): Promise<boolean> {
    const response = await this.request('/api/health');
    if (!response || response.status !== 503) return false;
    try {
      return ((await response.json()) as { code?: unknown }).code === 'updating';
    } catch {
      return false;
    }
  }

  private async gateAcknowledged(): Promise<boolean> {
    const response = await this.request('/api/rooms');
    if (!response || response.status !== 503) return false;
    try {
      return ((await response.json()) as { code?: unknown }).code === 'updating';
    } catch {
      return false;
    }
  }

  private async waitUntil(
    predicate: () => Promise<boolean>,
    timeoutMs: number,
    label: string,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await predicate()) return;
      if (Date.now() >= deadline) throw new Error(label);
      await sleep(this.pollMs);
    }
  }

  private listenerCount(): number | undefined {
    return listeningSocketCount(this.port);
  }

  private async waitForMoreListeners(baseline: number): Promise<boolean> {
    const deadline = Date.now() + this.handoverTimeoutMs;
    for (;;) {
      const count = this.listenerCount();
      if (count !== undefined && count > baseline) return true;
      if (Date.now() >= deadline) return false;
      await sleep(this.pollMs);
    }
  }

  private async waitForAnyListener(label: string): Promise<void> {
    const deadline = Date.now() + this.handoverTimeoutMs;
    for (;;) {
      const count = this.listenerCount();
      if (count !== undefined && count > 0) return;
      if (Date.now() >= deadline) throw new Error(label);
      await sleep(this.pollMs);
    }
  }

  async holdTraffic(): Promise<void> {
    if (fs.existsSync(this.gatePath)) {
      throw new Error('the update gate is already present; an operator must inspect the previous update');
    }
    if (!(await this.healthReady())) {
      throw new Error('the application is not healthy enough to hold traffic');
    }
    const directory = path.dirname(this.gatePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(this.gatePath, 'wx', 0o644);
      fs.writeFileSync(descriptor, 'updating\n');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fsyncDirectory(directory);
      await this.waitUntil(
        async () => (await this.healthReady()) && (await this.gateAcknowledged()),
        this.gateTimeoutMs,
        'the application did not acknowledge the update gate in time',
      );
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
        } catch {
          // Nothing else to clean before removing our marker.
        }
      }
      if (fs.existsSync(this.gatePath)) {
        try {
          fs.rmSync(this.gatePath, { force: true });
        } catch {
          // The original failure is more useful; recovery can inspect the marker path.
        }
      }
      throw error;
    }
  }

  async releaseTraffic(): Promise<void> {
    fs.rmSync(this.gatePath, { force: true });
    fsyncDirectory(path.dirname(this.gatePath));
    await this.waitUntil(
      async () => {
        if (!(await this.healthReady())) return false;
        const response = await this.request('/api/rooms');
        if (!response) return false;
        if (response.status !== 503) return true;
        try {
          return ((await response.json()) as { code?: unknown }).code !== 'updating';
        } catch {
          return true;
        }
      },
      this.gateTimeoutMs,
      'the application did not resume traffic after the update gate was removed',
    );
  }

  async stop(): Promise<void> {
    if (!this.maintenanceUnit) {
      await this.command(['stop', this.unit]);
      return;
    }
    const maintenance = this.maintenanceUnit;
    const before = this.listenerCount();
    if (before === undefined || before === 0) {
      // The address is already free or its owner cannot be observed. There is nothing
      // to overlap with, so use the exclusive handoff.
      await this.command(['stop', this.unit]);
      await this.command(['start', maintenance]);
      if (before !== undefined) {
        await this.waitForAnyListener('the maintenance front did not take the public port');
      }
      return;
    }
    if (await this.maintenanceServing()) {
      // A previous stop already put the maintenance front on the address (rollback
      // calls stop again). Only release the application; the front stays in place.
      await this.command(['stop', this.unit]);
      await this.waitForAnyListener('the maintenance front lost the public port');
      return;
    }
    // Keep the application bound while the maintenance front joins the address through
    // SO_REUSEPORT. Only release the application once the second listener is present.
    await this.command(['start', maintenance]);
    if (await this.waitForMoreListeners(before)) {
      await this.command(['stop', this.unit]);
      await this.waitForAnyListener('the maintenance front lost the public port');
      return;
    }
    // An older application or maintenance front may not support a shared bind. Repeated
    // EADDRINUSE exits can exhaust the unit's start limit, so clear it before retrying
    // the exclusive handoff instead of leaving the update stuck.
    await this.command(['stop', maintenance]);
    await this.command(['reset-failed', maintenance]);
    await this.command(['stop', this.unit]);
    await this.command(['start', maintenance]);
    await this.waitForAnyListener('the maintenance front did not take the public port');
  }

  async start(): Promise<void> {
    if (!this.maintenanceUnit) {
      await this.command(['start', this.unit]);
      return;
    }
    const maintenance = this.maintenanceUnit;
    if (await this.healthReady()) {
      // The application is already serving. This happens when a stop failed before the
      // application was released, and during operator recovery.
      await this.command(['stop', maintenance]);
      return;
    }
    const before = this.listenerCount();
    if (before === undefined) {
      // The platform does not expose the listener state; keep the exclusive handoff.
      await this.command(['stop', maintenance]);
      await this.command(['start', this.unit]);
      return;
    }
    if (before === 0) {
      await this.command(['start', this.unit]);
      await this.waitForAnyListener('the application did not take the public port');
      return;
    }
    // Start the application next to the maintenance front and release the front only
    // after the application owns a listener of its own.
    await this.command(['start', this.unit]);
    if (await this.waitForMoreListeners(before)) {
      await this.command(['stop', maintenance]);
      await this.waitForAnyListener('the application lost the public port');
      return;
    }
    if (await this.healthReady()) {
      // Starting was a no-op because the application was already healthy; the extra
      // listener we were waiting for does not exist.
      await this.command(['stop', maintenance]);
      return;
    }
    // The application could not share the address, typically because an older
    // maintenance front still holds it exclusively. Repeated EADDRINUSE exits can
    // exhaust the unit's start limit, so clear it before the exclusive handoff.
    await this.command(['stop', this.unit]);
    await this.command(['reset-failed', this.unit]);
    await this.command(['stop', maintenance]);
    await this.command(['start', this.unit]);
    await this.waitForAnyListener('the application did not take the public port');
  }

  async validateRelease(release: InstalledRelease): Promise<void> {
    if (!this.maintenanceUnit) return;
    for (const relative of ['dist/updater/maintenance-main.js', 'public/updating.html']) {
      const file = path.join(release.appDir, relative);
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(file);
      } catch {
        throw new Error(`the release is missing the maintenance front file ${relative}`);
      }
      if (!stats.isFile() || stats.isSymbolicLink()) {
        throw new Error(`the release maintenance front file ${relative} is not a regular file`);
      }
    }
  }

  async waitForVersion(version: string): Promise<void> {
    const deadline = Date.now() + this.healthTimeoutMs;
    let last = 'no answer';
    for (;;) {
      const response = await this.request('/api/health');
      if (response && response.status === 200) {
        try {
          const payload = (await response.json()) as { version?: unknown };
          if (payload.version === version) return;
          last = `version ${String(payload.version)}`;
        } catch {
          last = 'unreadable health response';
        }
      } else if (response) {
        last = `HTTP ${response.status}`;
      }
      if (Date.now() >= deadline) {
        throw new Error(`the service did not become healthy as version ${version} (last: ${last})`);
      }
      await sleep(this.pollMs);
    }
  }
}
