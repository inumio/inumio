import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '../server/config.js';
import { prepareSetupDatabase } from './database.js';
import { lanIPv4Addresses, setupOrigins } from './network.js';
import {
  INSTALLER_USAGE,
  InstallerError,
  isManagedContent,
  manifestFor,
  manifestFileFor,
  manifestsAgree,
  parseInstallerArgs,
  resolveInstallPlan,
  setupLinkFor,
  managedMarker,
  type InstallPlan,
  type InstallerContext,
  type InstallerManifest,
  type InstallerMode,
  type ParsedInstallerArgs,
} from './plan.js';

interface Identities {
  uid: number;
  gid: number;
}

interface PreparedLink {
  action: 'armed' | 'rotated';
  token: string;
  expiresAt: string;
}

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface UserProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

const NO_LOGIN_SHELLS = ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false', '/usr/bin/false'];

function currentUid(): number {
  return typeof process.getuid === 'function' ? process.getuid() : -1;
}

function currentGid(): number {
  return typeof process.getgid === 'function' ? process.getgid() : -1;
}

function currentNodeUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? process.env.LOGNAME ?? String(currentUid());
  }
}

function installerContext(): InstallerContext {
  return {
    uid: currentUid(),
    home: os.homedir(),
    xdgConfigHome: process.env.XDG_CONFIG_HOME,
    xdgDataHome: process.env.XDG_DATA_HOME,
    currentUser: currentNodeUser(),
    appDir: repoRoot,
    nodePath: process.execPath,
    nodeVersion: process.versions.node,
    lanAddresses: lanIPv4Addresses(),
  };
}

function resolveExecutable(name: string): string | undefined {
  if (name.includes(path.sep)) {
    try {
      fs.accessSync(name, fs.constants.X_OK);
      return name;
    } catch {
      return undefined;
    }
  }
  const directories = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
  ];
  for (const directory of directories) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try the next directory.
    }
  }
  return undefined;
}

function runCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): CommandResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: options.env ?? process.env,
    cwd: options.cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new InstallerError(`${command} could not run: ${result.error.message}`);
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function runChecked(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): string {
  const result = runCommand(command, args, options);
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit status ${result.status}`;
    throw new InstallerError(`${path.basename(command)} failed: ${detail.slice(-1600)}`);
  }
  return result.stdout;
}

function lstatIfPresent(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function requireNotSymlink(file: string, label: string): void {
  const stats = lstatIfPresent(file);
  if (stats?.isSymbolicLink()) throw new InstallerError(`${label} must not be a symbolic link`);
}

function systemctl(plan: InstallPlan, args: string[], check = true): string {
  const systemctlPath = resolveExecutable('systemctl');
  if (!systemctlPath) throw new InstallerError('systemctl is required on this host');
  const commandArgs = [...(plan.mode === 'user' ? ['--user'] : []), ...args];
  if (check) return runChecked(systemctlPath, commandArgs);
  return runCommand(systemctlPath, commandArgs).stdout;
}

function validateNode(version: string): void {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number(part));
  if (!Number.isFinite(major) || !Number.isFinite(minor) || major < 22 || (major === 22 && minor < 5)) {
    throw new InstallerError('Inumio requires Node 22.5 or newer');
  }
}

function validateBuild(plan: InstallPlan, forLink = false): void {
  const required = forLink
    ? [path.join(plan.appDir, 'migrations')]
    : [
        path.join(plan.appDir, 'dist', 'server', 'index.js'),
        path.join(plan.appDir, 'dist', 'client', 'setup.js'),
        path.join(plan.appDir, 'public', 'setup.html'),
        path.join(plan.appDir, 'migrations'),
      ];
  for (const file of required) {
    if (!fs.existsSync(file)) {
      throw new InstallerError(
        `${path.relative(plan.appDir, file) || file} is missing; run "npm ci && npm run build" from the checkout first`,
      );
    }
  }
}

function dataDirectoryMustBeEmpty(plan: InstallPlan): void {
  const stats = lstatIfPresent(plan.dataDir);
  if (!stats) return;
  if (stats.isSymbolicLink()) throw new InstallerError('the data directory must not be a symbolic link');
  if (!stats.isDirectory()) throw new InstallerError('the data directory exists but is not a directory');
  if (fs.readdirSync(plan.dataDir).length > 0) {
    throw new InstallerError(
      'the data directory is not empty and has no installer manifest; refusing to take it over',
    );
  }
}

function assertFileManagedOrAbsent(plan: InstallPlan, file: string, label: string): void {
  const stats = lstatIfPresent(file);
  if (!stats) return;
  if (!stats.isFile()) throw new InstallerError(`${label} must be a regular file`);
  const content = fs.readFileSync(file, 'utf8');
  if (!isManagedContent(plan.instance, content)) {
    throw new InstallerError(`${label} exists and was not written by the Inumio installer`);
  }
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function parseManifestText(text: string, file: string): InstallerManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new InstallerError(`the manifest at ${file} is not valid JSON`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InstallerError(`the manifest at ${file} is not an installer manifest`);
  }
  const candidate = raw as Record<string, unknown>;
  const required = [
    'managedBy',
    'instance',
    'mode',
    'serviceName',
    'serviceUser',
    'installUser',
    'host',
    'port',
    'publicUrl',
    'appDir',
    'nodePath',
    'dataDir',
    'dbPath',
    'uploadsDir',
    'aiEnvFile',
    'envFile',
    'unitFile',
    'manifestFile',
    'createdAt',
    'updatedAt',
  ];
  for (const key of required) {
    if (!(key in candidate) || candidate[key] === undefined) {
      throw new InstallerError(`the manifest at ${file} is missing ${key}`);
    }
  }
  if (candidate.managedBy !== 'inumio-installer' || candidate.manifestVersion !== 1) {
    throw new InstallerError(`the manifest at ${file} was not written by this installer version`);
  }
  if (candidate.mode !== 'user' && candidate.mode !== 'system') {
    throw new InstallerError(`the manifest at ${file} has an invalid mode`);
  }
  for (const key of [
    'instance',
    'serviceName',
    'serviceUser',
    'installUser',
    'host',
    'publicUrl',
    'appDir',
    'nodePath',
    'dataDir',
    'dbPath',
    'uploadsDir',
    'aiEnvFile',
    'envFile',
    'unitFile',
    'manifestFile',
    'createdAt',
    'updatedAt',
  ]) {
    if (!isString(candidate[key])) {
      throw new InstallerError(`the manifest at ${file} has an invalid ${key}`);
    }
  }
  if (!Number.isInteger(candidate.port) || Number(candidate.port) < 1) {
    throw new InstallerError(`the manifest at ${file} has an invalid port`);
  }
  for (const key of ['appDir', 'nodePath', 'dataDir', 'dbPath', 'uploadsDir', 'aiEnvFile', 'envFile', 'unitFile', 'manifestFile']) {
    if (!path.isAbsolute(candidate[key] as string)) {
      throw new InstallerError(`the manifest at ${file} has a non-absolute ${key}`);
    }
  }
  return candidate as unknown as InstallerManifest;
}

function readManifest(file: string): InstallerManifest {
  if (!fs.existsSync(file)) {
    throw new InstallerError(`no managed installation was found at ${file}`);
  }
  const stats = lstatIfPresent(file);
  if (!stats?.isFile()) throw new InstallerError('the installation manifest is not a regular file');
  return parseManifestText(fs.readFileSync(file, 'utf8'), file);
}

function ensureDirectory(
  directory: string,
  mode: number,
  owner?: Identities,
  options: { chmodTarget: boolean } = { chmodTarget: true },
): void {
  const existing = lstatIfPresent(directory);
  if (existing) {
    if (existing.isSymbolicLink()) {
      throw new InstallerError(`${directory} must not be a symbolic link`);
    }
    if (!existing.isDirectory()) throw new InstallerError(`${directory} is not a directory`);
  } else {
    fs.mkdirSync(directory, { recursive: true, mode });
  }
  if (options.chmodTarget) fs.chmodSync(directory, mode);
  if (owner && currentUid() === 0) fs.chownSync(directory, owner.uid, owner.gid);
}

function atomicWrite(
  file: string,
  content: string,
  mode: number,
  owner?: Identities,
): void {
  const directory = path.dirname(file);
  ensureDirectory(directory, mode === 0o644 ? 0o755 : 0o700, owner, {
    chmodTarget: false,
  });
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
    if (owner && currentUid() === 0) fs.fchownSync(descriptor, owner.uid, owner.gid);
    fs.fchmodSync(descriptor, mode);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Ignore the close failure; the write failure is the useful one.
      }
    }
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The temp file may not exist.
    }
    throw error;
  }
}

function accountIds(user: string): Identities | undefined {
  const idPath = resolveExecutable('id');
  if (!idPath) throw new InstallerError('the id command is required');
  const uidResult = runCommand(idPath, ['-u', user]);
  if (uidResult.status !== 0) return undefined;
  const gidResult = runCommand(idPath, ['-g', user]);
  if (gidResult.status !== 0) {
    throw new InstallerError(`could not read the primary group for ${user}`);
  }
  const uid = Number(uidResult.stdout.trim());
  const gid = Number(gidResult.stdout.trim());
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) {
    throw new InstallerError(`could not parse the account ids for ${user}`);
  }
  return { uid, gid };
}

function ensureServiceAccount(plan: InstallPlan): Identities {
  if (plan.mode === 'user') {
    return { uid: plan.installUid, gid: currentGid() };
  }
  const existing = accountIds(plan.serviceUser);
  if (existing) {
    if (existing.uid === 0 || existing.gid === 0) {
      throw new InstallerError('the system service account must not be uid 0 or gid 0');
    }
    return existing;
  }
  const useradd = resolveExecutable('useradd');
  if (!useradd) {
    throw new InstallerError(
      `the service account ${plan.serviceUser} does not exist and useradd is unavailable; create the account first`,
    );
  }
  const shell = NO_LOGIN_SHELLS.find((candidate) => fs.existsSync(candidate));
  if (!shell) throw new InstallerError('no non-login shell was found for the service account');
  runChecked(useradd, [
    '--system',
    '--no-create-home',
    '--home-dir',
    path.join('/var/lib', plan.serviceUser),
    '--shell',
    shell,
    plan.serviceUser,
  ]);
  const created = accountIds(plan.serviceUser);
  if (!created) throw new InstallerError(`the service account ${plan.serviceUser} could not be read back`);
  if (created.uid === 0 || created.gid === 0) {
    throw new InstallerError('the system service account must not be uid 0 or gid 0');
  }
  return created;
}

function minimalEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: process.env.HOME ?? '/',
    NODE_ENV: 'production',
  };
  for (const key of ['LD_LIBRARY_PATH', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function checkServiceAccess(plan: InstallPlan, identities: Identities): void {
  const entry = path.join(plan.appDir, 'dist', 'server', 'index.js');
  const result = spawnSync(
    plan.nodePath,
    [
      '--disable-warning=ExperimentalWarning',
      '-e',
      "const fs = require('node:fs'); fs.accessSync(process.argv[1], fs.constants.R_OK);",
      entry,
    ],
    {
      cwd: plan.appDir,
      env: minimalEnvironment(),
      uid: plan.mode === 'system' ? identities.uid : undefined,
      gid: plan.mode === 'system' ? identities.gid : undefined,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error) {
    throw new InstallerError(`the service account cannot execute Node: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new InstallerError(
      'the service account cannot read the application directory or its Node executable. Put the checkout somewhere the account can read, or install as the checkout owner',
    );
  }
}

