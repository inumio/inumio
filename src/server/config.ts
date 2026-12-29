import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackageVersion } from './version.js';
import { readUpdateTrust } from '../updater/trust.js';
import { validateUpdateFeedUrl } from '../updater/feed.js';
import {
  UPDATE_AUTO_CHECK_INTERVAL_MS,
  UPDATE_CHANNEL_PATTERN,
  type UpdateTrustedKey,
} from '../shared/updater.js';
import type { AttemptLimit } from './rate-limit.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repository root, from either src/server (tsx) or dist/server (built). */
export const repoRoot = path.resolve(here, '../..');

export interface AiConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  searchProvider: string;
  searchKey: string;
  searchEnabled: boolean;
  mcpToken: string;
  uploadsDir?: string;
}

/** Boot defaults for the standalone image service. Admin-saved settings override them. */
export interface ImagePlaygroundConfig {
  enabled: boolean;
  comfyUrl: string;
}

/**
 * The public feed published by the official GitHub repository. A release ships its
 * matching public trust file under `updates/`; a fresh install can therefore check for
 * versions without a root bootstrap. Installing an update still requires that bootstrap.
 */
export const OFFICIAL_UPDATE_FEED_URL =
  'https://raw.githubusercontent.com/inumio/inumio/main/updates/stable.json';

/** The stable-channel feed carrying linux-arm64 packages (Raspberry Pi 4/5, arm64 hosts). */
export const OFFICIAL_UPDATE_FEED_URL_ARM64 =
  'https://raw.githubusercontent.com/inumio/inumio/main/updates/stable-linux-arm64.json';

/** The official feed matching the running CPU architecture. */
export function officialFeedUrlFor(arch: string): string {
  return arch === 'arm64' ? OFFICIAL_UPDATE_FEED_URL_ARM64 : OFFICIAL_UPDATE_FEED_URL;
}

export const OFFICIAL_UPDATE_TRUST_FILE = path.join(repoRoot, 'updates', 'update-trust.json');

export interface UpdateConfig {
  feedUrl?: string;
  channel: string;
  trustedKeys: UpdateTrustedKey[];
  source: 'configured' | 'official' | 'none';
  /** Outside the chat database, so a data restore cannot erase an update check. */
  statePath: string;
  /** Safe, user-facing explanation when checking is unavailable. */
  configError?: string;
  /** Unix socket of the root update controller. */
  controlSocket?: string;
  /** App-writable parent for verified, prepared release trees. */
  stagingDir?: string;
  /** Partial uploads; outside the chat data and snapshots. */
  uploadDir: string;
  maxPackageBytes: number;
  /** Origins a signed package download, including redirects, may use. */
  assetOrigins: string[];
  /** Delay between automatic checks after an administrator enables them. */
  autoCheckIntervalMs: number;
}

export interface WebSocketLimits {
  /** Largest accepted frame; ws closes larger frames with 1009. */
  maxFrameBytes: number;
  /** Simultaneous authenticated sockets one account may hold. */
  maxConnectionsPerUser: number;
  /** Inbound frame token-bucket refill, per second. */
  framesPerSecond: number;
  /** Inbound frame token-bucket capacity. */
  frameBurst: number;
  /** Error frames allowed per error window before responses are suppressed. */
  errorReplies: number;
  errorWindowMs: number;
}

export interface Config {
  appName: string;
  version: string;
  host: string;
  port: number;
  dbPath: string;
  migrationsDir: string;
  publicDir: string;
  clientDir: string;
  sessionCookieName: string;
  setupCookieName: string;
  sessionTtlMs: number;
  cookieSecure: boolean;
  /**
   * The public browser origin when it differs from the request's Host header, normally
   * written by the installer. Used as the fallback WebAuthn origin and for links.
   */
  publicOrigin?: string;
  /** Explicit WebAuthn relying-party id; defaults to the browser origin's hostname. */
  webAuthnRpId?: string;
  /** Explicit WebAuthn expected origin; overrides the request Origin/Public origin. */
  webAuthnOrigin?: string;
  nodeEnv: string;
  maxMessageLength: number;
  maxBodyBytes: number;
  /** Operator ceiling for workspace chat uploads; the admin may set a lower limit. */
  maxUploadBytes: number;
  maxRoomIconBytes: number;
  maxAvatarBytes: number;
  maxCustomEmojiBytes: number;
  maxCustomEmojiDimension: number;
  /** Abandoned (unattached) uploads older than this are removed. */
  pendingUploadTtlMs: number;
  /** Public-registration and human message-post abuse limits. */
  registrationRateLimit: AttemptLimit;
  messageRateLimit: AttemptLimit;
  wsLimits: WebSocketLimits;
  /** Reverse-proxy addresses/CIDRs allowed to supply X-Forwarded-For. */
  trustedProxies: string[];
  uploadsDir: string;
  /** Path to the AI secrets file, read at boot and captured with a backup. */
  aiEnvFile: string;
  /** Local Unix socket for the online backup snapshot hook; absent when disabled. */
  backupHookSocket?: string;
  /** Supplementary group allowed to read staged snapshots and connect to the hook socket. */
  backupHookGroup?: string;
  ai: AiConfig;
  image: ImagePlaygroundConfig;
  logRequests: boolean;
  /**
   * `spawn` closes the process and starts its own replacement (for a bare/detached
   * process). `exit` closes and exits non-zero so systemd/snap/PM2/Docker restarts it.
   */
  restartMode: 'spawn' | 'exit';
  /** Public-registration abuse bounds; the admin switch is still the main gate. */
  registrationMaxPending: number;
  registrationMaxPerHour: number;
  registrationMaxHashJobs: number;
  /** `verify` refuses pending or changed migrations instead of applying them at boot. */
  migrationMode: 'auto' | 'verify';
  /** Root-owned marker checked by the app to refuse traffic during an update. */
  updateGatePath?: string;
  update: UpdateConfig;
}

