import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { InstalledRelease, UpdateMigrationCommands } from './transaction.js';

export interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type ProcessRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<ProcessResult>;

export interface MigrationAdapterOptions {
  /** Application account used for every migration process. Never root in production. */
  serviceUid?: number;
  serviceGid?: number;
  setprivPath?: string;
  timeoutMs?: number;
  runProcess?: ProcessRunner;
}

const MAX_OUTPUT = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let output = 0;
    let done = false;
    const finish = (result: ProcessResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fail = (error: Error): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error('the migration runner exceeded its time limit'));
    }, timeoutMs);
    const collect = (chunk: Buffer, target: 'stdout' | 'stderr'): void => {
      output += chunk.length;
      if (output > MAX_OUTPUT) {
        child.kill('SIGKILL');
        fail(new Error('the migration runner produced too much output'));
        return;
      }
      if (target === 'stdout') stdout += chunk.toString();
      else stderr += chunk.toString();
    };
    child.stdout?.on('data', (chunk: Buffer) => collect(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer) => collect(chunk, 'stderr'));
    child.on('error', (error) => fail(error));
    child.on('close', (status) => finish({ status, stdout, stderr }));
  });
}

/**
 * Executes the installed release's own `dist/updater/runner.js` as the application
 * account. The controller is root; the runner is never root. `setpriv` clears
 * supplementary groups instead of merely changing uid/gid, and the environment is
 * rebuilt so controller secrets and loader options cannot leak into the runner.
 */
export class SpawnMigrationCommands implements UpdateMigrationCommands {
  private readonly serviceUid: number | undefined;
  private readonly serviceGid: number | undefined;
  private readonly setprivPath: string;
  private readonly timeoutMs: number;
  private readonly runner: ProcessRunner;

  constructor(options: MigrationAdapterOptions = {}) {
    this.serviceUid = options.serviceUid;
    this.serviceGid = options.serviceGid;
    this.setprivPath = options.setprivPath ?? 'setpriv';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.runner = options.runProcess ?? ((command, args, opts) => runProcess(command, args, opts, this.timeoutMs));
    if ((this.serviceUid === undefined) !== (this.serviceGid === undefined)) {
      throw new Error('both the service uid and service gid are required to drop privileges');
    }
    if (this.serviceUid === 0) throw new Error('the migration runner must not run as root');
  }

  private async execute(
    command: 'preflight' | 'migrate' | 'verify',
    dbPath: string,
    target: InstalledRelease,
  ): Promise<Record<string, unknown>> {
    const node = path.join(target.appDir, 'runtime', 'node');
    const runner = path.join(target.appDir, 'dist', 'updater', 'runner.js');
    const migrations = path.join(target.appDir, 'migrations');
    for (const [label, file] of [['runtime', node], ['runner', runner], ['migrations', migrations]] as const) {
      if (!fs.existsSync(file)) throw new Error(`the release has no ${label} for migration execution`);
    }
    const euid = typeof process.geteuid === 'function' ? process.geteuid() : undefined;
    let executable = node;
    const executableArgs: string[] = [
      '--disable-warning=ExperimentalWarning',
      runner,
      command,
      '--db',
      path.resolve(dbPath),
      '--migrations',
      migrations,
    ];
    let finalArgs = executableArgs;
    if (this.serviceUid !== undefined && this.serviceGid !== undefined) {
      if (euid !== 0) {
        const uid = process.getuid?.();
        const gid = process.getgid?.();
        if (uid !== this.serviceUid || gid !== this.serviceGid) {
          throw new Error('the controller must run as root to drop migration privileges');
        }
      } else {
        executable = this.setprivPath;
        finalArgs = [
          '--reuid',
          String(this.serviceUid),
          '--regid',
          String(this.serviceGid),
          '--clear-groups',
          '--',
          node,
          ...executableArgs,
        ];
      }
    }
    const result = await this.runner(executable, finalArgs, {
      cwd: target.appDir,
      env: {
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        LANG: 'C.UTF-8',
        NODE_ENV: 'production',
      },
    });
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(result.stdout.trim());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error(`the migration runner returned unreadable output${result.stderr ? `: ${result.stderr.trim().slice(-400)}` : ''}`);
    }
    if (result.status !== 0 || payload.ok !== true) {
      throw new Error(
        typeof payload.error === 'string' && payload.error
          ? payload.error
          : 'the migration runner failed',
      );
    }
    return payload;
  }

  async preflight(dbPath: string, target: InstalledRelease): Promise<{ pending: number[] }> {
    const result = await this.execute('preflight', dbPath, target);
    if (!Array.isArray(result.pending) || result.pending.some((value) => typeof value !== 'number')) {
      throw new Error('the migration preflight returned an invalid result');
    }
    return { pending: result.pending as number[] };
  }

  async migrate(dbPath: string, target: InstalledRelease): Promise<{ applied: number[] }> {
    const result = await this.execute('migrate', dbPath, target);
    if (!Array.isArray(result.applied) || result.applied.some((value) => typeof value !== 'number')) {
      throw new Error('the migration runner returned an invalid applied list');
    }
    return { applied: result.applied as number[] };
  }

  async verify(dbPath: string, target: InstalledRelease): Promise<void> {
    await this.execute('verify', dbPath, target);
  }
}