async function checkPortAvailable(host: string, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(new InstallerError(`port ${port} is already in use`));
      } else if (error.code === 'EACCES') {
        reject(new InstallerError(`this account cannot bind ${host}:${port}`));
      } else {
        reject(new InstallerError(`cannot bind ${host}:${port}: ${error.message}`));
      }
    });
    server.listen(port, host, () => {
      server.close(() => resolve());
    });
  });
}

function systemdAvailable(plan: InstallPlan): void {
  const systemctl = resolveExecutable('systemctl');
  if (!systemctl) throw new InstallerError('systemd is required; systemctl was not found');
  if (plan.mode === 'user') {
    const check = runCommand(systemctl, ['--user', 'show-environment']);
    if (check.status !== 0) {
      throw new InstallerError(
        'the per-user systemd manager is not reachable. Run the installer from a login session (or use --mode system as root)',
      );
    }
  }
}

function localHealthOrigin(plan: InstallPlan): string {
  let host = plan.host;
  if (host === '0.0.0.0') host = '127.0.0.1';
  if (host === '::') host = '::1';
  return `http://${host.includes(':') ? `[${host}]` : host}:${plan.port}`;
}

async function waitForReady(plan: InstallPlan): Promise<void> {
  const deadline = Date.now() + 30_000;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const health = await fetch(`${localHealthOrigin(plan)}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (health.ok) {
        const status = await fetch(`${localHealthOrigin(plan)}/api/setup/status`, {
          signal: AbortSignal.timeout(2000),
        });
        if (status.ok) {
          const body = (await status.json()) as { required?: unknown };
          if (body.required === true) return;
          last = 'the service answered but is not waiting for setup';
        } else {
          last = `setup status returned ${status.status}`;
        }
      } else {
        last = `health returned ${health.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new InstallerError(
    `Inumio did not become healthy within 30 seconds (${last}). Inspect ${plan.mode === 'user' ? `journalctl --user-unit=${plan.instance}` : `journalctl -u ${plan.instance}`} and fix the service; then issue a link with --new-setup-link. No setup link was printed.`,
  );
}

function interactiveLink(url: string): string {
  if (!process.stdout.isTTY || process.env.TERM === 'dumb') return url;
  return `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\`;
}

function printSetupLinks(plan: InstallPlan, token: string, indent = ''): void {
  const origins = setupOrigins({
    publicUrl: plan.publicUrl,
    host: plan.host,
    port: plan.port,
    cookieSecure: plan.publicUrl.startsWith('https://'),
    lanAddresses: lanIPv4Addresses(),
  });
  const links = origins.map((origin) => ({
    label: origin.label,
    url: setupLinkFor(origin.url, token),
  }));
  const first = links[0];
  if (!first) return;
  if (links.length === 1) {
    console.log(`${indent}Setup link:   ${interactiveLink(first.url)}`);
    return;
  }
  console.log(`${indent}Setup links (same one-time token; open an address that reaches this host):`);
  const width = Math.max(...links.map((link) => link.label.length));
  for (const link of links) {
    console.log(`${indent}  ${link.label.padEnd(width)}  ${interactiveLink(link.url)}`);
  }
}

function setupLinkCommand(plan: InstallPlan): string {
  if (plan.mode === 'system' && path.resolve(plan.appDir).startsWith('/opt/inumio/')) {
    return `inumio --new-setup-link --instance ${plan.instance}`;
  }
  return `bash ${path.join(plan.appDir, 'deploy', 'install.sh')} --new-setup-link --mode ${plan.mode} --instance ${plan.instance}`;
}

function userLingerWarning(plan: InstallPlan): string | undefined {
  if (plan.mode !== 'user') return undefined;
  const loginctl = resolveExecutable('loginctl');
  if (!loginctl) return undefined;
  const result = runCommand(loginctl, [
    'show-user',
    plan.serviceUser,
    '-p',
    'Linger',
    '--value',
  ]);
  if (result.status === 0 && result.stdout.trim() !== 'yes') {
    return `The user service starts at boot only while lingering is enabled for ${plan.serviceUser}. Run: sudo loginctl enable-linger ${plan.serviceUser}`;
  }
  return undefined;
}

function runAsServiceUser(
  plan: InstallPlan,
  identities: Identities,
  command: string,
  args: string[],
): UserProcessResult {
  return spawnSync(command, args, {
    cwd: plan.appDir,
    env: minimalEnvironment(),
    uid: plan.mode === 'system' ? identities.uid : undefined,
    gid: plan.mode === 'system' ? identities.gid : undefined,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
}

function prepareDatabaseForService(
  plan: InstallPlan,
  identities: Identities,
  action: 'install' | 'link',
): PreparedLink {
  const entry = fileURLToPath(import.meta.url);
  const result = runAsServiceUser(plan, identities, plan.nodePath, [
    '--disable-warning=ExperimentalWarning',
    entry,
    '__prepare-db',
    '--db',
    plan.dbPath,
    '--migrations',
    path.join(plan.appDir, 'migrations'),
    '--action',
    action,
  ]);
  if (result.error) {
    throw new InstallerError(`could not prepare the database as the service account: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new InstallerError(
      `could not prepare the database${detail ? `: ${detail.slice(-1600)}` : ''}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new InstallerError('the database preparation returned an unreadable response');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new InstallerError('the database preparation returned an incomplete response');
  }
  const response = parsed as { action?: unknown; token?: unknown; expiresAt?: unknown };
  if (
    (response.action !== 'armed' && response.action !== 'rotated') ||
    typeof response.token !== 'string' ||
    typeof response.expiresAt !== 'string'
  ) {
    throw new InstallerError('the database preparation returned an incomplete response');
  }
  return parsed as PreparedLink;
}

function createDataDirectories(plan: InstallPlan, identities: Identities): void {
  requireNotSymlink(plan.dataDir, 'the data directory');
  ensureDirectory(plan.dataDir, 0o700, identities);
  ensureDirectory(path.join(plan.dataDir, 'uploads'), 0o700, identities);
}

function writeManagedFiles(plan: InstallPlan, manifest: InstallerManifest): void {
  const rootOwner = plan.mode === 'system' ? { uid: 0, gid: 0 } : undefined;
  const configRoot = path.dirname(plan.manifestFile);
  ensureDirectory(
    configRoot,
    plan.mode === 'system' ? 0o750 : 0o700,
    rootOwner,
    { chmodTarget: true },
  );
  atomicWrite(
    plan.manifestFile,
    `${JSON.stringify(manifest, null, 2)}\n`,
    0o600,
    rootOwner,
  );
  ensureDirectory(path.dirname(plan.unitFile), 0o755, undefined, { chmodTarget: false });
  atomicWrite(plan.envFile, plan.environment, 0o600, rootOwner);
  atomicWrite(plan.unitFile, plan.unit, 0o644, rootOwner);
}

async function install(parsed: ParsedInstallerArgs): Promise<void> {
  const context = installerContext();
  const plan = resolveInstallPlan(parsed, context);
  validateNode(context.nodeVersion);
  validateBuild(plan);

  const existingManifest = lstatIfPresent(plan.manifestFile);
  let createdAt = new Date().toISOString();
  let identities: Identities;
  let manifest: InstallerManifest;

  if (existingManifest) {
    const existing = readManifest(plan.manifestFile);
    const disagreement = manifestsAgree(existing, plan);
    if (disagreement) throw new InstallerError(disagreement);
    createdAt = existing.createdAt;
    assertFileManagedOrAbsent(plan, plan.unitFile, 'the systemd unit');
    assertFileManagedOrAbsent(plan, plan.envFile, 'the environment file');
    requireNotSymlink(plan.dataDir, 'the data directory');
    if (lstatIfPresent(plan.dataDir) && !fs.statSync(plan.dataDir).isDirectory()) {
      throw new InstallerError('the data directory exists but is not a directory');
    }
  } else {
    if (fs.existsSync(plan.unitFile) || fs.existsSync(plan.envFile) || fs.existsSync(plan.manifestFile)) {
      throw new InstallerError(
        'managed or unmanaged instance files already exist without an installer manifest; refusing to take them over',
      );
    }
    dataDirectoryMustBeEmpty(plan);
    // Only a genuinely new service can have its port checked here. On a managed resume
    // the port may already belong to this very service.
    await checkPortAvailable(plan.host, plan.port);
  }

  systemdAvailable(plan);
  identities = ensureServiceAccount(plan);
  checkServiceAccess(plan, identities);
  createDataDirectories(plan, identities);

  manifest = manifestFor(plan, {
    createdAt,
    updatedAt: new Date().toISOString(),
    serviceUid: identities.uid,
    serviceGid: identities.gid,
  });
  writeManagedFiles(plan, manifest);

  const prepared = prepareDatabaseForService(plan, identities, 'install');
  try {
    systemctl(plan, ['daemon-reload']);
    systemctl(plan, ['enable', plan.serviceName]);
    systemctl(plan, ['restart', plan.serviceName]);
    await waitForReady(plan);
  } catch (error) {
    if (error instanceof InstallerError) throw error;
    throw new InstallerError(
      `the service did not start. Inspect ${plan.mode === 'user' ? `journalctl --user-unit=${plan.instance}` : `journalctl -u ${plan.instance}`}. No setup link was printed.`,
    );
  }

  console.log('');
  console.log('Inumio is installed and waiting for first-run setup.');
  console.log('');
  printSetupLinks(plan, prepared.token, '  ');
  console.log(`  Link expires: ${prepared.expiresAt}`);
  console.log(`  Instance:     ${plan.instance} (${plan.mode})`);
  console.log(`  Data:         ${plan.dataDir}`);
  console.log(`  Service:      systemctl ${plan.mode === 'user' ? '--user ' : ''}status ${plan.serviceName}`);
  console.log(`  New link:     ${setupLinkCommand(plan)}`);
  console.log('  Optional:     after setup, run AI Agent Setup from Admin -> AI.');
  console.log('  The setup links share one one-time token; they stop working once setup completes and are never written to the server logs.');
  const linger = userLingerWarning(plan);
  if (linger) console.log(`  Note:         ${linger}`);
  console.log('');
}

function runLink(parsed: ParsedInstallerArgs): void {
  if (parsed.action !== 'link') throw new InstallerError('internal action mismatch');
  const context = installerContext();
  validateNode(context.nodeVersion);
  const manifestFile = manifestFileFor(
    parsed.instance,
    parsed.mode,
    context.home,
    context.xdgConfigHome,
  );
  const manifest = readManifest(manifestFile);
  if (manifest.mode !== parsed.mode || manifest.instance !== parsed.instance) {
    throw new InstallerError('the manifest does not match the requested instance and mode');
  }
  if (
    path.resolve(manifest.appDir) !== path.resolve(repoRoot) &&
    fs.realpathSync(manifest.appDir) !== fs.realpathSync(repoRoot)
  ) {
    throw new InstallerError('run --new-setup-link from the checkout that owns this installation');
  }
  if (parsed.mode === 'system' && currentUid() !== 0) {
    throw new InstallerError('system-mode setup links must be issued as root');
  }
  if (parsed.mode === 'user' && manifest.installUid !== currentUid()) {
    throw new InstallerError('this setup link must be issued by the account that installed the service');
  }
  const identities: Identities =
    manifest.serviceUid !== undefined && manifest.serviceGid !== undefined
      ? { uid: manifest.serviceUid, gid: manifest.serviceGid }
      : parsed.mode === 'system'
        ? ensureServiceAccountForIds(manifest.serviceUser)
        : { uid: currentUid(), gid: currentGid() };
  const plan = planFromManifest(manifest);
  validateBuild(plan, true);
  const prepared = prepareDatabaseForService(plan, identities, 'link');
  printSetupLinks(plan, prepared.token);
  console.log(`Expires:    ${prepared.expiresAt}`);
  console.log('The previous setup link and any browser setup session no longer work.');
}

function ensureServiceAccountForIds(user: string): Identities {
  const ids = accountIds(user);
  if (!ids) throw new InstallerError(`the service account ${user} no longer exists`);
  if (ids.uid === 0 || ids.gid === 0) throw new InstallerError('refusing a root service account');
  return ids;
}

function planFromManifest(manifest: InstallerManifest): InstallPlan {
  return {
    managedBy: 'inumio-installer',
    manifestVersion: 1,
    instance: manifest.instance,
    mode: manifest.mode,
    serviceName: manifest.serviceName,
    serviceUser: manifest.serviceUser,
    installUser: manifest.installUser,
    installUid: manifest.installUid,
    host: manifest.host,
    port: manifest.port,
    publicUrl: manifest.publicUrl,
    appDir: manifest.appDir,
    nodePath: manifest.nodePath,
    dataDir: manifest.dataDir,
    dbPath: manifest.dbPath,
    uploadsDir: manifest.uploadsDir,
    aiEnvFile: manifest.aiEnvFile,
    envFile: manifest.envFile,
    unitFile: manifest.unitFile,
    manifestFile: manifest.manifestFile,
    environment: '',
    unit: '',
  };
}

function prepareDbCommand(argv: string[]): void {
  let dbPath: string | undefined;
  let migrationsDir: string | undefined;
  let action: 'install' | 'link' | undefined;
  let ttlMs: number | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new InstallerError('invalid internal database preparation command');
    }
    if (flag === '--db') dbPath = value;
    else if (flag === '--migrations') migrationsDir = value;
    else if (flag === '--action') action = value === 'link' ? 'link' : value === 'install' ? 'install' : undefined;
    else if (flag === '--ttl-ms') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new InstallerError('invalid setup link lifetime');
      }
      ttlMs = parsed;
    } else {
      throw new InstallerError('unknown internal database preparation option');
    }
    index += 1;
  }
  if (!dbPath || !migrationsDir || !action || !path.isAbsolute(dbPath) || !path.isAbsolute(migrationsDir)) {
    throw new InstallerError('incomplete internal database preparation command');
  }
  const prepared = prepareSetupDatabase(dbPath, migrationsDir, action, ttlMs);
  process.stdout.write(`${JSON.stringify(prepared)}\n`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === '__prepare-db') {
    prepareDbCommand(argv.slice(1));
    return;
  }
  const uid = currentUid();
  const parsed = parseInstallerArgs(argv, uid);
  if (parsed.action === 'help') {
    console.log(INSTALLER_USAGE);
    return;
  }
  if (parsed.action === 'link') {
    runLink(parsed);
    return;
  }
  await install(parsed);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
