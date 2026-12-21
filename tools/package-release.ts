import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPDATE_CHANNEL_PATTERN } from '../src/shared/updater.js';
import { readReleaseSigningKey, type ReleaseSigningKey } from './lib/release-key.js';
import { sealBuiltRelease, writePackageChecksums } from './lib/release-build.js';
import {
  PUBLIC_RELEASE_PATTERNS,
  verifyReleaseHygiene,
  type ReleaseHygienePattern,
} from './lib/release-hygiene.js';

export { verifyReleaseHygiene } from './lib/release-hygiene.js';

/**
 * Build the self-contained Linux release tree and archive.
 *
 * The build host needs Node, npm, tar, gzip, readelf and network access for the pinned
 * Node download and the production install. The target host needs none of those.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VERSION = '22.23.2';
const GLIBC_FLOOR = [2, 35] as const;
const RELEASE_DIR = path.join(root, 'release');

/** The CPU architectures this packager can build a self-contained release for. */
export type ReleaseTarget = 'linux-x64' | 'linux-arm64';

interface TargetSpec {
  nodeTarball: string;
  nodeSha256: string;
  nodeUrl: string;
  nodeRelease: string;
  /** npm --cpu value that selects this target's optional native packages. */
  npmCpu: 'x64' | 'arm64';
  /** readelf -h Machine line for this architecture. */
  machine: RegExp;
  /** the argon2 prebuilds directory kept for this target. */
  argon2Prebuild: 'linux-x64' | 'linux-arm64';
  /** @img packages that must be present for sharp on this target. */
  requiredImgPackages: string[];
}

const TARGETS: Record<ReleaseTarget, TargetSpec> = {
  'linux-x64': {
    nodeTarball: `node-v${NODE_VERSION}-linux-x64.tar.gz`,
    nodeSha256: 'b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a',
    nodeUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz`,
    nodeRelease: `node-v${NODE_VERSION}-linux-x64`,
    npmCpu: 'x64',
    machine: /Machine:\s+Advanced Micro Devices X86-64/,
    argon2Prebuild: 'linux-x64',
    requiredImgPackages: ['@img/sharp-linux-x64', '@img/sharp-libvips-linux-x64'],
  },
  'linux-arm64': {
    nodeTarball: `node-v${NODE_VERSION}-linux-arm64.tar.gz`,
    // Pinned from the official https://nodejs.org/dist/v22.23.2/SHASUMS256.txt
    nodeSha256: '013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30',
    nodeUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.gz`,
    nodeRelease: `node-v${NODE_VERSION}-linux-arm64`,
    npmCpu: 'arm64',
    machine: /Machine:\s+AArch64/,
    argon2Prebuild: 'linux-arm64',
    requiredImgPackages: ['@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64'],
  },
};

interface PackageJson {
  name?: string;
  version?: string;
  files?: string[];
  devDependencies?: Record<string, string>;
}

interface BuildInfo {
  name: string;
  development?: boolean;
  version: string;
  commit: string;
  target: string;
  nodeVersion: string;
  glibcFloor: string;
  builtAt: string;
}

function fail(message: string): never {
  throw new Error(message);
}

function readPackage(): PackageJson {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as PackageJson;
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    throw new Error(`${command} ${args.join(' ')} failed${detail ? `:\n${detail.slice(-4000)}` : ''}`);
  }
  return result.stdout ?? '';
}

function cleanWorkingTree(): void {
  const status = run('git', ['status', '--porcelain']);
  if (status.trim() !== '') {
    throw new Error('the release must be built from a clean committed tree; commit or remove these changes first');
  }
}

