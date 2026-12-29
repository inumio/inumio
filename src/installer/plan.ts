import path from 'node:path';

export type InstallerMode = 'user' | 'system';
export type InstallerAction = 'help' | 'install' | 'link';

export class InstallerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstallerError';
  }
}

export interface ParsedInstallerArgs {
  action: InstallerAction;
  instance: string;
  mode: InstallerMode;
  host: string;
  port: number;
  publicUrl: string | undefined;
  dataDir: string | undefined;
  serviceUser: string | undefined;
  allowHttp: boolean;
  lan: boolean;
  maxHeapMb: number | undefined;
  provided: string[];
}

export interface InstallerContext {
  uid: number;
  home: string;
  xdgConfigHome: string | undefined;
  xdgDataHome: string | undefined;
  currentUser: string;
  appDir: string;
  nodePath: string;
  nodeVersion: string;
  lanAddresses: string[];
}

export interface InstallPlan {
  managedBy: 'inumio-installer';
  manifestVersion: 1;
  instance: string;
  mode: InstallerMode;
  serviceName: string;
  serviceUser: string;
  installUser: string;
  installUid: number;
  host: string;
  port: number;
  publicUrl: string;
  appDir: string;
  nodePath: string;
  dataDir: string;
  dbPath: string;
  uploadsDir: string;
  aiEnvFile: string;
  envFile: string;
  unitFile: string;
  manifestFile: string;
  /** Optional V8 old-space cap in MB, written as NODE_OPTIONS to the environment file. */
  maxHeapMb: number | undefined;
  environment: string;
  unit: string;
}

export interface InstallerManifest extends Omit<InstallPlan, 'environment' | 'unit'> {
  createdAt: string;
  updatedAt: string;
  serviceUid?: number;
  serviceGid?: number;
}

export const INSTALLER_USAGE = `Inumio installer

Usage:
  bash install.sh [options]

Install options:
  --instance <name>     systemd instance name (default: inumio)
  --mode <user|system>  service mode (default: system as root, user otherwise)
  --host <address>      bind address (default: 127.0.0.1)
  --port <number>       bind port (default: 3300)
  --url <url>           public origin for an existing FQDN with a reverse proxy
  --lan                 direct unencrypted HTTP on all IPv4 interfaces with LAN links
  --data-dir <path>     private data directory (default: mode-specific)
  --user <name>         service account in system mode (default: instance)
  --allow-http          allow a non-loopback plain-HTTP public URL
  --max-heap <MB>       cap the server heap (NODE_OPTIONS); use 768 on 2 GB hosts
                        such as a Raspberry Pi 4 (default: no cap)

Without a network option, an interactive terminal asks about an FQDN, whether its
reverse proxy is on this host, and LAN access. Without a terminal, pass --url, --lan
or the appropriate --host. For a remote reverse proxy use --host 0.0.0.0 with --url.
--lan cannot be combined with --host, --url or --allow-http.

Recovery:
  --new-setup-link      issue another setup link for a pending managed instance

Other:
  --help                show this help

A non-loopback bind requires --url. HTTPS is required for a public URL unless
--allow-http is explicit. The installer never accepts a password and never
modifies the reverse proxy or TLS.`;

const FLAGS_WITH_VALUES = new Set([
  'instance',
  'mode',
  'host',
  'port',
  'url',
  'data-dir',
  'user',
  'max-heap',
]);
const BOOLEAN_FLAGS = new Set(['new-setup-link', 'allow-http', 'help', 'lan']);
const INSTALL_ONLY_FLAGS = new Set(['host', 'port', 'url', 'data-dir', 'user', 'allow-http', 'lan', 'max-heap']);
const INSTANCE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
const HOST_PATTERN = /^[A-Za-z0-9:._-]+$/;
const HOSTED_URL_PATH = new Set(['', '/']);