/** Read a canonical environment variable. */
function envValue(name: string): string | undefined {
  return process.env[name];
}

function envBool(name: string, fallback: boolean): boolean {
  const value = envValue(name);
  if (value === undefined) return fallback;
  return value === '1' || value.toLowerCase() === 'true';
}

function envRestartMode(name: string, fallback: 'spawn' | 'exit'): 'spawn' | 'exit' {
  const value = envValue(name);
  if (value === undefined) return fallback;
  if (value === 'spawn' || value === 'exit') return value;
  throw new Error(`${name} must be "spawn" or "exit", got ${JSON.stringify(value)}`);
}

function envInt(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(value)}`);
  }
  return parsed;
}

function loadEnvFile(file: string): void {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    if (!key || process.env[key] !== undefined) continue;
    let value = match[2] ?? '';
    if (value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function configuredAssetOrigins(
  raw: string | undefined,
  feedUrl: string | undefined,
  production: boolean,
): string[] {
  const values = raw === undefined ? [] : raw.split(',').map((value) => value.trim()).filter(Boolean);
  if (values.length === 0) {
    if (!feedUrl) return [];
    const feed = new URL(feedUrl);
    return [feed.origin];
  }
  const origins: string[] = [];
  for (const value of values) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error('INUMIO_UPDATE_ASSET_ORIGINS must contain http(s) origins');
    }
    const loopback =
      url.hostname === '127.0.0.1' ||
      url.hostname === '::1' ||
      url.hostname === '[::1]' ||
      url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && !production)) {
      throw new Error('INUMIO_UPDATE_ASSET_ORIGINS must use HTTPS (loopback HTTP is allowed for development)');
    }
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('INUMIO_UPDATE_ASSET_ORIGINS must contain origins, not paths, queries or credentials');
    }
    origins.push(url.origin);
  }
  return [...new Set(origins)];
}

function loadUpdateConfig(nodeEnv: string, dbPath: string): UpdateConfig {
  const production = nodeEnv === 'production';
  const feedSetting = process.env.INUMIO_UPDATE_FEED;
  const trustSetting = process.env.INUMIO_UPDATE_TRUST;
  const rawFeed = feedSetting?.trim();
  const rawTrust = trustSetting?.trim();
  const rawChannel = process.env.INUMIO_UPDATE_CHANNEL?.trim() || 'stable';
  const controlRaw = process.env.INUMIO_UPDATE_SOCKET?.trim();
  const stagingRaw = process.env.INUMIO_UPDATE_STAGING?.trim();
  const statePath = path.resolve(
    process.env.INUMIO_UPDATE_STATE ?? path.join(path.dirname(dbPath), 'updater-state.json'),
  );
  const uploadDir = path.resolve(
    process.env.INUMIO_UPDATE_UPLOADS ?? path.join(path.dirname(dbPath), 'update-uploads'),
  );
  const maxPackageBytes = envInt('INUMIO_UPDATE_PACKAGE_LIMIT', 512 * 1024 * 1024);
  const autoCheckHours = envInt(
    'INUMIO_UPDATE_AUTO_CHECK_HOURS',
    UPDATE_AUTO_CHECK_INTERVAL_MS / (60 * 60 * 1000),
  );
  const autoCheckIntervalMs = autoCheckHours * 60 * 60 * 1000;
  const base: UpdateConfig = {
    channel: 'stable',
    trustedKeys: [],
    source: 'none',
    statePath,
    uploadDir,
    maxPackageBytes,
    assetOrigins: [],
    autoCheckIntervalMs,
    ...(controlRaw ? { controlSocket: path.resolve(controlRaw) } : {}),
    ...(stagingRaw ? { stagingDir: path.resolve(stagingRaw) } : {}),
  };
  if (!UPDATE_CHANNEL_PATTERN.test(rawChannel)) {
    return { ...base, configError: 'The configured update channel is invalid.' };
  }
  // A fresh production release ships the public trust file for the official feed. Use it
  // for check-only access unless an operator supplied their own feed or trust (including
  // a root bootstrap deliberately configured without a feed).
  const bundledTrustFile =
    production &&
    feedSetting === undefined &&
    trustSetting === undefined &&
    fs.existsSync(OFFICIAL_UPDATE_TRUST_FILE)
      ? OFFICIAL_UPDATE_TRUST_FILE
      : undefined;
  const source: UpdateConfig['source'] = rawFeed
    ? 'configured'
    : bundledTrustFile
      ? 'official'
      : 'none';
  const channel = rawChannel;
  let feedUrl: string | undefined;
  let configError: string | undefined;
  if (source !== 'none') {
    feedUrl = rawFeed ?? officialFeedUrlFor(process.arch);
    try {
      validateUpdateFeedUrl(feedUrl, production);
    } catch {
      configError = 'The configured update feed address is not valid for this installation.';
      feedUrl = undefined;
    }
  }
  const assetOrigins = configuredAssetOrigins(
    process.env.INUMIO_UPDATE_ASSET_ORIGINS?.trim(),
    feedUrl,
    production,
  );
  const trustFile = rawTrust ? path.resolve(rawTrust) : bundledTrustFile;
  let trustedKeys: UpdateTrustedKey[] = [];
  if (trustFile) {
    try {
      trustedKeys = readUpdateTrust(trustFile);
      if (source !== 'none' && !trustedKeys.some((key) => key.role === 'feed')) {
        configError = 'The update trust configuration has no feed key.';
      }
    } catch (error) {
      console.warn('update trust configuration is unavailable:', error instanceof Error ? error.message : String(error));
      configError = 'The update trust configuration could not be loaded.';
    }
  } else if (source !== 'none') {
    configError = 'The update feed has no trusted signing key configured.';
  }
  return {
    ...base,
    channel,
    source,
    ...(feedUrl ? { feedUrl } : {}),
    assetOrigins,
    trustedKeys,
    ...(configError ? { configError } : {}),
  };
}

function configuredOrigin(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an http(s) origin`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must use http or https`);
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`${name} must be an origin without a path, query or fragment`);
  }
  return url.origin;
}

function configuredRpId(): string | undefined {
  const raw = process.env.INUMIO_WEBAUTHN_RP_ID?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw.length > 253 || !/^[a-z0-9.-]+$/.test(raw) || raw.startsWith('.') || raw.endsWith('.')) {
    throw new Error('INUMIO_WEBAUTHN_RP_ID must be a hostname such as chat.example.com');
  }
  return raw;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  // The AI secrets live in a gitignored, mode-600 file. Values never leave the process.
  const aiEnvFile = path.resolve(envValue('INUMIO_AI_ENV') ?? path.join(repoRoot, 'state', 'ai.env'));
  loadEnvFile(aiEnvFile);
  const packageVersion = readPackageVersion(repoRoot);
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const migrationMode = (process.env.INUMIO_MIGRATION_MODE ?? 'auto').toLowerCase();
  const updateGateRaw = process.env.INUMIO_UPDATE_GATE?.trim();
  const updateGatePath = updateGateRaw ? path.resolve(updateGateRaw) : undefined;
  if (migrationMode !== 'auto' && migrationMode !== 'verify') {
    throw new Error('INUMIO_MIGRATION_MODE must be "auto" or "verify"');
  }
  const dbPathRaw = process.env.DB_PATH ?? path.join(repoRoot, 'state', 'inumio.sqlite');
  const dbPath = path.isAbsolute(dbPathRaw) ? dbPathRaw : path.resolve(process.cwd(), dbPathRaw);
  const backupHookRaw = process.env.INUMIO_BACKUP_HOOK_SOCKET?.trim();
  const backupHookSocket = backupHookRaw === 'off' || backupHookRaw === '0'
    ? undefined
    : backupHookRaw
      ? path.resolve(backupHookRaw)
      : nodeEnv === 'production'
        ? path.join(path.dirname(dbPath), 'backup-hook.sock')
        : undefined;
  const backupHookGroupRaw = process.env.INUMIO_BACKUP_HOOK_GROUP?.trim();
  const backupHookGroup = backupHookGroupRaw ? backupHookGroupRaw : undefined;
  const publicOrigin = configuredOrigin('INUMIO_PUBLIC_ORIGIN');
  const webAuthnOrigin = configuredOrigin('INUMIO_WEBAUTHN_ORIGIN');
  const webAuthnRpId = configuredRpId();
  const config: Config = {
    appName: packageVersion.name,
    version: packageVersion.version,
    host: process.env.HOST ?? '127.0.0.1',
    port: envInt('PORT', 3300),
    dbPath,
    migrationsDir: process.env.MIGRATIONS_DIR ?? path.join(repoRoot, 'migrations'),
    publicDir: path.join(repoRoot, 'public'),
    clientDir: path.join(repoRoot, 'dist', 'client'),
    sessionCookieName: 'inumio_session',
    setupCookieName: 'inumio_setup',
    sessionTtlMs: envInt('SESSION_TTL_DAYS', 7) * 24 * 60 * 60 * 1000,
    cookieSecure: envBool('INUMIO_COOKIE_SECURE', nodeEnv === 'production'),
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(webAuthnRpId ? { webAuthnRpId } : {}),
    ...(webAuthnOrigin ? { webAuthnOrigin } : {}),
    nodeEnv,
    maxMessageLength: envInt('MAX_MESSAGE_LENGTH', 8000),
    maxBodyBytes: envInt('MAX_BODY_BYTES', 64 * 1024),
    maxUploadBytes: envInt('MAX_UPLOAD_BYTES', 100 * 1024 * 1024),
    maxRoomIconBytes: envInt('MAX_ROOM_ICON_BYTES', 2 * 1024 * 1024),
    maxAvatarBytes: envInt('MAX_AVATAR_BYTES', 2 * 1024 * 1024),
    maxCustomEmojiBytes: envInt('MAX_CUSTOM_EMOJI_BYTES', 5 * 1024 * 1024),
    maxCustomEmojiDimension: envInt('MAX_CUSTOM_EMOJI_DIMENSION', 1024),
    pendingUploadTtlMs: envInt('PENDING_UPLOAD_TTL_MS', 60 * 60 * 1000),
    registrationRateLimit: {
      limit: envInt('REGISTRATION_RATE_LIMIT', 5),
      windowMs: envInt('REGISTRATION_RATE_WINDOW_MS', 10 * 60 * 1000),
    },
    messageRateLimit: {
      limit: envInt('MESSAGE_RATE_LIMIT', 20),
      windowMs: envInt('MESSAGE_RATE_WINDOW_MS', 10 * 1000),
    },
    wsLimits: {
      maxFrameBytes: envInt('WS_MAX_FRAME_BYTES', 64 * 1024),
      maxConnectionsPerUser: envInt('WS_MAX_CONNECTIONS_PER_USER', 10),
      framesPerSecond: envInt('WS_FRAME_RATE_PER_SECOND', 5),
      frameBurst: envInt('WS_FRAME_BURST', 100),
      errorReplies: envInt('WS_ERROR_REPLIES', 5),
      errorWindowMs: envInt('WS_ERROR_WINDOW_MS', 10 * 1000),
    },
    trustedProxies: (process.env.TRUSTED_PROXIES ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
    uploadsDir: path.resolve(process.env.UPLOADS_DIR ?? path.join(repoRoot, 'uploads')),
    aiEnvFile,
    ...(backupHookSocket ? { backupHookSocket } : {}),
    ...(backupHookGroup ? { backupHookGroup } : {}),
    ai: {
      enabled: envBool('AI_ENABLED', false),
      baseUrl: process.env.AI_ENGINE_URL ?? '',
      apiKey: process.env.AI_ENGINE_KEY ?? '',
      model: process.env.AI_MODEL ?? '',
      searchProvider: process.env.AI_SEARCH_PROVIDER ?? 'tavily',
      searchKey: process.env.AI_SEARCH_KEY ?? '',
      searchEnabled: envBool('AI_SEARCH_ENABLED', false),
      mcpToken: process.env.AI_MCP_TOKEN ?? '',
      uploadsDir: path.resolve(process.env.UPLOADS_DIR ?? path.join(repoRoot, 'uploads')),
    },
    image: {
      // Names kept from the old AI image settings so existing deployments keep working.
      comfyUrl: process.env.AI_IMAGE_BASE_URL ?? '',
      enabled: envBool('AI_IMAGE_ENABLED', false),
    },
    logRequests: envBool('INUMIO_LOG_REQUESTS', false),
    restartMode: envRestartMode('INUMIO_RESTART_MODE', 'spawn'),
    registrationMaxPending: envInt('REGISTRATION_MAX_PENDING', 25),
    registrationMaxPerHour: envInt('REGISTRATION_MAX_PER_HOUR', 30),
    registrationMaxHashJobs: envInt('REGISTRATION_MAX_HASH_JOBS', 2),
    migrationMode,
    ...(updateGatePath ? { updateGatePath } : {}),
    update: loadUpdateConfig(nodeEnv, dbPath),
  };
  return { ...config, ...overrides };
}