async function sha256(file: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function downloadNode(cacheDir: string, spec: TargetSpec): Promise<string> {
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, spec.nodeTarball);
  if (fs.existsSync(file) && (await sha256(file)) === spec.nodeSha256) return file;
  const response = await fetch(spec.nodeUrl);
  if (!response.ok) throw new Error(`could not download Node: ${response.status} ${response.statusText}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(file, bytes);
  const actual = await sha256(file);
  if (actual !== spec.nodeSha256) throw new Error(`Node download digest mismatch: ${actual}`);
  return file;
}

function copy(relative: string, destination: string): void {
  fs.cpSync(path.join(root, relative), destination, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
}

function walkFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else files.push(full);
  }
  return files;
}

function packageDirs(nodeModules: string): string[] {
  if (!fs.existsSync(nodeModules)) return [];
  const found: string[] = [];
  const add = (directory: string): void => {
    if (!fs.existsSync(path.join(directory, 'package.json'))) return;
    found.push(directory);
    found.push(...packageDirs(path.join(directory, 'node_modules')));
  };
  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const full = path.join(nodeModules, entry.name);
    if (entry.name.startsWith('@')) {
      for (const scoped of fs.readdirSync(full, { withFileTypes: true })) {
        if (scoped.isDirectory()) add(path.join(full, scoped.name));
      }
    } else {
      add(full);
    }
  }
  return found;
}

function licenseName(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const type = (value as { type?: unknown }).type;
    if (typeof type === 'string') return type;
  }
  if (Array.isArray(value)) {
    const names = value.map((item) => (typeof item === 'string' ? item : '')).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }
  return 'see package licence files';
}

function thirdPartyNotices(stage: string, nodeModules: string, target: ReleaseTarget): string {
  const packages = packageDirs(nodeModules)
    .map((directory) => {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) as {
          name?: string;
          version?: string;
          license?: unknown;
        };
        return pkg.name && pkg.version
          ? { name: pkg.name, version: pkg.version, license: licenseName(pkg.license) }
          : undefined;
      } catch {
        return undefined;
      }
    })
    .filter((value): value is { name: string; version: string; license: string } => value !== undefined)
    .filter(
      (value, index, all) => all.findIndex((other) => other.name === value.name && other.version === value.version) === index,
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  const lines = [
    '# Third-party notices',
    '',
    'Inumio includes the Node.js runtime, whose licence is at `runtime/LICENSE` and whose',
    'bundled open-source components are covered by that file.',
    '',
    'The production npm dependencies below are shipped with their own licence files under',
    '`node_modules/`. Font and emoji licence/notice files are under `public/`.',
    '',
    '| Package | Version | Licence |',
    '|---|---|---|',
    ...packages.map((pkg) => `| ${pkg.name} | ${pkg.version} | ${pkg.license} |`),
    '',
    `Generated at build time for ${target}; see BUILD-INFO.json for the source commit.`,
    '',
  ];
  fs.writeFileSync(path.join(stage, 'THIRD-PARTY-NOTICES.md'), lines.join('\n'));
  return `${packages.length} production packages listed`;
}

function verifySymlinks(stage: string): void {
  for (const entry of fs.readdirSync(stage, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(path.join(stage, entry.name));
      if (path.isAbsolute(target)) fail(`absolute symlink in release: ${entry.name}`);
    }
  }
  const nodeModules = path.join(stage, 'node_modules');
  if (!fs.existsSync(nodeModules)) return;
  for (const file of walkFiles(nodeModules)) {
    if (!fs.lstatSync(file).isSymbolicLink()) continue;
    const target = fs.readlinkSync(file);
    if (path.isAbsolute(target)) fail(`absolute symlink in release: ${path.relative(stage, file)}`);
    const resolved = path.resolve(path.dirname(file), target);
    if (!resolved.startsWith(`${nodeModules}${path.sep}`)) fail(`symlink escapes node_modules: ${path.relative(stage, file)}`);
  }
}

function checkGlibcFloor(stage: string): string {
  const candidates = [
    path.join(stage, 'runtime', 'node'),
    ...walkFiles(path.join(stage, 'node_modules')).filter(
      (file) => file.endsWith('.node') || /\.so(?:\.|$)/.test(file),
    ),
  ];
  let highest: [number, number] = [0, 0];
  for (const file of candidates) {
    const info = spawnSync('readelf', ['--version-info', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (info.error) throw new Error(`readelf is required: ${info.error.message}`);
    if (info.status !== 0) continue;
    for (const match of (info.stdout ?? '').matchAll(/GLIBC_(\d+)\.(\d+)/g)) {
      const version: [number, number] = [Number(match[1]), Number(match[2])];
      if (version[0] > highest[0] || (version[0] === highest[0] && version[1] > highest[1])) highest = version;
      if (version[0] > GLIBC_FLOOR[0] || (version[0] === GLIBC_FLOOR[0] && version[1] > GLIBC_FLOOR[1])) {
        fail(`${path.relative(stage, file)} requires GLIBC_${version[0]}.${version[1]}, above the supported ${GLIBC_FLOOR[0]}.${GLIBC_FLOOR[1]} floor`);
      }
    }
  }
  return `${highest[0]}.${highest[1]}`;
}

function normalizeNodeModuleSymlinks(nodeModules: string): void {
  for (const file of walkFiles(nodeModules)) {
    if (!fs.lstatSync(file).isSymbolicLink()) continue;
    const target = fs.readlinkSync(file);
    if (!path.isAbsolute(target)) continue;
    if (!target.startsWith(`${nodeModules}${path.sep}`)) {
      fail(`npm created a symlink outside node_modules: ${path.relative(nodeModules, file)}`);
    }
    const relative = path.relative(path.dirname(file), target);
    fs.unlinkSync(file);
    fs.symlinkSync(relative, file);
  }
}

function copyInstalledDeps(depsDir: string, stage: string, spec: TargetSpec): void {
  const nodeModules = path.join(stage, 'node_modules');
  normalizeNodeModuleSymlinks(path.join(depsDir, 'node_modules'));
  fs.cpSync(path.join(depsDir, 'node_modules'), nodeModules, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
  const argon2 = path.join(nodeModules, 'argon2', 'prebuilds');
  if (fs.existsSync(argon2)) {
    for (const platform of fs.readdirSync(argon2)) {
      if (platform !== spec.argon2Prebuild) fs.rmSync(path.join(argon2, platform), { recursive: true, force: true });
    }
    fs.rmSync(path.join(argon2, spec.argon2Prebuild, 'argon2.musl.node'), { force: true });
  }
  for (const wasm of ['sharp-wasm32']) {
    fs.rmSync(path.join(nodeModules, '@img', wasm), { recursive: true, force: true });
  }
}

function checkNativeArchitectures(stage: string, spec: TargetSpec, target: ReleaseTarget): void {
  const native = [
    path.join(stage, 'runtime', 'node'),
    ...walkFiles(path.join(stage, 'node_modules')).filter(
      (file) => file.endsWith('.node') || /\.so(?:\.|$)/.test(file),
    ),
  ];
  for (const file of native) {
    const info = spawnSync('readelf', ['-h', file], { encoding: 'utf8' });
    if (info.status !== 0) fail(`could not inspect native binary ${path.relative(stage, file)}`);
    if (!spec.machine.test(info.stdout)) {
      fail(`${path.relative(stage, file)} is not a ${target} ELF binary`);
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('could not allocate a test port'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function smokeTest(stage: string, version: string, work: string): Promise<void> {
  const port = await freePort();
  const dataDir = path.join(work, 'smoke');
  fs.mkdirSync(dataDir, { recursive: true });
  const node = path.join(stage, 'runtime', 'node');
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', path.join(stage, 'dist', 'server', 'index.js')], {
    cwd: stage,
    env: {
      PATH: '/usr/bin:/bin',
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: path.join(dataDir, 'smoke.sqlite'),
      UPLOADS_DIR: path.join(dataDir, 'uploads'),
      INUMIO_AI_ENV: path.join(dataDir, 'no-ai.env'),
      NODE_ENV: 'production',
      INUMIO_COOKIE_SECURE: '0',
      INUMIO_RESTART_MODE: 'spawn',
      INUMIO_LOG_REQUESTS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  try {
    const deadline = Date.now() + 20_000;
    let last = 'no response';
    while (Date.now() < deadline) {
      if (exited) throw new Error(`packaged server exited before health: ${output.slice(-2000)}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const body = (await response.json()) as { name?: unknown; version?: unknown };
          if (body.name !== 'inumio' || body.version !== version) {
            throw new Error(`packaged health returned ${JSON.stringify(body)}`);
          }
          return;
        }
        last = `HTTP ${response.status}`;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error(`packaged server never became healthy (${last}): ${output.slice(-2000)}`);
  } finally {
    if (!exited) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

function removeSourceMaps(directory: string): void {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) removeSourceMaps(full);
    else if (entry.isFile() && entry.name.endsWith('.map')) fs.rmSync(full, { force: true });
  }
}