function valueOf(argv: string[], index: number, flag: string): { value: string; next: number } {
  const raw = argv[index] ?? '';
  if (!raw.startsWith(`--${flag}=`) && argv[index + 1] === undefined) {
    throw new InstallerError(`--${flag} needs a value`);
  }
  if (raw.startsWith(`--${flag}=`)) {
    return { value: raw.slice(flag.length + 3), next: index };
  }
  return { value: argv[index + 1] ?? '', next: index + 1 };
}

function requireText(name: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new InstallerError(`--${name} must not be empty`);
  return trimmed;
}

function parseMode(value: string): InstallerMode {
  if (value === 'user' || value === 'system') return value;
  throw new InstallerError('--mode must be "user" or "system"');
}

function parsePort(value: string): number {
  if (!/^\d+$/.test(value)) throw new InstallerError('--port must be an integer from 1 to 65535');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new InstallerError('--port must be an integer from 1 to 65535');
  }
  return port;
}

function parseMaxHeapMb(value: string): number {
  if (!/^\d+$/.test(value)) throw new InstallerError('--max-heap must be an integer from 128 to 262144 (MB)');
  const mb = Number(value);
  if (!Number.isSafeInteger(mb) || mb < 128 || mb > 262_144) {
    throw new InstallerError('--max-heap must be an integer from 128 to 262144 (MB)');
  }
  return mb;
}

/** Parse flags without touching the host. Defaults that depend on uid are resolved here. */
export function parseInstallerArgs(argv: string[], uid: number): ParsedInstallerArgs {
  const flags = new Map<string, string | boolean>();
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    if (!raw.startsWith('--')) throw new InstallerError(`unexpected argument: ${raw}`);
    const body = raw.slice(2);
    const equals = body.indexOf('=');
    const name = equals >= 0 ? body.slice(0, equals) : body;
    if (BOOLEAN_FLAGS.has(name)) {
      if (equals >= 0) throw new InstallerError(`--${name} does not take a value`);
      if (flags.has(name)) throw new InstallerError(`--${name} was given more than once`);
      flags.set(name, true);
      continue;
    }
    if (!FLAGS_WITH_VALUES.has(name)) throw new InstallerError(`unknown option: --${name}`);
    if (flags.has(name)) throw new InstallerError(`--${name} was given more than once`);
    const parsed = valueOf(argv, index, name);
    flags.set(name, requireText(name, parsed.value));
    index = parsed.next;
  }

  if (flags.has('help')) {
    return {
      action: 'help',
      instance: 'inumio',
      mode: uid === 0 ? 'system' : 'user',
      host: '127.0.0.1',
      port: 3300,
      publicUrl: undefined,
      dataDir: undefined,
      serviceUser: undefined,
      allowHttp: false,
      lan: false,
      maxHeapMb: undefined,
      provided: [...flags.keys()],
    };
  }

  const instance = typeof flags.get('instance') === 'string' ? flags.get('instance') as string : 'inumio';
  if (!INSTANCE_PATTERN.test(instance)) {
    throw new InstallerError(
      '--instance must start with a lowercase letter and contain only lowercase letters, digits and dash (max 32)',
    );
  }
  const mode =
    typeof flags.get('mode') === 'string' ? parseMode(flags.get('mode') as string) : uid === 0 ? 'system' : 'user';
  if (mode === 'system' && uid !== 0) {
    throw new InstallerError('system mode must be run as root; use --mode user for a per-user service');
  }
  if (mode === 'user' && uid === 0) {
    throw new InstallerError('user mode must not be run as root; use --mode system for a system service');
  }

  const host = typeof flags.get('host') === 'string' ? flags.get('host') as string : '127.0.0.1';
  if (!HOST_PATTERN.test(host)) {
    throw new InstallerError('--host must be an address or hostname without a scheme or path');
  }
  const port =
    typeof flags.get('port') === 'string' ? parsePort(flags.get('port') as string) : 3300;
  const publicUrl = typeof flags.get('url') === 'string' ? flags.get('url') as string : undefined;
  const dataDir = typeof flags.get('data-dir') === 'string' ? flags.get('data-dir') as string : undefined;
  const serviceUser = typeof flags.get('user') === 'string' ? flags.get('user') as string : undefined;
  if (serviceUser && !USER_PATTERN.test(serviceUser)) {
    throw new InstallerError(
      '--user must be a valid account name: lowercase letters, digits, underscore and dash',
    );
  }
  const maxHeapMb =
    typeof flags.get('max-heap') === 'string' ? parseMaxHeapMb(flags.get('max-heap') as string) : undefined;
  if (flags.has('lan') && ['host', 'url', 'allow-http'].some((name) => flags.has(name))) {
    throw new InstallerError('--lan cannot be combined with --host, --url or --allow-http');
  }
  const action: InstallerAction = flags.has('new-setup-link') ? 'link' : 'install';
  if (action === 'link') {
    for (const name of INSTALL_ONLY_FLAGS) {
      if (flags.has(name)) {
        throw new InstallerError(`--new-setup-link only accepts --instance and --mode; remove --${name}`);
      }
    }
  }
  return {
    action,
    instance,
    mode,
    host,
    port,
    publicUrl,
    dataDir,
    serviceUser,
    allowHttp: flags.has('allow-http'),
    lan: flags.has('lan'),
    maxHeapMb,
    provided: [...flags.keys()],
  };
}

