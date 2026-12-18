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
 * never through the public reverse proxy.
 */
export class SystemdServiceControl implements UpdateServiceControl {
  private readonly unit: string;
  private readonly maintenanceUnit: string | undefined;
  private readonly gatePath: string;
  private readonly healthBaseUrl: string;
  private readonly run: SystemctlRunner;
  private readonly fetchImpl: typeof fetch;
  private readonly gateTimeoutMs: number;
  private readonly healthTimeoutMs: number;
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
    this.run = options.runSystemctl ?? defaultSystemctl(options.systemctlPath ?? 'systemctl');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.gateTimeoutMs = options.gateTimeoutMs ?? 5_000;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 60_000;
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
        headers: { accept: 'application/json', 'cache-control': 'no-store' },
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
    await this.command(['stop', this.unit]);
    if (this.maintenanceUnit) {
      // The application has released the public port; a small unprivileged front now
      // owns that address with the maintenance page until the next start.
      await this.command(['start', this.maintenanceUnit]);
    }
  }

  async start(): Promise<void> {
    if (this.maintenanceUnit) {
      // Release the public port before the application tries to bind it.
      await this.command(['stop', this.maintenanceUnit]);
    }
    await this.command(['start', this.unit]);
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