function normalizeReleaseModes(directory: string): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      fs.chmodSync(full, 0o755);
      normalizeReleaseModes(full);
    } else {
      const executable = (fs.statSync(full).mode & 0o111) !== 0;
      fs.chmodSync(full, executable ? 0o755 : 0o644);
    }
  }
}

interface PublicSourceMarker {
  formatVersion: number;
  version: string;
}

/**
 * A publishable package comes only from an exported public tree, at the exact tag.
 * Development packages are marked in BUILD-INFO. This is a process boundary, not a
 * security boundary.
 */
export function verifyPublicSourceMarker(rootDirectory: string, version: string): void {
  const markerFile = path.join(rootDirectory, '.inumio-public-source.json');
  if (!fs.existsSync(markerFile)) {
    fail('a publishable release must be built from an exported public source (missing .inumio-public-source.json)');
  }
  let marker: PublicSourceMarker;
  try {
    marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as PublicSourceMarker;
  } catch {
    fail('the public-source marker is not valid JSON');
  }
  if (marker.formatVersion !== 1 || marker.version !== version) {
    fail('the public-source marker does not match this package version');
  }
}

function requirePublicSource(version: string): void {
  verifyPublicSourceMarker(root, version);
  let tag = '';
  try {
    tag = run('git', ['describe', '--tags', '--exact-match', 'HEAD']).trim();
  } catch {
    fail('the public release must be built from an exact tagged commit');
  }
  if (tag !== `v${version}`) fail(`the public release tag is ${tag || '(missing)'}, expected v${version}`);
}