function absolutePath(label: string, value: string): string {
  if (!path.isAbsolute(value)) throw new InstallerError(`${label} must be an absolute path`);
  if (/[\0\r\n]/.test(value)) throw new InstallerError(`${label} contains a control character`);
  const normalized = path.normalize(value);
  if (normalized === path.parse(normalized).root) {
    throw new InstallerError(`${label} must not be the filesystem root`);
  }
  return normalized;
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function loopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '0:0:0:0:0:0:0:1' ||
    lower.startsWith('127.')
  );
}

function hostForUrl(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

function normalizePublicUrl(
  input: string | undefined,
  host: string,
  port: number,
  allowHttp: boolean,
): string {
  let value = input;
  if (!value) {
    if (!loopbackHost(host)) {
      throw new InstallerError('a non-loopback bind requires --url');
    }
    value = `http://${hostForUrl(host)}:${port}`;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InstallerError('--url is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InstallerError('--url must use http or https');
  }
  if (url.username || url.password) {
    throw new InstallerError('--url must not contain a username or password');
  }
  if (!HOSTED_URL_PATH.has(url.pathname) || url.search || url.hash) {
    throw new InstallerError('--url must be an origin without a path, query or fragment');
  }
  if (url.protocol === 'http:' && !loopbackHost(url.hostname) && !allowHttp) {
    throw new InstallerError(
      'a non-loopback plain-HTTP public URL needs --allow-http; HTTPS is strongly recommended',
    );
  }
  return url.origin;
}

function validateFreshDatabasePath(value: string): void {
  if (/[\0\r\n]/.test(value)) throw new InstallerError('the database path contains a control character');
}

export function manifestFileFor(
  instance: string,
  mode: InstallerMode,
  home: string,
  xdgConfigHome: string | undefined,
): string {
  const configRoot =
    mode === 'system'
      ? '/etc/inumio'
      : path.join(xdgConfigHome ?? path.join(home, '.config'), 'inumio');
  return path.join(configRoot, `${instance}.json`);
}

/** Resolve all paths and validate the install-level constraints. Nothing is written here. */
export function resolveInstallPlan(
  args: ParsedInstallerArgs,
  context: InstallerContext,
): InstallPlan {
  if (args.action !== 'install') throw new InstallerError('this plan is only for a fresh install');
  const appDir = absolutePath('app directory', context.appDir);
  const nodePath = absolutePath('Node executable', context.nodePath);
  const home = absolutePath('home directory', context.home);

  const defaultDataBase = args.mode === 'system' ? '/var/lib' : path.join(context.xdgDataHome ?? path.join(home, '.local', 'share'), 'inumio');
  const dataDir = absolutePath(
    'data directory',
    args.dataDir ?? (args.instance === 'inumio' ? (args.mode === 'system' ? '/var/lib/inumio' : path.join(defaultDataBase)) : `${defaultDataBase}-${args.instance}`),
  );
  if (inside(appDir, dataDir) || inside(dataDir, appDir)) {
    throw new InstallerError('the data directory and application directory must not contain each other');
  }

  const configRoot =
    args.mode === 'system'
      ? '/etc/inumio'
      : path.join(context.xdgConfigHome ?? path.join(home, '.config'), 'inumio');
  const unitDir =
    args.mode === 'system' ? '/etc/systemd/system' : path.join(context.xdgConfigHome ?? path.join(home, '.config'), 'systemd', 'user');
  const serviceName = `${args.instance}.service`;
  const serviceUser =
    args.mode === 'system' ? args.serviceUser ?? args.instance : context.currentUser;
  if (args.mode === 'system' && serviceUser === 'root') {
    throw new InstallerError('the system service must not run as root');
  }
  if (args.mode === 'user' && args.serviceUser && args.serviceUser !== context.currentUser) {
    throw new InstallerError('--user is only meaningful in system mode');
  }
  if (args.mode === 'system' && !USER_PATTERN.test(serviceUser)) {
    throw new InstallerError('the service account name is invalid');
  }

  const host = args.lan ? '0.0.0.0' : args.host;
  let publicUrl: string;
  if (args.lan) {
    const address = context.lanAddresses[0];
    if (!address) throw new InstallerError('no LAN IPv4 address was found; use --url instead of --lan');
    publicUrl = normalizePublicUrl(`http://${address}:${args.port}`, host, args.port, true);
  } else {
    publicUrl = normalizePublicUrl(args.publicUrl, host, args.port, args.allowHttp);
  }
  const envFile = path.join(configRoot, `${args.instance}.env`);
  const unitFile = path.join(unitDir, serviceName);
  const manifestFile = manifestFileFor(args.instance, args.mode, home, context.xdgConfigHome);
  const dbPath = path.join(dataDir, 'inumio.sqlite');
  validateFreshDatabasePath(dbPath);
  const uploadsDir = path.join(dataDir, 'uploads');
  const aiEnvFile = path.join(dataDir, 'ai.env');
  const plan: InstallPlan = {
    managedBy: 'inumio-installer',
    manifestVersion: 1,
    instance: args.instance,
    mode: args.mode,
    serviceName,
    serviceUser,
    installUser: context.currentUser,
    installUid: context.uid,
    host,
    port: args.port,
    publicUrl,
    appDir,
    nodePath,
    dataDir,
    dbPath,
    uploadsDir,
    aiEnvFile,
    envFile,
    unitFile,
    manifestFile,
    maxHeapMb: args.maxHeapMb,
    environment: '',
    unit: '',
  };
  plan.environment = renderEnvironment(plan);
  plan.unit = renderUnit(plan);
  return plan;
}

function environmentValue(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new InstallerError('an environment value contains a control character');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function unitValue(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new InstallerError('a unit value contains a control character');
  return `"${value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * WorkingDirectory= and EnvironmentFile= take a single path and, unlike ExecStart=,
 * do not strip surrounding quotes (systemd would treat them as part of the path).
 * Spaces belong to the value; only specifier expansion needs escaping.
 */
function singleUnitPath(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new InstallerError('a unit path contains a control character');
  return value.replace(/%/g, '%%');
}

/** The marker makes an installer-owned file distinguishable from a hand-written one. */
export function managedMarker(instance: string): string {
  return `# Managed by the Inumio installer. Instance: ${instance}.`;
}

/** Unit and environment files are identified only by this marker, never by their name. */
export function isManagedContent(instance: string, content: string): boolean {
  return content.split(/\r?\n/).includes(managedMarker(instance));
}

export function renderEnvironment(plan: InstallPlan): string {
  const lines = [
    managedMarker(plan.instance),
    '# Loaded by systemd. Do not put an administrator password here.',
    `HOST=${environmentValue(plan.host)}`,
    `PORT=${environmentValue(String(plan.port))}`,
    `DB_PATH=${environmentValue(plan.dbPath)}`,
    `UPLOADS_DIR=${environmentValue(plan.uploadsDir)}`,
    `INUMIO_AI_ENV=${environmentValue(plan.aiEnvFile)}`,
    'NODE_ENV="production"',
    'INUMIO_RESTART_MODE="exit"',
    `INUMIO_COOKIE_SECURE=${plan.publicUrl.startsWith('https://') ? '"1"' : '"0"'}`,
    `INUMIO_PUBLIC_ORIGIN=${environmentValue(plan.publicUrl)}`,
  ];
  if (plan.maxHeapMb !== undefined) {
    lines.push(`NODE_OPTIONS=${environmentValue(`--max-old-space-size=${plan.maxHeapMb}`)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderUnit(plan: InstallPlan): string {
  const lines = [
    managedMarker(plan.instance),
    '[Unit]',
    `Description=Inumio (${plan.instance})`,
    'StartLimitIntervalSec=60',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
  ];
  if (plan.mode === 'system') {
    lines.push(`User=${plan.serviceUser}`);
  }
  lines.push(
    `WorkingDirectory=${singleUnitPath(plan.appDir)}`,
    `EnvironmentFile=${singleUnitPath(plan.envFile)}`,
    `ExecStart=${unitValue(plan.nodePath)} --disable-warning=ExperimentalWarning ${unitValue(path.join(plan.appDir, 'dist', 'server', 'index.js'))}`,
    'Restart=always',
    'RestartSec=2',
    'TimeoutStopSec=20',
    'KillSignal=SIGTERM',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'UMask=0077',
  );
  if (plan.mode === 'system') {
    lines.push(
      'ProtectSystem=strict',
      'ProtectKernelTunables=yes',
      'ProtectControlGroups=yes',
      'RestrictSUIDSGID=yes',
      `ReadWritePaths=${unitValue(plan.dataDir)}`,
    );
  } else {
    lines.push('ProtectSystem=strict', `ReadWritePaths=${unitValue(plan.dataDir)}`);
  }
  lines.push(
    '',
    '[Install]',
    `WantedBy=${plan.mode === 'system' ? 'multi-user.target' : 'default.target'}`,
    '',
  );
  return lines.join('\n');
}

export function manifestFor(
  plan: InstallPlan,
  meta: { createdAt: string; updatedAt: string; serviceUid?: number; serviceGid?: number },
): InstallerManifest {
  const { environment: _environment, unit: _unit, ...rest } = plan;
  return {
    ...rest,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(meta.serviceUid === undefined ? {} : { serviceUid: meta.serviceUid }),
    ...(meta.serviceGid === undefined ? {} : { serviceGid: meta.serviceGid }),
  };
}

/**
 * Existing managed files may only be reused for the same instance and configuration.
 * The timestamps and service numeric ids are operational facts, not configuration.
 */
export function manifestsAgree(existing: InstallerManifest, plan: InstallPlan): string | undefined {
  if (existing.managedBy !== 'inumio-installer') {
    return 'the existing manifest was not written by the Inumio installer';
  }
  if (existing.manifestVersion !== 1) {
    return 'the existing manifest uses an unsupported version';
  }
  if (existing.instance !== plan.instance) {
    return 'the existing manifest belongs to another instance';
  }
  const fields = [
    'mode',
    'serviceName',
    'serviceUser',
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
    'maxHeapMb',
  ] as const;
  const different = fields.filter(
    (field) => String(existing[field]) !== String(plan[field as keyof InstallPlan]),
  );
  if (different.length > 0) {
    return `the existing installation differs in: ${different.join(', ')}. Repeat the original options (or remove the managed installation before starting over)`;
  }
  return undefined;
}

export function setupLinkFor(publicUrl: string, token: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/setup#token=${encodeURIComponent(token)}`;
}