function verifyNoForbiddenEntries(stage: string, packageJson: PackageJson, spec: TargetSpec): void {
  for (const forbidden of ['.git', 'state', 'uploads', 'tests', 'tools', 'src', '.npm-cache']) {
    if (fs.existsSync(path.join(stage, forbidden))) fail(`release contains forbidden path: ${forbidden}`);
  }
  for (const entry of fs.readdirSync(stage)) {
    if (/\.env(?:$|\.)/.test(entry)) fail(`release contains an environment file: ${entry}`);
  }
  for (const dev of Object.keys(packageJson.devDependencies ?? {})) {
    if (fs.existsSync(path.join(stage, 'node_modules', ...dev.split('/')))) {
      fail(`release contains dev dependency: ${dev}`);
    }
  }
  for (const required of ['sharp', 'argon2', 'ws', ...spec.requiredImgPackages]) {
    if (!fs.existsSync(path.join(stage, 'node_modules', ...required.split('/')))) {
      fail(`release is missing runtime dependency: ${required}`);
    }
  }
  if (fs.existsSync(path.join(stage, 'node_modules', 'npm'))) fail('the npm package manager must not be shipped');
}

export interface PackageArgs {
  signingKey?: string;
  releaseId?: string;
  channel: string;
  directFrom: string[];
  uploadsMayChange: boolean;
  configurationMayChange: boolean;
  notesFile?: string;
  publishedAt?: Date;
  trustOut?: string;
  target?: ReleaseTarget;
  skipSmoke: boolean;
  help: boolean;
}

export function parsePackageArgs(argv: string[]): PackageArgs {
  const args: PackageArgs = {
    channel: 'stable',
    directFrom: [],
    uploadsMayChange: false,
    configurationMayChange: false,
    skipSmoke: false,
    help: false,
  };
  let channelSpecified = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg === '--skip-smoke') {
      args.skipSmoke = true;
      continue;
    }
    if (arg === '--uploads-may-change') {
      args.uploadsMayChange = true;
      continue;
    }
    if (arg === '--configuration-may-change') {
      args.configurationMayChange = true;
      continue;
    }
    const value = argv[index + 1];
    if (!arg.startsWith('--') || value === undefined) fail(`unknown or incomplete option: ${arg}`);
    index += 1;
    if (arg === '--signing-key') args.signingKey = path.resolve(value);
    else if (arg === '--release-id') args.releaseId = value;
    else if (arg === '--channel') {
      args.channel = value;
      channelSpecified = true;
    } else if (arg === '--from') args.directFrom.push(value);
    else if (arg === '--target') {
      if (value !== 'linux-x64' && value !== 'linux-arm64') {
        fail('--target must be linux-x64 or linux-arm64');
      }
      args.target = value;
    }
    else if (arg === '--notes') args.notesFile = path.resolve(value);
    else if (arg === '--trust-out') args.trustOut = path.resolve(value);
    else if (arg === '--published-at') {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) fail('--published-at is not a timestamp');
      args.publishedAt = date;
    } else {
      fail(`unknown option: ${arg}`);
    }
  }
  if (args.help) return args;
  if (args.signingKey) {
    if (!args.releaseId) fail('--release-id is required when --signing-key is set');
    if (!UPDATE_CHANNEL_PATTERN.test(args.channel)) fail('--channel is not a valid update channel');
  } else if (
    args.releaseId !== undefined ||
    args.trustOut !== undefined ||
    args.directFrom.length > 0 ||
    args.uploadsMayChange ||
    args.configurationMayChange ||
    args.notesFile !== undefined ||
    args.publishedAt !== undefined ||
    channelSpecified
  ) {
    fail('release sealing options require --signing-key');
  }
  return args;
}

export interface PackageReleaseOptions {
  development?: boolean;
  releasePatterns?: ReleaseHygienePattern[];
}

export async function runPackageRelease(args: PackageArgs, options: PackageReleaseOptions = {}): Promise<void> {
  if (args.help) {
    console.log(`Usage: npm run package:runtime -- [sealing options]\n\n  --target <triple>         linux-x64 (default) or linux-arm64\n  --skip-smoke              allow packaging when the target runtime cannot execute here\n  --signing-key <key.json>  offline Ed25519 release key (owner-only file)\n  --release-id <id>         signed immutable release identity (required with a key)\n  --channel <name>          update channel (default stable)\n  --from <version>          direct upgrade source; repeatable\n  --uploads-may-change      declare upload data changes\n  --configuration-may-change declare configuration changes\n  --notes <file>            release notes file\n  --published-at <iso>      publication timestamp\n  --trust-out <file>        write the release public-key trust file\n\nWithout --signing-key the package is built unsigned and cannot be installed by the updater. linux-arm64 packages target Raspberry Pi OS 12/13 and Ubuntu 22.04/24.04 (glibc >= 2.35). --skip-smoke skips the runtime smoke test when cross-packaging without qemu/binfmt; verify /api/health on the target host after install. Publishable packages require an exported public source and exact version tag.`);
    return;
  }
  const packageJson = readPackage();
  if (packageJson.name !== 'inumio') fail(`package name is ${packageJson.name ?? '(missing)'}, expected inumio`);
  const version = packageJson.version;
  if (!version || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`invalid package version: ${version ?? '(missing)'}`);
  }
  const signer: ReleaseSigningKey | undefined = args.signingKey ? readReleaseSigningKey(args.signingKey) : undefined;
  if (args.signingKey && !signer) fail('could not read the release signing key');
  const notes = args.notesFile ? fs.readFileSync(args.notesFile, 'utf8') : undefined;
  cleanWorkingTree();
  if (!options.development) requirePublicSource(version);
  const target = args.target ?? 'linux-x64';
  const spec = TARGETS[target];
  const basename = `inumio-${version}-${target}`;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-release-'));
  let succeeded = false;
  try {
    const deps = path.join(work, 'deps');
    fs.mkdirSync(deps);
    for (const file of ['package.json', 'package-lock.json']) {
      fs.copyFileSync(path.join(root, file), path.join(deps, file));
    }
    const npmEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      npm_config_cache: path.join(root, '.npm-cache'),
    };
    // Pin the dependency resolution to the target platform so cross-packaging from an
    // x86_64 host still installs the arm64 sharp/argon2 prebuilds, not the host's.
    run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--os=linux', `--cpu=${spec.npmCpu}`], { cwd: deps, env: npmEnv });
    run('npm', ['run', 'build'], { env: npmEnv });
    const nodeTarball = await downloadNode(path.join(root, 'state', 'release-cache'), spec);
    const extracted = path.join(work, 'node');
    fs.mkdirSync(extracted);
    run('tar', ['-xzf', nodeTarball, '-C', extracted, `${spec.nodeRelease}/bin/node`, `${spec.nodeRelease}/LICENSE`]);

    const stage = path.join(work, basename);
    fs.mkdirSync(stage);
    for (const directory of ['dist', 'public', 'migrations']) copy(directory, path.join(stage, directory));
    // A fresh install uses the public trust file to check the official feed. The feed
    // index itself is fetched from the repository and is deliberately not frozen here.
    fs.mkdirSync(path.join(stage, 'updates'));
    fs.copyFileSync(
      path.join(root, 'updates', 'update-trust.json'),
      path.join(stage, 'updates', 'update-trust.json'),
    );
    copyInstalledDeps(deps, stage, spec);
    for (const file of ['package.json', 'package-lock.json']) {
      fs.copyFileSync(path.join(root, file), path.join(stage, file));
    }
    fs.copyFileSync(path.join(root, 'deploy', 'release', 'README.md'), path.join(stage, 'README.md'));
    fs.copyFileSync(path.join(root, 'docs', 'install.md'), path.join(stage, 'INSTALL.md'));
    for (const file of ['LICENSE', 'NOTICE']) {
      fs.copyFileSync(path.join(root, file), path.join(stage, file));
    }
    const runtimeDir = path.join(stage, 'runtime');
    fs.mkdirSync(runtimeDir);
    fs.copyFileSync(path.join(extracted, spec.nodeRelease, 'bin', 'node'), path.join(runtimeDir, 'node'));
    fs.chmodSync(path.join(runtimeDir, 'node'), 0o755);
    fs.copyFileSync(path.join(extracted, spec.nodeRelease, 'LICENSE'), path.join(runtimeDir, 'LICENSE'));
    fs.copyFileSync(path.join(root, 'deploy', 'release', 'install.sh'), path.join(stage, 'install.sh'));
    fs.chmodSync(path.join(stage, 'install.sh'), 0o755);
    fs.copyFileSync(path.join(root, 'deploy', 'network-prompt.sh'), path.join(stage, 'network-prompt.sh'));
    fs.rmSync(path.join(stage, 'dist', 'server', 'seed.js'), { force: true });
    removeSourceMaps(path.join(stage, 'dist'));
    const shippedPackagePath = path.join(stage, 'package.json');
    const shippedPackage = JSON.parse(fs.readFileSync(shippedPackagePath, 'utf8')) as Record<string, unknown>;
    shippedPackage.scripts = { start: 'node --disable-warning=ExperimentalWarning dist/server/index.js' };
    fs.writeFileSync(shippedPackagePath, `${JSON.stringify(shippedPackage, null, 2)}\n`);
    const noticeSummary = thirdPartyNotices(stage, path.join(stage, 'node_modules'), target);
    verifySymlinks(stage);
    verifyNoForbiddenEntries(stage, packageJson, spec);
    verifyReleaseHygiene(stage, options.releasePatterns ?? PUBLIC_RELEASE_PATTERNS);
    checkNativeArchitectures(stage, spec, target);
    const glibc = checkGlibcFloor(stage);

    let nodeVersion: string;
    let smokeSkipped = false;
    try {
      nodeVersion = run(path.join(stage, 'runtime', 'node'), ['--version']).trim();
    } catch {
      if (!args.skipSmoke) {
        fail(
          `the bundled ${target} runtime cannot execute on this ${process.arch} build host. ` +
            'Install qemu-user-static with binfmt support, build on matching hardware, or pass --skip-smoke ' +
            'to defer the runtime smoke test to the target host.',
        );
      }
      nodeVersion = `v${NODE_VERSION}`;
      smokeSkipped = true;
    }
    if (nodeVersion !== `v${NODE_VERSION}`) fail(`bundled Node reported ${nodeVersion}`);
    if (smokeSkipped) {
      console.log(`smoke: skipped (--skip-smoke; ${target} runtime not executable here); verify /api/health on the target host after install`);
    } else {
      await smokeTest(stage, version, work);
    }

    const buildInfo: BuildInfo = {
      name: 'inumio',
      ...(options.development ? { development: true } : {}),
      version,
      commit: run('git', ['rev-parse', 'HEAD']).trim(),
      target,
      nodeVersion: NODE_VERSION,
      glibcFloor: glibc,
      builtAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(stage, 'BUILD-INFO.json'), `${JSON.stringify(buildInfo, null, 2)}\n`);
    normalizeReleaseModes(stage);
    writePackageChecksums(stage);
    let sealed: ReturnType<typeof sealBuiltRelease> | undefined;
    if (signer) {
      if (!args.releaseId) fail('--release-id is required when --signing-key is set');
      sealed = sealBuiltRelease(stage, {
        signer,
        releaseId: args.releaseId,
        channel: args.channel,
        directFrom: args.directFrom,
        uploadsMayChange: args.uploadsMayChange,
        configurationMayChange: args.configurationMayChange,
        ...(notes === undefined ? {} : { notes }),
        ...(args.publishedAt === undefined ? {} : { publishedAt: args.publishedAt }),
        ...(args.trustOut === undefined ? {} : { trustOut: args.trustOut }),
      });
    }

    fs.mkdirSync(RELEASE_DIR, { recursive: true });
    const archive = path.join(RELEASE_DIR, `${basename}.tar.gz`);
    fs.rmSync(archive, { force: true });
    run('tar', [
      '--format=gnu',
      '--hard-dereference',
      '--sort=name',
      '--mtime=@0',
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      '-czf',
      archive,
      '-C',
      work,
      basename,
    ]);
    const digest = await sha256(archive);
    fs.writeFileSync(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`);
    console.log(`artifact: ${archive}`);
    console.log(`target:   ${target}`);
    console.log(`sha256:   ${digest}`);
    console.log(`node:     ${nodeVersion}; glibc floor: ${glibc}; notices: ${noticeSummary}`);
    if (sealed) {
      console.log(`release:  ${sealed.sealed.manifest.releaseId} (${sealed.sealed.manifest.channel})`);
      console.log(`manifest: ${sealed.sealed.manifestSha256}`);
      if (sealed.trustOut) console.log(`trust:    ${sealed.trustOut}`);
    } else {
      console.log('signed:   no (unsigned package; the updater bootstrap will refuse it)');
    }
    succeeded = true;
  } finally {
    if (succeeded) fs.rmSync(work, { recursive: true, force: true });
    else console.error(`package staging retained at ${work}`);
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  try {
    runPackageRelease(parsePackageArgs(process.argv.slice(2))).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
