import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Config } from './config.js';
import { BackupSnapshotHook } from './backup-hook.js';
import { FileMutationGate } from './file-mutation-gate.js';
import {
  UpdateCheckUnavailableError,
  UpdateService,
  updateAutoCheckDue,
} from '../updater/service.js';
import { UpdateControlClient, UpdateControlError } from '../updater/control-client.js';
import { UploadError, UpdateUploadStore } from '../updater/uploads.js';
import {
  planPreparedRelease,
  planPreparedRestoreRelease,
  prepareUploadedRelease,
  type PreparedRelease,
} from '../updater/prepare.js';
import { downloadUpdatePackage, UpdateDownloadError } from '../updater/download.js';
import type {
  UpdateControllerView,
  UpdateHistoryView,
  UpdateJobView,
  UpdatePathPreparationView,
  UpdatePreparationView,
} from '../shared/updater.js';
import type {
  AdminRoomSummary,
  ChannelFile,
  ChannelFilesSurface,
  CustomEmoji,
  DirectorySnapshot,
  DiskUsage,
  InviteContext,
  RoomInviteLink,
  RoomMember,
  RoomMembersSurface,
} from '../shared/types.js';
import { openDatabase, type Migration, type DB } from './db.js';
import {
  authenticateRequest,
  clearSessionCookie,
  hashPassword,
  hashToken,
  issueSession,
  newSessionToken,
  parseCookies,
  revokeSession,
  sessionCookie,
  verifyPassword,
  sessionTokenFromRequest,
} from './auth.js';
import {
  countCustomEmoji,
  createCustomEmoji,
  CustomEmojiConflictError,
  deleteCustomEmoji,
  getCustomEmoji,
  getCustomEmojiFile,
  isAnimatedImage,
  listCustomEmoji,
  setCustomEmojiImage,
  updateCustomEmoji,
} from './custom-emoji.js';
import { getEmojiDisplaySize, saveEmojiDisplaySize } from './emoji-display.js';
import {
  EMOJI_DISPLAY_MAX,
  EMOJI_DISPLAY_MIN,
  EMOJI_SIZE_PRESETS,
  emojiNameProblem,
  MAX_CUSTOM_EMOJI_ALIASES,
  normalizeEmojiAliases,
  normalizeEmojiName,
  parseAliasHeader,
} from '../shared/emoji.js';
import {
  addRoomMember,
  addRoomMemberIfMissing,
  accountSecurity,
  applyPasswordChange,
  clearRoomIcon,
  countAdmins,
  countRoomMembers,
  createRoom,
  createRoomInvite,
  createUser,
  deleteExpiredSessions,
  deleteRoom,
  deleteExpiredPendingUploads,
  deleteRoomUploads,
  deleteUserAccount,
  directoryHasNew,
  purgeDeletedUserHousekeeping,
  findOrCreateDm,
  findRoomByName,
  findRoomInviteByHash,
  findUnusedRecoveryCode,
  findUserById,
  findUserForLogin,
  getPublicUser,
  deleteSessionForUser,
  createUpload,
  getMessage,
  getRoomById,
  getRoomForUser,
  getRoomIcon,
  getRoomUploads,
  getUploadForUser,
  insertMessage,
  isRoomMember,
  isUploadAttached,
  listAdminUsers,
  listAllRooms,
  listAiContextMessages,
  listDirectoryForUser,
  listMessages,
  listMessageReadReceipts,
  listPruneAuthors,
  listRoomMembers,
  listRoomUploads,
  listRoomIdsForUser,
  listRoomsForUser,
  listSessionsForUser,
  listUsers,
  leaveRoom,
  markDirectorySeen,
  markRoomRead,
  mustChangePassword,
  nowIso,
  removeRoomMember,
  replaceRecoveryCodes,
  RecoveryCodeConflictError,
  previewPrune,
  pruneMessages,
  searchMessages,
  sessionUser,
  setRoomFavorite,
  setRoomIcon,
  setRoomMembers,
  toPublicUser,
  softDeleteMessage,
  detachMessageUpload,
  updateMessage,
  clearUserAvatar,
  getUserAvatar,
  setUserAvatar,
  updateRoom,
  updateUserAvatarColor,
  updateUserDisplayName,
  updateUserRole,
  updateUserStatusText,
} from './store.js';
import { createRealtime, type Realtime } from './ws.js';
import { createPresence } from './presence.js';
import { createTyping, type Typing } from './typing.js';
import { probeAiStatus } from '../ai/status.js';
import { askEngine, settingsReader, splitReply, type ChatMessage } from '../ai/engine.js';
import { ensureAiBot, resolveAiAgentIdentity } from '../ai/bot.js';
import { defaultAiBotIdentity, findAiBotRow } from './bot-identity.js';
import { aiCapabilityStates, effectiveAiSettings, getAiSettingOverrides, getModelOverride, runtimeAiConfig, saveAiSettings, setModelOverride } from '../ai/store.js';
import {
  getRoomAiState,
  resetRoomAiState,
  roomAiDefaults,
  roomAiDisabled,
  roomEngineOverrides,
  saveRoomAiState,
} from '../ai/room-state.js';
import { maybeAnswer } from '../ai/respond.js';
import { searchContext, searchAvailable, searchWeb, sourceList, runSearchLoop } from '../ai/search.js';
import { validateAiField } from '../ai/validate.js';
import {
  checkImageService,
  generationUnavailableReason,
  getImagePlaygroundSettings,
  saveImagePlaygroundSettings,
  DEFAULT_GALLERY_MAX,
  GALLERY_MAX_LIMIT,
} from '../image-playground/settings.js';
import {
  countSavedPlaygroundImages,
  createPlaygroundImage,
  deleteAllPlaygroundImagesForUser,
  deleteExpiredPlaygroundPreviews,
  deletePlaygroundImageForUser,
  getPlaygroundImageForUser,
  imagePlaygroundImageFromRow,
  isPlaygroundImageExpired,
  listRecentSavedPlaygroundImages,
  listSavedPlaygroundImages,
  pruneUnsavedPlaygroundImages,
  savePlaygroundImage,
  IMAGE_PLAYGROUND_DIRECTORY,
  IMAGE_PREVIEW_TTL_MS,
  type ImageRow,
} from '../image-playground/store.js';
import type {
  ImagePlaygroundAdminPayload,
  ImagePlaygroundImage,
} from '../shared/image-playground.js';
import {
  COMMUNITY_GALLERY_MAX_DEFAULT,
  COMMUNITY_GALLERY_MAX_LIMIT,
  COMMUNITY_GALLERY_MAX_MIN,
  COMMUNITY_GALLERY_SORTS,
  emptyCommunityGalleryVotes,
  type CommunityGalleryAdminPayload,
  type CommunityGalleryCard,
  type CommunityGalleryListing,
  type CommunityGallerySort,
  type CommunityGalleryStatus,
  type CommunityGalleryVote,
  type CommunityGalleryVoteSummary,
} from '../shared/community-gallery.js';
import {
  getCommunityGallerySettings,
  saveCommunityGallerySettings,
} from '../community-gallery/settings.js';
import {
  blockCommunityGalleryItem,
  communityGalleryHasNew,
  communityGalleryPublishedMarker,
  contributorFromListingRow,
  countContributionsForUser,
  countPublishedContributions,
  getCommunityContributionForAdmin,
  getCommunityContributionForImage,
  getCommunityContributionReference,
  getCommunityContributionStatesForImages,
  getCommunityGallerySortPreference,
  getCommunityGalleryVotesForImages,
  getPublishedCommunityContribution,
  listBlockedCommunityGallery,
  listPublishedCommunityGallery,
  markCommunityGallerySeen,
  moderationBlocker,
  moderationContributor,
  publishCommunityGalleryImage,
  releaseCommunityGalleryItem,
  saveCommunityGallerySortPreference,
  setCommunityGalleryVote,
  unpublishCommunityGalleryItem,
  type CommunityGalleryListingRow,
} from '../community-gallery/store.js';
import { generateImage, ImageGenerationError } from '../image-playground/generate.js';
import {
  invalidateComfyResources,
  peekResources,
  peekShape,
  recommendFor,
  resourcesWithin,
  shapesWithin,
} from '../image-playground/comfy.js';
import {
  applyWorkflowOverrides,
  effectiveLimits,
  missingCheckpointProblem,
  modelNameProblem,
  resolutionPresets,
  resolveWorkflowProfile,
  saveWorkflowProfile,
  suggestLabel,
  workflowOptions,
} from '../image-playground/profile.js';
import { ImageWorkflowError, WORKFLOW_TEMPLATES } from '../image-playground/templates.js';
import { sampleRecentImages } from '../image-playground/sampling.js';
import { adminModelState } from '../ai/models.js';
import {
  aiSetupSnapshot,
  checkAiConnection,
  configureAiAgent,
  finishAiSetup,
  testAiAgent,
} from '../ai/wizard.js';
import { handleMcp, mcpDenied, mcpEnabled, mcpToken, type McpRequest } from '../ai/mcp.js';
import {
  getChatMediaSettings,
  mediaAllowed,
  mediaCategory,
  mediaCategoryLabel,
  saveChatMediaSettings,
} from './chat-media.js';
import { markdownEnabled, saveMarkdownEnabled } from './markdown.js';
import { getAppTimezone, saveAppTimezone } from './app-timezone.js';
import { IANA_TIMEZONES } from '../shared/timezone.js';
import {
  countUnreadNotifications,
  dispatchMessageNotifications,
  getNotificationSettings,
  listRecentNotifications,
  listRoomNotificationSettings,
  markNotificationsRead,
  markRoomNotificationsRead,
  saveNotificationSettings,
  setRoomNotificationLevel,
} from './notifications.js';
import { SOUND_CATALOG } from '../shared/sounds.js';
import {
  detailedReadReceiptsEnabled,
  recordReadReceipts,
  roomMemberReadAt,
  roomReadPoint,
  saveDetailedReadReceipts,
} from './read-receipts.js';
import { buildRoomContext } from '../ai/compaction.js';
import { readVisionSettings, visionImages } from '../ai/vision.js';
import type { ImageTransport } from '../ai/image-fetch.js';
import {
  assistantReplyNames,
  assistantSystemPrompt,
  currentTimeText,
  stripSpeakerPrefix,
} from '../ai/prompt.js';
import { clearContextMessage, clearRoomAiContext } from '../ai/compaction.js';
import { allowRate } from '../ai/rate.js';
import { ENV_BACKED, SECTIONS, SETTINGS } from '../ai/settings.js';
import { sniffImage } from './image-sniff.js';
import { optimizeImage } from './image-optimize.js';
import { passwordProblem } from '../shared/password.js';
import { MAX_ATTACHMENTS_PER_MESSAGE } from '../shared/uploads.js';
import { loadEmojiCatalog } from './emoji-catalog.js';
import { generateRecoveryCodeSet, hashRecoveryCode } from './recovery-code.js';
import {
  approveRegistration,
  assertRegistrationCapacity,
  createRegistration,
  declineRegistration,
  findPendingRegistrationForLogin,
  pendingRegistrationCount,
  RegistrationError,
  registrationAdminState,
  releaseDeclinedRegistration,
  registrationsEnabled,
  saveRegistrationsEnabled,
  usernameUnavailable,
} from './registration.js';
import {
  createFailureLimiter,
  DEFAULT_LOGIN_LIMIT,
  DEFAULT_PASSKEY_LIMIT,
  DEFAULT_PASSWORD_LIMIT,
  DEFAULT_RECOVERY_LIMIT,
  DEFAULT_SETUP_LIMIT,
  type AttemptLimit,
} from './rate-limit.js';
import {
  MAX_PASSKEYS_PER_USER,
  PASSKEY_TRANSPORTS,
  SUPPORTED_ALGORITHMS,
  PasskeyConflictError,
  PasskeyLimitError,
  PasskeyVerificationError,
  consumePasskeyChallenge,
  createPasskeyChallenge,
  createUserPasskey,
  deleteUserPasskey,
  findPasskeyForLogin,
  listUserPasskeys,
  updatePasskeyUsage,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
  type PasskeyRow,
} from './passkeys.js';
import type {
  PasskeyCreationOptions,
  PasskeyCredentialDescriptor,
  PasskeyInfo,
  PasskeyRequestOptions,
  PasskeyTransport,
} from '../shared/passkeys.js';
import {
  completeSetup,
  instanceSetupState,
  setupRequired,
  SetupError,
  verifySetupCredential,
} from './setup.js';
import {
  SETUP_DEFAULTS,
  validateSetupCompletion,
} from '../shared/setup.js';
import { validateRegistration } from '../shared/registration.js';
import {
  AI_BOT_RESERVED_USERNAME_MESSAGE,
  isReservedAiBotUsername,
} from '../shared/ai.js';
import type {
  AccountSecurity,
  Message,
  PresenceStatus,
  PublicUser,
  Role,
  Room,
  RoomUpdate,
} from '../shared/types.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  // Notification sounds. Without this the extension falls through to
  // application/octet-stream and, with nosniff set, the browser refuses to play it.
  '.mp3': 'audio/mpeg',
};

/** How long a Members-modal invite link stays valid. */
const ROOM_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    // blob: lets client-generated object URLs (upload previews) render for images and
    // videos. It does not enable script execution and stays scoped to this origin's
    // object URLs.
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

export class HttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly fields: Record<string, string> | undefined;
  readonly details: Record<string, unknown> | undefined;
  constructor(
    status: number,
    message: string,
    options: {
      code?: string;
      retryAfterSeconds?: number;
      fields?: Record<string, string>;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.status = status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.fields = options.fields;
    this.details = options.details;
  }
}

export interface App {
  server: http.Server;
  db: DB;
  config: Config;
  realtime: Realtime;
  typing: Typing;
  applied: Migration[];
  port(): number;
  close(): Promise<void>;
}

export interface CreateAppOptions {
  /**
   * Called after the 202 response for `POST /api/admin/restart` has flushed. The server
   * entry point closes this process, releases the port and SQLite, and spawns its
   * replacement. Tests omit it and get a 501 instead.
   */
  onRestart?: () => void;
  /** Test override for the five-minute inactivity threshold. */
  presenceIdleMs?: number;
  /** Test override for the presence sweep interval. */
  presenceSweepMs?: number;
  /** Test overrides for the credential failure counters. */
  loginLimit?: AttemptLimit;
  passkeyLimit?: AttemptLimit;
  passwordLimit?: AttemptLimit;
  recoveryLimit?: AttemptLimit;
  setupLimit?: AttemptLimit;
  registrationLimit?: AttemptLimit;
  messageLimit?: AttemptLimit;
  /** Injectable clock for deterministic throttle tests. */
  attemptNow?: () => number;
  /** Test-only transport for K4 URL images; production uses the guarded client. */
  visionFetch?: ImageTransport;
  /** Test override for how often a running app notices the update gate. */
  gatePollMs?: number;
  /** Test override for how often expired unsaved image previews are swept. */
  imagePreviewSweepMs?: number;
  /** Test override for how often the automatic update check examines its schedule. */
  updateAutoCheckPollMs?: number;
}

function json(
  res: http.ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    // Drain the rest of the body even after the cap is crossed. Throwing while the client
    // is still uploading can reset the connection before the 413 is readable.
    if (size > maxBytes) {
      tooLarge = true;
      continue;
    }
    chunks.push(buffer);
  }
  if (tooLarge) throw new HttpError(413, 'upload exceeds the size cap');
  return Buffer.concat(chunks);
}

function cleanFilename(value: string): string {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Keep the raw header if it was not URI encoded.
  }
  const base = path
    .basename(decoded)
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .trim();
  return (base || 'upload').slice(0, 200);
}

function fileExtension(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : '';
}

function withFileExtension(filename: string, extension: string): string {
  const current = path.extname(filename);
  const base = current ? filename.slice(0, -current.length) : filename;
  return `${(base || 'image').slice(0, 195)}.${extension}`;
}

async function readJson(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!String(type).toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'content-type must be application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, 'request body too large');
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function safeJoin(base: string, requestPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const resolved = path.resolve(base, `.${path.posix.normalize(decoded)}`);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) return undefined;
  return resolved;
}

interface CacheValidators {
  etag: string;
  lastModified: string;
  mtime: Date;
}

/**
 * Strong validators for a file served under a stable URL. The caller identifies the
 * stored name so the ETag changes whenever a different file takes over that URL, and
 * size plus mtime make an in-place rewrite visible as well.
 */
function cacheValidators(stat: fs.Stats, identity: string): CacheValidators {
  const name = identity.replace(/["\\]/g, '_');
  return {
    etag: `"${name}-${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`,
    lastModified: stat.mtime.toUTCString(),
    mtime: stat.mtime,
  };
}

// Conditional-request helpers for file routes. Browsers revalidate cached files with
// If-None-Match / If-Modified-Since, and media elements fetch with byte ranges; both
// need standards-shaped answers or the whole file moves again.
function etagMatches(header: string, etag: string): boolean {
  if (header.trim() === '*') return true;
  const normalize = (value: string): string => value.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return header.split(',').some((candidate) => normalize(candidate) === target);
}

function notModifiedSince(header: string | undefined, mtime: Date): boolean {
  if (typeof header !== 'string') return false;
  const since = Date.parse(header);
  if (Number.isNaN(since)) return false;
  // Last-Modified carries second resolution, so compare at that granularity.
  return Math.floor(mtime.getTime() / 1000) * 1000 <= since;
}

function requestNotModified(req: http.IncomingMessage, validators: CacheValidators): boolean {
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string') return etagMatches(ifNoneMatch, validators.etag);
  return notModifiedSince(req.headers['if-modified-since'], validators.mtime);
}

const PUBLIC_DAY_CACHE = 'public, max-age=86400';
const PUBLIC_IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const PRIVATE_IMMUTABLE_CACHE = 'private, max-age=31536000, immutable';
// Private media that can be withdrawn, blocked or expire must recheck availability before
// reuse, but validators let that recheck answer 304 instead of resending the whole image.
const PRIVATE_REVALIDATE_CACHE = 'private, no-cache';

/**
 * Serve a file from disk with validators, conditional revalidation and an explicit
 * cache policy. Versioned asset URLs use an immutable policy; unversioned files use
 * `no-cache`, which still avoids a body transfer because the browser can revalidate
 * with ETag / Last-Modified. Callers may pass a Cache-Control header to override
 * (for example `no-store` on setup pages that must never be reused).
 */
function sendFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  options: {
    cacheControl?: string;
    headers?: Record<string, string>;
  } = {},
): void {
  const headers = options.headers ?? {};
  const cacheControl = headers['Cache-Control'] ?? options.cacheControl ?? 'no-cache';
  void (async () => {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      json(res, 404, { error: 'not found' });
      return;
    }
    const validators = cacheValidators(stat, path.basename(file));
    if (cacheControl !== 'no-store' && requestNotModified(req, validators)) {
      res.writeHead(304, {
        ...SECURITY_HEADERS,
        'Cache-Control': cacheControl,
        ETag: validators.etag,
        'Last-Modified': validators.lastModified,
        ...headers,
      });
      res.end();
      return;
    }
    let data: Buffer;
    try {
      data = await fs.promises.readFile(file);
    } catch {
      json(res, 404, { error: 'not found' });
      return;
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': cacheControl,
      ETag: validators.etag,
      'Last-Modified': validators.lastModified,
      ...headers,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  })();
}

type ByteRange = { start: number; end: number };

// Single-range parser: an unparseable or multi-range header is treated as no
// range (full response), which is the safe fallback browsers accept.
function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | undefined {
  if (typeof header !== 'string') return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  if (match[1]) {
    const start = Number(match[1]);
    if (start >= size) return 'unsatisfiable';
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (end < start) return 'unsatisfiable';
    return { start, end };
  }
  const suffix = Math.min(Number(match[2]), size);
  if (suffix === 0) return 'unsatisfiable';
  return { start: size - suffix, end: size - 1 };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function acceptsHtml(req: http.IncomingMessage): boolean {
  const accept = req.headers.accept;
  return typeof accept === 'string' && /\btext\/html\b/i.test(accept);
}

const STATIC_MISS_PREFIXES = [
  '/assets/',
  '/brand/',
  '/fonts/',
  '/sounds/',
  '/emoji/',
  '/uploads/',
  '/shared/',
  '/emoji-custom/',
];

function keepsAssetMiss(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    STATIC_MISS_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(303, { ...SECURITY_HEADERS, Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function checkSameOrigin(req: http.IncomingMessage): void {
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
    throw new HttpError(403, 'cross-origin request rejected');
  }
}

function decodePart(value: string | undefined): string {
  if (!value) throw new HttpError(400, 'missing id');
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'invalid id');
  }
}

function bodyRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'a JSON object is required');
  }
  return body as Record<string, unknown>;
}

function requiredString(
  body: Record<string, unknown>,
  key: string,
  options: { min?: number; max?: number } = {},
): string {
  const value = body[key];
  if (typeof value !== 'string') throw new HttpError(400, `${key} is required`);
  const text = value.trim();
  const min = options.min ?? 1;
  const max = options.max ?? 200;
  if (text.length < min) throw new HttpError(400, `${key} must be at least ${min} characters`);
  if (text.length > max) throw new HttpError(400, `${key} must be at most ${max} characters`);
  return text;
}

function optionalString(
  body: Record<string, unknown>,
  key: string,
  options: { max?: number } = {},
): string | null | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new HttpError(400, `${key} must be a string or null`);
  const text = value.trim();
  if (text.length > (options.max ?? 500)) {
    throw new HttpError(400, `${key} is too long`);
  }
  return text.length === 0 ? null : text;
}

function requiredRole(body: Record<string, unknown>): Role {
  const value = body.role;
  if (value !== 'admin' && value !== 'member') throw new HttpError(400, 'role must be admin or member');
  return value;
}

function requiredPresenceStatus(body: Record<string, unknown>): PresenceStatus {
  const value = body.status;
  if (value !== 'online' && value !== 'away' && value !== 'offline') {
    throw new HttpError(400, 'status must be online, away or offline');
  }
  return value;
}

function requiredAvatarColor(body: Record<string, unknown>): string {
  const value = body.avatarColor;
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new HttpError(400, 'avatarColor must be a #rrggbb colour');
  }
  return value.toUpperCase();
}

function isUniqueError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed');
}

function ensureUnique(error: unknown): never {
  if (isUniqueError(error)) throw new HttpError(409, 'already exists');
  throw error;
}

/**
 * A prune boundary is an optional ISO instant. The browser sends the instant it means
 * (local date + time converted to UTC), so the server only normalises and range-checks it.
 */
function pruneInstant(value: unknown, key: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, `${key} must be an ISO date or null`);
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new HttpError(400, `${key} must be an ISO date`);
  return new Date(time).toISOString();
}

/** The Prune modal may filter by at most 100 authors; duplicates are harmless. */
function pruneUserIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, 'userIds must be an array');
  if (value.some((id) => typeof id !== 'string' || id.length === 0)) {
    throw new HttpError(400, 'userIds must contain user ids');
  }
  const ids = [...new Set(value as string[])];
  if (ids.length > 100) throw new HttpError(400, 'a prune can filter by at most 100 users');
  return ids;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new HttpError(400, `${key} must be true or false`);
  return value;
}

/** The handler records the resolved client address once per request. */
const resolvedClientAddresses = new WeakMap<http.IncomingMessage, string>();

function normalizeIpAddress(raw: string): string {
  const value = raw.trim().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
  return mapped?.[1] ?? value;
}

/** Parse TRUSTED_PROXIES entries as exact addresses or CIDR subnets. */
function buildTrustedProxyList(rules: readonly string[]): net.BlockList {
  const list = new net.BlockList();
  for (const raw of rules) {
    const rule = raw.trim();
    if (!rule) continue;
    const slash = rule.indexOf('/');
    const base = normalizeIpAddress(slash >= 0 ? rule.slice(0, slash) : rule);
    const family = net.isIP(base);
    if (!family) continue;
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (slash >= 0) {
      const prefix = Number(rule.slice(slash + 1));
      const max = family === 6 ? 128 : 32;
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) continue;
      list.addSubnet(base, prefix, type);
    } else {
      list.addAddress(base, type);
    }
  }
  return list;
}

/**
 * Only a configured trusted proxy may supply X-Forwarded-For. Walk the header from the
 * right (closest hop first), skipping trusted proxy addresses; the first untrusted hop is
 * the client. A malformed hop falls back to the socket address instead of trusting it.
 */
function resolveClientAddress(req: http.IncomingMessage, trusted: net.BlockList): string {
  const remoteRaw = req.socket.remoteAddress ?? 'unknown';
  const remote = normalizeIpAddress(remoteRaw);
  const remoteFamily = net.isIP(remote);
  if (!remoteFamily) return remoteRaw;
  if (!trusted.check(remote, remoteFamily === 6 ? 'ipv6' : 'ipv4')) return remoteRaw;
  const header = req.headers['x-forwarded-for'];
  const forwarded = Array.isArray(header) ? header.join(',') : header;
  if (typeof forwarded !== 'string' || forwarded.trim() === '') return remote;
  const chain = forwarded.split(',').map(normalizeIpAddress).filter(Boolean);
  let chosen = remote;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const candidate = chain[index]!;
    const family = net.isIP(candidate);
    if (!family) return remote;
    if (!trusted.check(candidate, family === 6 ? 'ipv6' : 'ipv4')) {
      chosen = candidate;
      break;
    }
    chosen = candidate;
  }
  return chosen;
}

function clientAddress(req: http.IncomingMessage): string {
  return resolvedClientAddresses.get(req) ?? req.socket.remoteAddress ?? 'unknown';
}

function credentialKey(prefix: string, req: http.IncomingMessage, identity: string): string {
  return `${prefix}:${clientAddress(req)}:${identity.trim().toLowerCase()}`;
}

function setupCookie(config: Config, token: string, maxAgeSeconds: number): string {
  const parts = [
    `${config.setupCookieName}=${encodeURIComponent(token)}`,
    'Path=/api/setup',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, maxAgeSeconds)}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

function clearSetupCookie(config: Config): string {
  return setupCookie(config, '', 0);
}

function setupCredentialFromRequest(req: http.IncomingMessage, config: Config): string | undefined {
  const header = req.headers['x-setup-token'];
  const supplied = Array.isArray(header) ? header[0] : header;
  if (typeof supplied === 'string' && supplied.trim().length > 0) return supplied.trim();
  return parseCookies(req.headers.cookie)[config.setupCookieName];
}

/**
 * Paths that stay available while an administrator-set password still has to be replaced.
 * Everything else is refused with a typed 403 so the client can open the change dialog
 * instead of half-loading a workspace.
 */
function allowedWhilePasswordChange(method: string, pathname: string): boolean {
  if (pathname === '/api/me' && (method === 'GET' || method === 'HEAD')) return true;
  if (pathname === '/api/me/password' && method === 'POST') return true;
  if (pathname === '/api/auth/logout' && method === 'POST') return true;
  if (pathname === '/api/auth/login' && method === 'POST') return true;
  if (pathname === '/api/auth/passkey/options' && method === 'POST') return true;
  if (pathname === '/api/auth/passkey/login' && method === 'POST') return true;
  if (pathname === '/api/auth/recover' && method === 'POST') return true;
  if (pathname === '/api/registration/status' && method === 'GET') return true;
  if (pathname === '/api/registration' && method === 'POST') return true;
  if (pathname === '/api/registration/passkey/options' && method === 'POST') return true;
  if (pathname === '/api/health' && method === 'GET') return true;
  if (
    /^\/api\/users\/[^/]+\/avatar$/.test(pathname) &&
    (method === 'GET' || method === 'HEAD')
  ) {
    return true;
  }
  return false;
}

function passwordPolicyProblem(
  password: string,
  context: { username?: string; displayName?: string },
): string | null {
  return passwordProblem(password, context);
}

function passwordRequired(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpError(400, `${key} is required`);
  }
  return value;
}

export async function createApp(
  config: Config,
  options: CreateAppOptions = {},
): Promise<App> {
  const { db, applied } = openDatabase(config.dbPath, config.migrationsDir, {
    mode: config.migrationMode === 'verify' ? 'verify-runtime' : 'apply',
  });
  const fileMutationGate = new FileMutationGate();
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  const imagePlaygroundRoot = path.join(config.uploadsDir, IMAGE_PLAYGROUND_DIRECTORY);
  fs.mkdirSync(imagePlaygroundRoot, { recursive: true, mode: 0o700 });
  const activeImageGenerations = new Set<string>();
  /** The admin test generation is single-flight too, and separate from member quotas. */
  let activeImageTestGeneration = false;
  const realtime = createRealtime(db, config);
  const gatePath = config.updateGatePath;
  const gateActive = (): boolean => {
    if (!gatePath) return false;
    try {
      fs.lstatSync(gatePath);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  };
  let gateWasActive = gateActive();
  const gateTimer = gatePath
    ? setInterval(() => {
        const active = gateActive();
        if (active && !gateWasActive) realtime.closeAll(4004, 'updating');
        gateWasActive = active;
      }, options.gatePollMs ?? 250)
    : undefined;
  gateTimer?.unref();
  const typing = createTyping(realtime);
  const presence = createPresence(db, realtime, {
    idleAwayMs: options.presenceIdleMs,
    sweepMs: options.presenceSweepMs,
  });
  realtime.setHooks({
    connected: (userId) => presence.connected(userId),
    disconnected: (userId) => presence.disconnected(userId),
    activity: (userId) => presence.touch(userId),
    typing: (user, roomId, active) => {
      if (active) typing.begin(roomId, user, 'user');
      else typing.stop(roomId, user.id);
    },
  });
  const updater = new UpdateService({
    update: config.update,
    currentVersion: config.version,
    production: config.nodeEnv === 'production',
    onUpdateAvailable: (release) => {
      console.log(`update available: Inumio ${release.version} (${release.releaseId})`);
      realtime.broadcastAdmins({
        type: 'update_available',
        updateVersion: release.version,
        updateReleaseId: release.releaseId,
      });
    },
  });
  const updateControl = config.update.controlSocket
    ? new UpdateControlClient(config.update.controlSocket)
    : undefined;
  const uploadStore = new UpdateUploadStore({
    root: config.update.uploadDir,
    maxPackageBytes: config.update.maxPackageBytes,
  });
  try {
    const removed = uploadStore.cleanup();
    if (removed > 0) console.log(`removed ${removed} abandoned update upload file(s)`);
  } catch {
    // A later create/upload can report a real filesystem problem; startup should not fail.
  }
  // Automatic checks are opt-in per installation: the durable setting defaults to off.
  // The timer only decides whether a check is due; UpdateService shares an in-flight
  // check with an administrator's manual request.
  let updateAutoCheckRunning = false;
  const runUpdateAutoCheck = async (): Promise<void> => {
    if (updateAutoCheckRunning) return;
    if (!updateAutoCheckDue(updater.view())) return;
    updateAutoCheckRunning = true;
    try {
      const view = await updater.check();
      console.log(`automatic update check: ${view.lastAttempt?.outcome ?? 'unknown'}`);
    } catch (error) {
      if (error instanceof UpdateCheckUnavailableError) {
        console.warn(`automatic update check unavailable: ${error.message}`);
      } else {
        console.warn('automatic update check failed');
      }
    } finally {
      updateAutoCheckRunning = false;
    }
  };
  const updateAutoCheckTimer = setInterval(
    () => void runUpdateAutoCheck(),
    options.updateAutoCheckPollMs ?? 60_000,
  );
  updateAutoCheckTimer.unref();
  void runUpdateAutoCheck();
  // Unsaved previews expire after 24 hours. Sweep them deterministically instead of
  // waiting for the next member to open the Image Playground or its gallery.
  const imagePreviewSweepTimer = setInterval(
    () => cleanupImagePlaygroundPreviews(),
    options.imagePreviewSweepMs ?? 10 * 60_000,
  );
  imagePreviewSweepTimer.unref();
  const releaseKeyConfigured = config.update.trustedKeys.some((key) => key.role === 'release');
  const installConfigured = (): boolean =>
    Boolean(updateControl && config.update.stagingDir && releaseKeyConfigured);
  const controllerView = async (): Promise<UpdateControllerView> => {
    if (!installConfigured()) {
      return {
        available: false,
        reason:
          'Browser updates are not enabled on this installation. A host operator can enable them with the root updater bootstrap.',
        canStart: false,
      };
    }
    try {
      const status = await updateControl!.status();
      const blocking = status.jobs.find((job) => job.recoveryRequired === true);
      return {
        available: true,
        canStart: !status.activeJob && !blocking,
        ...(blocking ? { recoveryRequired: true, blockingJob: blocking } : {}),
        status,
      };
    } catch {
      return {
        available: false,
        reason: 'The update service is unavailable.',
        canStart: false,
      };
    }
  };
  const restoreSource = async (snapshotJobId: string): Promise<UpdateJobView> => {
    if (!updateControl) throw new HttpError(503, 'the update service is unavailable');
    let job: UpdateJobView;
    try {
      job = await updateControl.job(snapshotJobId);
    } catch (error) {
      if (error instanceof UpdateControlError && error.status === 404) {
        throw new HttpError(404, 'The update or restore was not found.', { code: 'job_not_found' });
      }
      throw new HttpError(503, 'the update service is unavailable');
    }
    const reinstating = job.kind === 'rollback';
    if (job.state !== 'succeeded') {
      throw new HttpError(409, 'That completed update has no usable restore point.', {
        code: 'restore_point_missing',
      });
    }
    if (reinstating) {
      if (!job.safetySnapshotId || job.reinstatementAvailable === false) {
        throw new HttpError(409, 'Its saved safety copy is no longer retained.', {
          code: 'restore_point_missing',
        });
      }
    } else if (!job.snapshotId || job.restoreAvailable === false) {
      throw new HttpError(409, 'Its saved restore point is no longer retained.', {
        code: 'restore_point_missing',
      });
    }
    if (!job.fromVersion || !job.fromReleaseId) {
      throw new HttpError(409, 'The selected update has no release to restore.', {
        code: 'restore_point_missing',
      });
    }
    if (job.toVersion !== config.version) {
      throw new HttpError(
        409,
        'This restore point does not match the currently installed version; restore newer points first.',
        { code: 'restore_point_stale' },
      );
    }
    if (job.fromReleaseAvailable === true) {
      throw new HttpError(409, 'That release is already available on the server; no download or upload is needed.', {
        code: 'restore_release_available',
      });
    }
    return job;
  };
  const restorePreparationView = (
    source: UpdateJobView,
    prepared: PreparedRelease,
  ): UpdatePreparationView => {
    const plan = planPreparedRestoreRelease({
      manifest: prepared.manifest,
      sourceJob: source,
      currentVersion: config.version,
      currentChannel: config.update.channel,
    });
    return {
      preparationId: prepared.preparationId,
      manifestSha256: prepared.manifestSha256,
      version: prepared.manifest.version,
      releaseId: prepared.manifest.releaseId,
      channel: prepared.manifest.channel,
      publishedAt: prepared.manifest.publishedAt,
      ...(prepared.manifest.notes ? { notes: prepared.manifest.notes } : {}),
      fromVersion: source.toVersion ?? config.version,
      pendingMigrations: plan.pendingMigrations,
      blockers: plan.blockers,
      warnings: plan.warnings,
      canStart: plan.blockers.length === 0,
      restoreOf: source.id,
    };
  };
  const dummyHash = await hashPassword(crypto.randomUUID());
  const instanceId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  let restartRequested = false;
  const loginLimiter = createFailureLimiter(options.loginLimit ?? DEFAULT_LOGIN_LIMIT, options.attemptNow);
  const passkeyLimiter = createFailureLimiter(
    options.passkeyLimit ?? DEFAULT_PASSKEY_LIMIT,
    options.attemptNow,
  );
  const passwordLimiter = createFailureLimiter(
    options.passwordLimit ?? DEFAULT_PASSWORD_LIMIT,
    options.attemptNow,
  );
  const recoveryLimiter = createFailureLimiter(
    options.recoveryLimit ?? DEFAULT_RECOVERY_LIMIT,
    options.attemptNow,
  );
  const setupLimiter = createFailureLimiter(
    options.setupLimit ?? DEFAULT_SETUP_LIMIT,
    options.attemptNow,
  );
  const registrationLimiter = createFailureLimiter(
    options.registrationLimit ?? config.registrationRateLimit,
    options.attemptNow,
  );
  const messageLimiter = createFailureLimiter(
    options.messageLimit ?? config.messageRateLimit,
    options.attemptNow,
  );
  const trustedProxies = buildTrustedProxyList(config.trustedProxies);
  /** At most this many public submissions may be deriving passwords at once. */
  let registrationHashJobs = 0;

  function throwRegistrationError(error: unknown): never {
    if (error instanceof RegistrationError) {
      throw new HttpError(error.status, error.message, {
        code: error.code,
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
    throw error;
  }

  /** Admin-only bootstrap field: never expose the queue count to a member. */
  function adminRegistrationField(user: PublicUser): { pendingRegistrations?: number } {
    return user.role === 'admin'
      ? { pendingRegistrations: pendingRegistrationCount(db) }
      : {};
  }

  /** Announce the admin-only switch/count to every live administrator socket. */
  function broadcastRegistrations(): void {
    const event = {
      type: 'registrations_changed' as const,
      pendingRegistrations: pendingRegistrationCount(db),
      registrationEnabled: registrationsEnabled(db),
    };
    const admins = db
      .prepare("SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL")
      .all() as Array<{ id: string }>;
    for (const admin of admins) realtime.broadcastToUser(admin.id, event);
  }

  function assertAttemptAllowed(limiter: ReturnType<typeof createFailureLimiter>, key: string): void {
    const check = limiter.check(key);
    if (!check.allowed) {
      throw new HttpError(429, 'too many attempts; wait a few minutes and try again', {
        code: 'rate_limited',
        retryAfterSeconds: check.retryAfterSeconds,
      });
    }
  }

  function securityFor(userId: string): AccountSecurity {
    return accountSecurity(db, userId);
  }

  /**
   * The browser's WebAuthn origin and relying-party id. A reverse proxy preserves Host;
   * the browser's Origin header still carries the public scheme and port, so it wins
   * over the local listener's scheme when the operator did not configure an explicit
   * origin. The rp id is the origin's hostname unless INUMIO_WEBAUTHN_RP_ID overrides it.
   */
  function passkeyContext(req: http.IncomingMessage): { origin: string; rpId: string } {
    let origin = config.webAuthnOrigin;
    if (!origin) {
      const header = req.headers.origin;
      const requestOrigin = typeof header === 'string' && header.length > 0 ? header : undefined;
      if (requestOrigin) origin = requestOrigin;
      else if (config.publicOrigin) origin = config.publicOrigin;
      else {
        const host = req.headers.host;
        if (!host) throw new HttpError(400, 'missing host header');
        origin = `${config.cookieSecure ? 'https' : 'http'}://${host}`;
      }
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new HttpError(500, 'passkey origin is misconfigured');
    }
    const rpId = config.webAuthnRpId ?? url.hostname.toLowerCase();
    const hostname = url.hostname.toLowerCase();
    if (hostname !== rpId && !hostname.endsWith(`.${rpId}`)) {
      throw new HttpError(500, 'passkey relying party is misconfigured');
    }
    return { origin: url.origin, rpId };
  }

  function passkeyInfo(row: PasskeyRow): PasskeyInfo {
    let transports: PasskeyTransport[] = [];
    try {
      const parsed = JSON.parse(row.transports) as unknown;
      if (Array.isArray(parsed)) {
        transports = parsed.filter(
          (value): value is PasskeyTransport =>
            typeof value === 'string' &&
            (PASSKEY_TRANSPORTS as readonly string[]).includes(value),
        );
      }
    } catch {
      transports = [];
    }
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      transports,
    };
  }

  function passkeyList(userId: string): PasskeyInfo[] {
    return listUserPasskeys(db, userId).map(passkeyInfo);
  }

  function passkeyCredentialDescriptors(userId: string): PasskeyCredentialDescriptor[] {
    return listUserPasskeys(db, userId).map((row) => {
      const info = passkeyInfo(row);
      return {
        id: row.credential_id,
        type: 'public-key',
        ...(info.transports.length > 0 ? { transports: info.transports } : {}),
      };
    });
  }

  function passkeyCreationOptions(input: {
    challenge: string;
    rpId: string;
    userHandle: string;
    username: string;
    displayName: string;
    excludeCredentials?: PasskeyCredentialDescriptor[];
  }): PasskeyCreationOptions {
    return {
      challenge: input.challenge,
      rp: { id: input.rpId, name: 'Inumio' },
      user: {
        id: Buffer.from(input.userHandle, 'utf8').toString('base64url'),
        name: input.username,
        displayName: input.displayName,
      },
      pubKeyCredParams: SUPPORTED_ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
      timeout: 60_000,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      excludeCredentials: input.excludeCredentials ?? [],
    };
  }

  function passkeyDisplayName(value: unknown): string {
    if (value === undefined || value === null) return 'Passkey';
    if (typeof value !== 'string') throw new HttpError(400, 'passkey name must be text');
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) return 'Passkey';
    if (name.length > 60) throw new HttpError(400, 'passkey name must be 60 characters or fewer');
    return name;
  }

  /** Verify the current password for a passkey management action. */
  async function verifyPasskeyManagementPassword(
    req: http.IncomingMessage,
    user: PublicUser,
    body: Record<string, unknown>,
  ): Promise<void> {
    const currentPassword = passwordRequired(body, 'currentPassword');
    const attemptKey = credentialKey('password', req, user.id);
    assertAttemptAllowed(passwordLimiter, attemptKey);
    const row = findUserById(db, user.id);
    if (!row || !(await verifyPassword(row.password_hash, currentPassword))) {
      passwordLimiter.failure(attemptKey);
      throw new HttpError(403, 'current password is incorrect');
    }
    passwordLimiter.success(attemptKey);
  }

  /** Admin user rows carry the live login-lockout deadline (in-memory, not stored). */
  function withLoginLockout<T extends { username: string }>(
    user: T,
  ): T & { loginLockedUntil: string | null } {
    const until = loginLimiter.lockedUntil(user.username);
    return { ...user, loginLockedUntil: until ? new Date(until).toISOString() : null };
  }

  /** A session whose account still has an administrator-set password. */
  function passwordChangePending(req: http.IncomingMessage): boolean {
    const token = sessionTokenFromRequest(req, config);
    if (!token) return false;
    const user = sessionUser(db, hashToken(token));
    return user ? mustChangePassword(db, user.id) : false;
  }

  function currentUser(req: http.IncomingMessage): PublicUser {
    const { user } = authenticateRequest(db, req, config);
    if (!user) throw new HttpError(401, 'authentication required');
    return user;
  }

  function currentAdmin(req: http.IncomingMessage): PublicUser {
    const user = currentUser(req);
    if (user.role !== 'admin') throw new HttpError(403, 'admin only');
    return user;
  }

  function canManageRoom(user: PublicUser, room: Room): boolean {
    return user.role === 'admin' || room.createdBy === user.id;
  }

  /** The roster as the Members modal sees it: public profile, live presence, owner marker. */
  function roomMemberStates(room: Room): RoomMember[] {
    return listRoomMembers(db, room.id).map((member) => {
      const live = presence.stateFor(member.id);
      return {
        userId: member.id,
        username: member.username,
        displayName: member.displayName,
        role: member.role,
        avatarColor: member.avatarColor,
        avatarUrl: live?.avatarUrl ?? member.avatarUrl ?? null,
        status: live?.status ?? 'offline',
        manualStatus: live?.manualStatus ?? 'offline',
        statusText: live?.statusText ?? null,
        lastActiveAt: live?.lastActiveAt ?? null,
        isOwner: member.id === room.createdBy,
      };
    });
  }

  function roomMembersSurface(room: Room, canManage: boolean): RoomMembersSurface {
    const members = roomMemberStates(room);
    return { room, members, total: members.length, canManage };
  }

  /**
   * Add people to a channel and announce it the same way the Room info PATCH does: the
   * private allowlist/restriction is refreshed, read receipts are recomputed because a new
   * member has no read marker, and every sidebar refetches. Returns how many were new.
   */
  function addChannelMembers(room: Room, userIds: string[]): number {
    const current = new Set(listRoomMembers(db, room.id).map((member) => member.id));
    let added = 0;
    for (const userId of userIds) {
      if (current.has(userId)) continue;
      addRoomMemberIfMissing(db, { roomId: room.id, userId });
      added += 1;
    }
    if (added > 0) {
      const updated = getRoomById(db, room.id);
      if (updated) {
        realtime.restrictRoom(
          updated.id,
          updated.isPrivate
            ? new Set(listRoomMembers(db, updated.id).map((member) => member.id))
            : null,
        );
        broadcastReadPoint(updated.id);
      }
      realtime.broadcastAll({ type: 'rooms_changed' });
    }
    return added;
  }

  /**
   * The one username in a message that needs a user row *before* the insert: the AI bot,
   * because `message_mentions` is a foreign key and the bot is not a room member. Without
   * this, an @handle in the first message of a room would answer but not highlight.
   */
  function mentionsAiBotByUsername(body: string): boolean {
    const bot = findAiBotRow(db);
    const username = bot?.username ?? defaultAiBotIdentity(db).username;
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[\\s([{])@${escaped}(?![a-z0-9._-])`, 'i').test(body);
  }

  function roomUpdate(room: Room): RoomUpdate {
    return {
      id: room.id,
      displayName: room.displayName,
      topic: room.topic,
      isPrivate: room.isPrivate,
      iconUrl: room.iconUrl,
    };
  }

  /**
   * Deliver one new message to a room: the message frame for every subscriber, then the
   * per-recipient notification frames. Every writer must go through here. The composer and
   * the AI lanes are the two ways a message can exist, and a message that skips this gets
   * no notification row and raises no desktop notification, which is exactly how the AI lanes
   * used to behave.
   */
  function broadcastReadPoint(roomId: string): void {
    realtime.broadcast(roomId, {
      type: 'read_point',
      roomId,
      readPoint: roomReadPoint(db, roomId),
    });
  }

  function postMessage(room: Room, message: Message): void {
    realtime.broadcast(room.id, { type: 'message', message });
    // The sender's marker moved with the insert; tell the room so older messages can
    // reflect a changed read point too. The new message already carries its own state.
    broadcastReadPoint(room.id);
    dispatchMessageNotifications(db, realtime, room, message);
  }

  /** Members receive this through their subscription; a public room is visible to everyone. */
  function announceRoom(room: Room): void {
    const event = { type: 'room_updated' as const, room: roomUpdate(room) };
    if (room.isPrivate) realtime.broadcast(room.id, event);
    else realtime.broadcastAll(event);
  }

  function roomIconDir(): string {
    return path.join(config.uploadsDir, 'room-icons');
  }

  function imagePlaygroundFile(storedName: string): string {
    const file = path.join(imagePlaygroundRoot, storedName);
    if (!file.startsWith(`${imagePlaygroundRoot}${path.sep}`)) {
      throw new Error('invalid image playground file name');
    }
    return file;
  }

  function unlinkImagePlaygroundFiles(storedNames: string[]): void {
    for (const storedName of storedNames) {
      try {
        fileMutationGate.deleteFile(imagePlaygroundFile(storedName));
      } catch (error) {
        // The database is already authoritative; a leftover private file is better than
        // failing the action whose row has been removed.
        console.error('could not remove an image playground file', error);
      }
    }
  }

  function cleanupImagePlaygroundPreviews(): void {
    const removed = deleteExpiredPlaygroundPreviews(db, new Date().toISOString());
    if (removed.length > 0) unlinkImagePlaygroundFiles(removed);
  }

  cleanupImagePlaygroundPreviews();
  const purgedDeletedUsers = purgeDeletedUserHousekeeping(db);
  const purgedDeletedRows = Object.values(purgedDeletedUsers).reduce((sum, n) => sum + n, 0);
  if (purgedDeletedRows > 0) {
    console.log(`removed ${purgedDeletedRows} residual row(s) for deleted accounts`);
  }

  /**
   * Private image payloads carry each saved image's Community Gallery state and durable
   * vote tallies. The viewer's own vote is included so the stats row can highlight it.
   */
  function playgroundImagePayload(
    row: ImageRow,
    viewerId = row.user_id,
  ): ImagePlaygroundImage {
    const states = getCommunityContributionStatesForImages(db, [row.id]);
    const votes =
      getCommunityGalleryVotesForImages(db, [row.id], viewerId).get(row.id) ??
      emptyCommunityGalleryVotes();
    return imagePlaygroundImageFromRow(row, states.get(row.id) ?? null, votes);
  }

  function playgroundImagesPayload(
    rows: ImageRow[],
    viewerId: string,
  ): ImagePlaygroundImage[] {
    const imageIds = rows.map((row) => row.id);
    const states = getCommunityContributionStatesForImages(db, imageIds);
    const votes = getCommunityGalleryVotesForImages(db, imageIds, viewerId);
    return rows.map((row) =>
      imagePlaygroundImageFromRow(
        row,
        states.get(row.id) ?? null,
        votes.get(row.id) ?? emptyCommunityGalleryVotes(),
      ),
    );
  }

  /**
   * Everything the Image Playground admin page shows. The model list and the selected
   * checkpoint's shape are read through a cache with a time budget, so the page always
   * answers — with the reason stated — even when ComfyUI is down.
   */
  async function imagePlaygroundAdminPayload(): Promise<ImagePlaygroundAdminPayload> {
    const settings = getImagePlaygroundSettings(db, config.image);
    const reason = generationUnavailableReason(settings);
    const resolved = resolveWorkflowProfile(db);
    let resources: Awaited<ReturnType<typeof resourcesWithin>>['value'] = null;
    let resourcesDetail = '';
    let shape: Awaited<ReturnType<typeof shapesWithin>>['value'] = null;
    if (settings.comfyUrl) {
      const [resourceRead, shapeRead] = await Promise.all([
        resourcesWithin(settings.comfyUrl, 2500),
        shapesWithin(settings.comfyUrl, resolved.profile.checkpoint, 2500),
      ]);
      resources = resourceRead.value;
      shape = shapeRead.value;
      resourcesDetail = resourceRead.detail;
    } else {
      resourcesDetail = 'the ComfyUI service URL is not configured';
    }
    const options = workflowOptions(resolved.settings, resources, shape, resourcesDetail);
    const issues = [
      ...resolved.issues,
      ...(resources?.issues ?? []),
      ...(shape?.warnings ?? []),
    ];
    if (!shape) {
      issues.push(
        `the shape of "${resolved.profile.checkpoint}" could not be read${
          resourcesDetail ? ` — ${resourcesDetail}` : ', so the settings are not checked against a model family'
        }.`,
      );
    }
    const clean = resources !== null && resources.issues.length === 0;
    const plural = (count: number, word: string): string =>
      `${count} ${word}${count === 1 ? '' : 's'}`;
    return {
      settings,
      generationAvailable: reason === null,
      unavailableReason: reason,
      workflow: resolved.settings,
      galleryMaxLimit: GALLERY_MAX_LIMIT,
      galleryMaxDefault: DEFAULT_GALLERY_MAX,
      profile: resolved.profile,
      issues,
      templates: WORKFLOW_TEMPLATES.map((template) => ({ id: template.id, label: template.label })),
      limits: options.limits,
      resources,
      resourcesStatus: {
        ok: clean,
        checkedAt: resources?.fetchedAt ?? null,
        detail: clean
          ? resources
            ? `ComfyUI offers ${plural(resources.checkpoints.length, 'checkpoint')}, ${plural(
                resources.vaes.length,
                'VAE',
              )} and ${plural(resources.samplers.length, 'sampler')}.`
            : 'the model list has not been read yet'
          : resources
            ? resources.issues.join(' ')
            : resourcesDetail || 'the model list has not been read yet',
      },
      shape,
      recommended: shape ? recommendFor(shape, resources) : null,
      options,
    };
  }

  function communityGalleryStatusFor(user: PublicUser): CommunityGalleryStatus {
    const settings = getCommunityGallerySettings(db);
    const available = settings.enabled;
    const preference = getCommunityGallerySortPreference(db, user.id) ?? null;
    const publishedCount = countPublishedContributions(db);
    return {
      available,
      settings,
      canShare: available && (user.role === 'admin' || settings.membersCanShare),
      hasRoom: publishedCount < settings.maxImages,
      publishedCount,
      sortPreference: preference,
      sort: preference ?? settings.defaultSort,
      hasNew: available && communityGalleryHasNew(db, user.id),
    };
  }

  function communityGalleryCardFor(
    user: PublicUser,
    row: CommunityGalleryListingRow,
  ): CommunityGalleryCard {
    const isOwner = row.user_id === user.id;
    const isAdmin = user.role === 'admin';
    const base = `/api/community-gallery/items/${encodeURIComponent(row.id)}`;
    const votes: CommunityGalleryVoteSummary = {
      up: Number(row.upvotes),
      down: Number(row.downvotes),
      mine:
        row.viewer_vote === null || row.viewer_vote === undefined
          ? null
          : Number(row.viewer_vote) === 1
            ? 'up'
            : 'down',
    };
    return {
      id: row.id,
      imageUrl: `${base}/content`,
      downloadUrl: `${base}/download`,
      prompt: row.prompt,
      seed: row.seed,
      addedAt: row.added_at,
      contributor: contributorFromListingRow(row),
      viewer: {
        isOwner,
        canRemove: isOwner || isAdmin,
        canBlock: isAdmin && !isOwner,
        canDeletePermanently: isOwner,
      },
      votes,
      upvotes: votes.up,
      downvotes: votes.down,
      myVote: votes.mine,
    };
  }

  function communityGalleryAdminPayload(): CommunityGalleryAdminPayload {
    const settings = getCommunityGallerySettings(db);
    return {
      settings,
      publishedCount: countPublishedContributions(db),
      maxImagesMin: COMMUNITY_GALLERY_MAX_MIN,
      maxImagesDefault: COMMUNITY_GALLERY_MAX_DEFAULT,
      maxImagesLimit: COMMUNITY_GALLERY_MAX_LIMIT,
      blocked: listBlockedCommunityGallery(db).map((row) => ({
        id: row.id,
        imageUrl: `/api/admin/community-gallery/items/${encodeURIComponent(row.id)}/content`,
        prompt: row.prompt,
        seed: row.seed,
        contributor: moderationContributor(row),
        addedAt: row.added_at,
        blockedAt: row.blocked_at,
        blockedBy: moderationBlocker(row),
      })),
    };
  }

  type ParsedCommunityVote =
    | { ok: true; value: CommunityGalleryVote | null }
    | { ok: false };

  function parseCommunityVoteValue(raw: unknown): ParsedCommunityVote {
    if (raw === null) return { ok: true, value: null };
    if (raw === 'up' || raw === 'down') return { ok: true, value: raw };
    return { ok: false };
  }

  function communityVoteResponse(
    contributionId: string,
    votes: CommunityGalleryVoteSummary,
  ): Record<string, unknown> {
    return {
      ok: true,
      id: contributionId,
      contributionId,
      votes,
      upvotes: votes.up,
      downvotes: votes.down,
      myVote: votes.mine,
    };
  }

  function broadcastCommunityGallery(
    reason: 'items' | 'settings' | 'preference' | 'seen' | 'votes',
    settings = getCommunityGallerySettings(db),
  ): void {
    realtime.broadcastAll({
      type: 'community_gallery_changed',
      communityGallery: { reason, available: settings.enabled },
    });
  }

  function broadcastCommunityGalleryToUser(
    userId: string,
    reason: 'items' | 'settings' | 'preference' | 'seen' | 'votes',
  ): void {
    realtime.broadcastToUser(userId, {
      type: 'community_gallery_changed',
      communityGallery: {
        reason,
        available: getCommunityGallerySettings(db).enabled,
      },
    });
  }

  /** A contributor's public name or avatar changed; cards must not keep the old identity. */
  function announceCommunityIdentityChange(userId: string): void {
    if (countContributionsForUser(db, userId) > 0) broadcastCommunityGallery('items');
  }

  /**
   * Delete one private image and its file. A contribution row, if any, cascades with the
   * image row; the public page and moderation list are notified so nothing stays stale.
   */
  function deletePlaygroundImageAndAnnounce(
    userId: string,
    imageId: string,
  ): { row: ImageRow; hadContribution: boolean } | undefined {
    const contribution = getCommunityContributionForImage(db, imageId);
    const removed = deletePlaygroundImageForUser(db, userId, imageId);
    if (!removed) return undefined;
    unlinkImagePlaygroundFiles([removed.stored_name]);
    if (contribution) broadcastCommunityGallery('items');
    return { row: removed, hadContribution: Boolean(contribution) };
  }

  function communityGalleryImageExtension(mime: string): string {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/gif') return 'gif';
    return 'png';
  }

  /** Serve contribution content, rechecking availability and current publication. */
  function sendCommunityGalleryImage(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    reference: { stored_name: string; mime: string; contribution: { id: string } },
    download: boolean,
  ): void {
    const filename = `inumio-community-gallery-${reference.contribution.id}.${communityGalleryImageExtension(reference.mime)}`;
    sendFile(req, res, imagePlaygroundFile(reference.stored_name), {
      cacheControl: PRIVATE_REVALIDATE_CACHE,
      headers: {
        'Content-Type': reference.mime,
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  }

  function unlinkRoomIcon(file: string | null): void {
    if (!file) return;
    fileMutationGate.deleteFile(path.join(roomIconDir(), file));
  }

  /** Drop abandoned uploads past the TTL and unlink their stored files. */
  function cleanupExpiredPendingUploads(): void {
    const cutoff = new Date(Date.now() - config.pendingUploadTtlMs).toISOString();
    const expired = deleteExpiredPendingUploads(db, cutoff);
    if (expired.length > 0) unlinkStoredUploads(expired);
  }

  /** Remove stored attachment files after their rows have been committed away. */
  function unlinkStoredUploads(storedFiles: string[]): void {
    for (const stored of storedFiles) {
      const file = path.join(config.uploadsDir, stored);
      if (!file.startsWith(`${config.uploadsDir}${path.sep}`)) continue;
      try {
        fileMutationGate.deleteFile(file);
      } catch (error) {
        // The rows are already gone; an orphaned file is preferable to failing a delete
        // whose messages the operator has already lost.
        console.error('could not remove a deleted attachment', error);
      }
    }
  }

  /**
   * The volume that holds `uploads/`. `usedBytes` is the whole filesystem, not Inumio's
   * footprint; `freeBytes` is what this process may still write. A host that cannot report
   * statfs gets null, and the modal hides the meter rather than inventing numbers.
   */
  function uploadsDiskUsage(): DiskUsage | null {
    try {
      const stats = fs.statfsSync(config.uploadsDir);
      const blockSize = Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * blockSize;
      const usedBytes = totalBytes - Number(stats.bfree) * blockSize;
      const freeBytes = Number(stats.bavail) * blockSize;
      if (
        !Number.isFinite(totalBytes) ||
        !Number.isFinite(usedBytes) ||
        !Number.isFinite(freeBytes) ||
        totalBytes <= 0
      ) {
        return null;
      }
      return {
        totalBytes,
        usedBytes: Math.max(0, Math.min(usedBytes, totalBytes)),
        freeBytes: Math.max(0, Math.min(freeBytes, totalBytes)),
      };
    } catch {
      return null;
    }
  }

  function avatarDir(): string {
    return path.join(config.uploadsDir, 'avatars');
  }

  function unlinkAvatar(file: string | null): void {
    if (!file) return;
    try {
      fileMutationGate.deleteFile(path.join(avatarDir(), file));
    } catch (error) {
      // The database has already forgotten the file; an orphan is preferable to failing
      // the account operation that triggered the cleanup.
      console.error('could not remove an avatar file', error);
    }
  }

  function customEmojiDir(): string {
    return path.join(config.uploadsDir, 'custom-emoji');
  }

  function unlinkCustomEmojiFile(file: string | null | undefined): void {
    if (!file) return;
    try {
      fileMutationGate.deleteFile(path.join(customEmojiDir(), file));
    } catch (error) {
      // The row is already gone; an orphan is preferable to failing the admin operation.
      console.error('could not remove a custom emoji file', error);
    }
  }

  function emojiLimits(): {
    maxBytes: number;
    maxDimension: number;
    maxAliases: number;
  } {
    return {
      maxBytes: config.maxCustomEmojiBytes,
      maxDimension: config.maxCustomEmojiDimension,
      maxAliases: MAX_CUSTOM_EMOJI_ALIASES,
    };
  }

  function checkedEmojiAliases(value: unknown): string[] {
    const normalised = normalizeEmojiAliases(value);
    if (normalised.problem) throw new HttpError(400, normalised.problem);
    return normalised.aliases;
  }

  function checkCustomEmojiVocabulary(name: string, aliases: string[]): void {
    const problem = emojiNameProblem(name);
    if (problem) throw new HttpError(400, problem);
    for (const alias of aliases) {
      const aliasProblem = emojiNameProblem(alias);
      if (aliasProblem) throw new HttpError(400, aliasProblem);
      if (alias === name) {
        throw new HttpError(400, 'an alias cannot be the same as the emoji name');
      }
    }
    // A custom shortcode must not silently shadow a built-in standard emoji. The shared
    // catalog is the source of truth for the standard names and aliases.
    const reserved = loadEmojiCatalog(config.publicDir).reserved;
    for (const candidate of [name, ...aliases]) {
      if (reserved.has(candidate)) {
        throw new HttpError(
          409,
          `:${candidate}: is a standard emoji; choose another name`,
        );
      }
    }
  }

  function adminEmojiView(emoji: CustomEmoji): CustomEmoji {
    const reserved = loadEmojiCatalog(config.publicDir).reserved;
    const standardConflicts = [emoji.name, ...emoji.aliases].filter((candidate) =>
      reserved.has(candidate),
    );
    return standardConflicts.length > 0 ? { ...emoji, standardConflicts } : emoji;
  }

  function sniffCustomEmoji(bytes: Uint8Array): {
    mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    extension: 'png' | 'jpg' | 'webp' | 'gif';
    width: number | null;
    height: number | null;
    animated: boolean;
  } {
    if (bytes.length === 0) throw new HttpError(400, 'the emoji image is empty');
    const sniffed = sniffImage(bytes);
    if (!sniffed) {
      throw new HttpError(415, 'custom emoji must be PNG, JPEG, WebP or GIF images');
    }
    const limit = config.maxCustomEmojiDimension;
    if (
      (sniffed.width !== null && sniffed.width > limit) ||
      (sniffed.height !== null && sniffed.height > limit)
    ) {
      throw new HttpError(413, `custom emoji images cannot exceed ${limit} pixels per side`);
    }
    return {
      mime: sniffed.mime,
      extension: sniffed.extension,
      width: sniffed.width,
      height: sniffed.height,
      animated: isAnimatedImage(bytes, sniffed.mime),
    };
  }

  async function storeCustomEmojiFile(bytes: Buffer, extension: string): Promise<string> {
    const release = await fileMutationGate.acquireWrite();
    try {
      fs.mkdirSync(customEmojiDir(), { recursive: true });
      const stored = `${crypto.randomUUID()}.${extension}`;
      fs.writeFileSync(path.join(customEmojiDir(), stored), bytes, { mode: 0o600 });
      return stored;
    } finally {
      release();
    }
  }

  function throwCustomEmojiError(error: unknown): never {
    if (error instanceof CustomEmojiConflictError) throw new HttpError(409, error.message);
    throw error;
  }

  function broadcastEmoji(emoji?: CustomEmoji, emojiId?: string): void {
    realtime.broadcastAll(
      emoji ? { type: 'emoji_changed', emoji } : { type: 'emoji_changed', emojiId },
    );
  }

  async function handleSetupApi(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
  ): Promise<boolean> {
    if (pathname === '/api/setup/status') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      json(res, 200, { required: setupRequired(db) });
      return true;
    }
    if (
      pathname !== '/api/setup/session' &&
      pathname !== '/api/setup/complete' &&
      pathname !== '/api/setup/passkey/options'
    ) {
      return false;
    }
    if (!setupRequired(db)) {
      throw new SetupError(
        410,
        instanceSetupState(db) === 'complete'
          ? 'Setup is already complete.'
          : 'Setup is not available on this installation.',
        'setup_unavailable',
      );
    }
    if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');

    const attemptKey = credentialKey('setup', req, 'link');
    const credential = setupCredentialFromRequest(req, config) ?? '';
    assertAttemptAllowed(setupLimiter, attemptKey);
    const now = new Date().toISOString();
    let expiresAt: string;
    try {
      const record = verifySetupCredential(db, credential, now);
      expiresAt = record.tokenExpiresAt ?? now;
      setupLimiter.success(attemptKey);
    } catch (error) {
      // An empty request is a page checking for a setup cookie, not a guess at the
      // credential. It still gets the same response but must not lock a legitimate
      // operator out after a handful of refreshes.
      if (credential.length > 0) setupLimiter.failure(attemptKey);
      throw error;
    }

    if (pathname === '/api/setup/session') {
      const remainingSeconds = Math.max(
        1,
        Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000),
      );
      json(
        res,
        200,
        { valid: true, expiresAt, defaults: SETUP_DEFAULTS },
        { 'Set-Cookie': setupCookie(config, credential, remainingSeconds) },
      );
      return true;
    }

    if (pathname === '/api/setup/passkey/options') {
      const passkeyKey = credentialKey('setup-passkey', req, 'link');
      assertAttemptAllowed(passkeyLimiter, passkeyKey);
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      const body = contentType.startsWith('application/json')
        ? bodyRecord((await readJson(req, config.maxBodyBytes)) ?? {})
        : {};
      const username = typeof body.username === 'string' ? body.username.trim().slice(0, 32) : '';
      const displayName =
        typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '';
      const context = passkeyContext(req);
      const flow = createPasskeyChallenge(db, { type: 'registration' });
      passkeyLimiter.failure(passkeyKey);
      const options = passkeyCreationOptions({
        challenge: flow.challenge,
        rpId: context.rpId,
        userHandle: flow.flowId,
        username: username || 'admin',
        displayName: displayName || username || 'Administrator',
      });
      json(res, 200, { flowId: flow.flowId, options });
      return true;
    }

    const rawSetupBody = await readJson(req, config.maxBodyBytes);
    const rawSetupRecord =
      rawSetupBody && typeof rawSetupBody === 'object' && !Array.isArray(rawSetupBody)
        ? (rawSetupBody as Record<string, unknown>)
        : undefined;
    const setupPasskeyInvalid = (): SetupError =>
      new SetupError(
        400,
        'The passkey could not be saved. Add it again or finish setup without it.',
        'setup_passkey_invalid',
        { passkey: 'The passkey could not be saved. Add it again or skip it.' },
      );
    let setupPasskeyRequest:
      | { flowId: string; credential: unknown; name: string }
      | undefined;
    if (rawSetupRecord && rawSetupRecord.passkey !== undefined) {
      const rawPasskey = rawSetupRecord.passkey;
      if (!rawPasskey || typeof rawPasskey !== 'object' || Array.isArray(rawPasskey)) {
        throw setupPasskeyInvalid();
      }
      const passkeyRecord = rawPasskey as Record<string, unknown>;
      const flowId = typeof passkeyRecord.flowId === 'string' ? passkeyRecord.flowId : '';
      if (!flowId || !passkeyRecord.credential) throw setupPasskeyInvalid();
      setupPasskeyRequest = {
        flowId,
        credential: passkeyRecord.credential,
        name: passkeyDisplayName(passkeyRecord.name),
      };
    }
    const setupPayload = rawSetupRecord ? { ...rawSetupRecord } : rawSetupBody;
    if (setupPayload && typeof setupPayload === 'object' && !Array.isArray(setupPayload)) {
      delete (setupPayload as Record<string, unknown>).passkey;
    }
    const validation = validateSetupCompletion(setupPayload);
    if (!validation.ok) {
      throw new SetupError(
        400,
        'Check the highlighted fields and try again.',
        'setup_invalid',
        validation.errors,
      );
    }

    let verifiedSetupPasskey:
      | {
          credentialId: string;
          publicKey: crypto.JsonWebKey;
          algorithm: number;
          signCount: number;
          name: string;
          transports: string[];
          aaguid: string | null;
          userHandle: string;
        }
      | undefined;
    if (setupPasskeyRequest) {
      const challenge = consumePasskeyChallenge(db, setupPasskeyRequest.flowId, 'registration');
      if (!challenge || challenge.user_id !== null) throw setupPasskeyInvalid();
      const context = passkeyContext(req);
      try {
        const verified = verifyPasskeyRegistration({
          credential: setupPasskeyRequest.credential,
          challenge: challenge.challenge,
          origin: context.origin,
          rpId: context.rpId,
        });
        verifiedSetupPasskey = {
          ...verified,
          name: setupPasskeyRequest.name,
          userHandle: challenge.id,
        };
      } catch (error) {
        if (error instanceof PasskeyVerificationError) {
          console.log(`setup passkey failed: ${error.message}`);
          throw setupPasskeyInvalid();
        }
        throw error;
      }
    }

    // Hashing is deliberately outside the transaction; no write occurs until the
    // database has revalidated the credential and claimed the pending row.
    const passwordHash = await hashPassword(validation.value.admin.password);
    let result: ReturnType<typeof completeSetup>;
    try {
      result = completeSetup(db, credential, {
        value: validation.value,
        passwordHash,
        ...(verifiedSetupPasskey ? { passkey: verifiedSetupPasskey } : {}),
        now: new Date().toISOString(),
      });
    } catch (error) {
      if (
        error instanceof SetupError &&
        error.code === 'setup_link_invalid' &&
        credential.length > 0
      ) {
        setupLimiter.failure(attemptKey);
      }
      throw error;
    }

    let signedIn = false;
    let session: ReturnType<typeof issueSession> | undefined;
    try {
      session = issueSession(db, config, result.admin.id, req.headers['user-agent'] ?? null);
      signedIn = true;
    } catch (error) {
      // The workspace is already committed. A failed session is recoverable by signing
      // in; it must not turn a successful, single-use setup into an ambiguous failure.
      console.error('setup completed but the first session could not be created', error);
    }
    const cookies = session
      ? [
          sessionCookie(config, session.token, Math.floor(config.sessionTtlMs / 1000)),
          clearSetupCookie(config),
        ]
      : [clearSetupCookie(config)];
    json(
      res,
      201,
      {
        admin: result.admin,
        room: result.room,
        signedIn,
        passkey: Boolean(verifiedSetupPasskey),
      },
      { 'Set-Cookie': cookies },
    );
    return true;
  }

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    const { pathname } = url;
    if (!pathname.startsWith('/api/')) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') checkSameOrigin(req);

    if (pathname.startsWith('/api/setup/')) {
      if (await handleSetupApi(req, res, pathname)) return true;
      throw new HttpError(404, 'not found');
    }
    if (setupRequired(db) && pathname !== '/api/health') {
      throw new HttpError(409, 'this installation is waiting for setup', {
        code: 'setup_required',
      });
    }

    // An administrator-set password must be replaced before the workspace opens. The
    // whitelist is deliberately tiny: read the account, change the password, sign out.
    if (
      passwordChangePending(req) &&
      !allowedWhilePasswordChange(req.method ?? 'GET', pathname)
    ) {
      throw new HttpError(403, 'choose a new password before continuing', {
        code: 'password_change_required',
      });
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      // Public liveness only. Process identity and topology stay behind the admin API.
      json(res, 200, {
        ok: true,
        name: config.appName,
        version: config.version,
      });
      return true;
    }

    if (pathname === '/api/registration/status') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      json(res, 200, { enabled: registrationsEnabled(db) });
      return true;
    }

    if (pathname === '/api/registration/passkey/options' && req.method === 'POST') {
      if (!registrationsEnabled(db)) {
        throw new HttpError(403, 'Public registration is closed.', {
          code: 'registration_closed',
        });
      }
      const attemptKey = credentialKey('registration-passkey', req, 'public');
      assertAttemptAllowed(passkeyLimiter, attemptKey);
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      const body = contentType.startsWith('application/json')
        ? bodyRecord((await readJson(req, config.maxBodyBytes)) ?? {})
        : {};
      const username = typeof body.username === 'string' ? body.username.trim().slice(0, 32) : '';
      const displayName =
        typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '';
      const context = passkeyContext(req);
      const flow = createPasskeyChallenge(db, { type: 'registration' });
      passkeyLimiter.failure(attemptKey);
      // The flow id is the credential's opaque WebAuthn user handle. It is fixed now,
      // before any users row exists, and moves with the credential on approval.
      const options = passkeyCreationOptions({
        challenge: flow.challenge,
        rpId: context.rpId,
        userHandle: flow.flowId,
        username: username || 'new-account',
        displayName: displayName || username || 'New account',
      });
      json(res, 200, { flowId: flow.flowId, options });
      return true;
    }

    if (pathname === '/api/registration') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (!registrationsEnabled(db)) {
        throw new HttpError(403, 'Public registration is closed.', {
          code: 'registration_closed',
        });
      }
      // Count every open registration attempt, valid or not, per resolved client address.
      // With no X-Forwarded-For trust configured this is the socket address; behind a
      // reverse proxy set TRUSTED_PROXIES to the proxy address/CIDR.
      const registrationKey = credentialKey('registration', req, 'public');
      assertAttemptAllowed(registrationLimiter, registrationKey);
      registrationLimiter.failure(registrationKey);
      const rawBody = await readJson(req, config.maxBodyBytes);
      const rawRecord =
        rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : undefined;
      const passkeyInvalid = (): HttpError =>
        new HttpError(
          400,
          'The passkey could not be saved. Add it again or continue without one.',
          { code: 'registration_passkey_invalid' },
        );
      let passkeyRequest:
        | { flowId: string; credential: unknown; name: string }
        | undefined;
      if (rawRecord && rawRecord.passkey !== undefined) {
        const rawPasskey = rawRecord.passkey;
        if (!rawPasskey || typeof rawPasskey !== 'object' || Array.isArray(rawPasskey)) {
          throw passkeyInvalid();
        }
        const passkeyRecord = rawPasskey as Record<string, unknown>;
        const flowId = typeof passkeyRecord.flowId === 'string' ? passkeyRecord.flowId : '';
        if (!flowId || !passkeyRecord.credential) throw passkeyInvalid();
        passkeyRequest = {
          flowId,
          credential: passkeyRecord.credential,
          name: passkeyDisplayName(passkeyRecord.name),
        };
      }
      const registrationPayload = rawRecord ? { ...rawRecord } : rawBody;
      if (registrationPayload && typeof registrationPayload === 'object' && !Array.isArray(registrationPayload)) {
        delete (registrationPayload as Record<string, unknown>).passkey;
      }
      const validation = validateRegistration(registrationPayload);
      if (!validation.ok) {
        throw new HttpError(400, 'Check the highlighted fields and try again.', {
          code: 'registration_invalid',
          fields: validation.errors,
        });
      }
      const { displayName, username, email, password } = validation.value;
      if (usernameUnavailable(db, username)) {
        throw new HttpError(409, 'That username is not available.', {
          code: 'username_unavailable',
          fields: { username: 'That username is not available.' },
        });
      }
      const limits = {
        maxPending: config.registrationMaxPending,
        maxPerHour: config.registrationMaxPerHour,
      };
      try {
        assertRegistrationCapacity(db, limits);
      } catch (error) {
        throwRegistrationError(error);
      }
      if (registrationHashJobs >= config.registrationMaxHashJobs) {
        throw new HttpError(429, 'Registration is busy. Try again in a moment.', {
          code: 'registration_busy',
          retryAfterSeconds: 2,
        });
      }
      registrationHashJobs += 1;
      try {
        let verifiedPasskey:
          | {
              credentialId: string;
              publicKey: crypto.JsonWebKey;
              algorithm: number;
              signCount: number;
              name: string;
              transports: string[];
              aaguid: string | null;
              userHandle: string;
            }
          | undefined;
        if (passkeyRequest) {
          const challenge = consumePasskeyChallenge(db, passkeyRequest.flowId, 'registration');
          if (!challenge || challenge.user_id !== null) throw passkeyInvalid();
          const context = passkeyContext(req);
          try {
            const verified = verifyPasskeyRegistration({
              credential: passkeyRequest.credential,
              challenge: challenge.challenge,
              origin: context.origin,
              rpId: context.rpId,
            });
            verifiedPasskey = {
              ...verified,
              name: passkeyRequest.name,
              userHandle: challenge.id,
            };
          } catch (error) {
            if (error instanceof PasskeyVerificationError) {
              console.log(`registration passkey failed for ${username}: ${error.message}`);
              throw passkeyInvalid();
            }
            throw error;
          }
        }
        // Generate first so the one-time codes exist even if the password derivation
        // itself fails; nothing is written unless the whole attempt succeeds.
        const codes = generateRecoveryCodeSet();
        const passwordHash = await hashPassword(password);
        createRegistration(db, {
          displayName,
          username,
          email,
          passwordHash,
          recoveryCodeHashes: codes.hashes,
          ...(verifiedPasskey ? { passkey: verifiedPasskey } : {}),
          limits,
        });
        console.log(`registration pending for ${username}`);
        broadcastRegistrations();
        json(res, 201, {
          status: 'pending',
          recoveryCodes: codes.codes,
          passkey: Boolean(verifiedPasskey),
        });
      } catch (error) {
        throwRegistrationError(error);
      } finally {
        registrationHashJobs -= 1;
      }
      return true;
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = (await readJson(req, config.maxBodyBytes)) as
        | { username?: unknown; password?: unknown }
        | undefined;
      const username = typeof body?.username === 'string' ? body.username : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!username || !password) throw new HttpError(400, 'username and password are required');
      const attemptKey = credentialKey('login', req, username);
      assertAttemptAllowed(loginLimiter, attemptKey);
      const row = findUserForLogin(db, username);
      const pending = row ? undefined : findPendingRegistrationForLogin(db, username);
      const ok = await verifyPassword(
        row?.password_hash ?? pending?.password_hash ?? dummyHash,
        password,
      );
      if (!row) {
        if (ok && pending) {
          // A correct password can learn its own request is waiting, but it can never
          // mint a session or cookie. Wrong passwords remain the generic failure.
          loginLimiter.success(attemptKey);
          throw new HttpError(
            403,
            'Your registration is waiting for an administrator to approve it. You can sign in once it is approved.',
            { code: 'registration_pending' },
          );
        }
        loginLimiter.failure(attemptKey);
        throw new HttpError(401, 'invalid username or password');
      }
      if (!ok) {
        loginLimiter.failure(attemptKey);
        throw new HttpError(401, 'invalid username or password');
      }
      loginLimiter.success(attemptKey);
      deleteExpiredSessions(db);
      const session = issueSession(db, config, row.id, req.headers['user-agent'] ?? null);
      const user = toPublicUser(row);
      json(
        res,
        200,
        {
          user,
          states: presence.states(),
          detailedReadReceipts: detailedReadReceiptsEnabled(db),
          markdownEnabled: markdownEnabled(db),
          ...securityFor(row.id),
          ...adminRegistrationField(user),
        },
        {
          'Set-Cookie': sessionCookie(config, session.token, Math.floor(config.sessionTtlMs / 1000)),
        },
      );
      return true;
    }

    if (pathname === '/api/auth/passkey/options' && req.method === 'POST') {
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      const body = contentType.startsWith('application/json')
        ? bodyRecord((await readJson(req, config.maxBodyBytes)) ?? {})
        : {};
      const conditional = body.conditional === true;
      const requestedUsername = typeof body.username === 'string' ? body.username.trim() : '';
      // Conditional UI is discoverable; the username field is only a constraint for the
      // explicit button flow.
      const username = conditional ? '' : requestedUsername;
      const attemptKey = credentialKey(
        'passkey',
        req,
        username ? username.toLowerCase() : 'discoverable',
      );
      assertAttemptAllowed(passkeyLimiter, attemptKey);
      const context = passkeyContext(req);
      const row = username ? findUserForLogin(db, username) : undefined;
      let allowCredentials: PasskeyCredentialDescriptor[] | undefined;
      if (username) {
        const credentials = row ? passkeyCredentialDescriptors(row.id) : [];
        // With a username typed in, the browser must not silently offer another
        // account's discoverable passkey. A random descriptor keeps the response shape
        // identical for unknown usernames and accounts without passkeys.
        allowCredentials =
          credentials.length > 0
            ? credentials
            : [{ id: crypto.randomBytes(16).toString('base64url'), type: 'public-key' }];
      }
      const flow = createPasskeyChallenge(db, {
        type: 'authentication',
        ...(username ? { username } : {}),
        ...(conditional ? { conditional: true } : {}),
      });
      const options: PasskeyRequestOptions = {
        challenge: flow.challenge,
        rpId: context.rpId,
        timeout: conditional ? 240_000 : 60_000,
        userVerification: conditional ? 'preferred' : 'required',
        ...(allowCredentials ? { allowCredentials } : {}),
      };
      json(res, 200, { flowId: flow.flowId, options });
      return true;
    }

    if (pathname === '/api/auth/passkey/login' && req.method === 'POST') {
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const flowId = typeof body.flowId === 'string' ? body.flowId : '';
      if (!flowId) throw new HttpError(400, 'passkey flowId is required');
      const challenge = consumePasskeyChallenge(db, flowId, 'authentication');
      const attemptKey = credentialKey(
        'passkey',
        req,
        challenge?.username_lower ?? 'discoverable',
      );
      assertAttemptAllowed(passkeyLimiter, attemptKey);
      if (!challenge) {
        throw new HttpError(400, 'passkey sign-in expired; try again', {
          code: 'passkey_challenge_expired',
        });
      }
      const credentialRecord =
        body.credential && typeof body.credential === 'object' && !Array.isArray(body.credential)
          ? (body.credential as Record<string, unknown>)
          : undefined;
      const credentialId = typeof credentialRecord?.id === 'string' ? credentialRecord.id : '';
      const stored = credentialId && credentialId.length <= 2048
        ? findPasskeyForLogin(db, credentialId)
        : undefined;
      if (!stored) {
        passkeyLimiter.failure(attemptKey);
        console.log(
          `passkey sign-in failed: unknown credential${
            challenge.username_lower ? ` for ${challenge.username_lower}` : ''
          }`,
        );
        throw new HttpError(
          401,
          'This passkey is no longer registered here. Sign in with your password, then add a new passkey in My Account.',
          { code: 'passkey_unknown_credential' },
        );
      }
      if (challenge.username_lower !== null && stored.username_lower !== challenge.username_lower) {
        passkeyLimiter.failure(attemptKey);
        console.log(
          `passkey sign-in failed: username mismatch${
            challenge.username_lower ? ` for ${challenge.username_lower}` : ''
          }`,
        );
        throw new HttpError(401, 'passkey sign-in failed');
      }
      const context = passkeyContext(req);
      let verified: ReturnType<typeof verifyPasskeyAssertion>;
      try {
        verified = verifyPasskeyAssertion({
          credential: body.credential,
          challenge: challenge.challenge,
          origin: context.origin,
          rpId: context.rpId,
          stored: {
            userHandle: stored.user_handle,
            credentialId: stored.credential_id,
            publicKey: stored.public_key,
            algorithm: stored.algorithm,
            signCount: stored.sign_count,
          },
          // Conditional (autofill) ceremonies ask for `preferred` verification because
          // Safari/Passwords can complete them without setting UV; the explicit button
          // still requires UV.
          requireUserVerification: challenge.conditional === 0,
        });
      } catch (error) {
        passkeyLimiter.failure(attemptKey);
        console.log(
          `passkey sign-in failed for ${stored.username}: ${
            error instanceof Error ? error.message : 'invalid credential'
          }`,
        );
        throw new HttpError(401, 'passkey sign-in failed');
      }
      passkeyLimiter.success(attemptKey);
      loginLimiter.clearIdentity(stored.username_lower);
      updatePasskeyUsage(db, stored.id, verified.signCount);
      deleteExpiredSessions(db);
      const row = findUserById(db, stored.user_id);
      if (!row) {
        throw new HttpError(401, 'passkey sign-in failed');
      }
      const session = issueSession(db, config, row.id, req.headers['user-agent'] ?? null);
      const user = toPublicUser(row);
      console.log(`${row.username} signed in with a passkey`);
      json(
        res,
        200,
        {
          user,
          states: presence.states(),
          detailedReadReceipts: detailedReadReceiptsEnabled(db),
          markdownEnabled: markdownEnabled(db),
          ...securityFor(row.id),
          ...adminRegistrationField(user),
        },
        {
          'Set-Cookie': sessionCookie(config, session.token, Math.floor(config.sessionTtlMs / 1000)),
        },
      );
      return true;
    }

    if (pathname === '/api/auth/recover' && req.method === 'POST') {
      const body = (await readJson(req, config.maxBodyBytes)) as
        | { username?: unknown; code?: unknown; newPassword?: unknown }
        | undefined;
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const code = typeof body?.code === 'string' ? body.code.trim() : '';
      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
      if (!username || !code || !newPassword) {
        throw new HttpError(400, 'username, recovery code and new password are required');
      }
      const attemptKey = credentialKey('recover', req, username);
      assertAttemptAllowed(recoveryLimiter, attemptKey);
      const row = findUserForLogin(db, username);
      const codeRow = row ? findUnusedRecoveryCode(db, hashRecoveryCode(code)) : undefined;
      if (!row || !codeRow || codeRow.user_id !== row.id) {
        recoveryLimiter.failure(attemptKey);
        throw new HttpError(401, 'invalid username or recovery code');
      }
      const problem = passwordPolicyProblem(newPassword, {
        username: row.username,
        displayName: row.display_name,
      });
      if (problem) throw new HttpError(400, problem);
      const passwordHash = await hashPassword(newPassword);
      let consequence: ReturnType<typeof applyPasswordChange>;
      try {
        consequence = applyPasswordChange(db, {
          userId: row.id,
          passwordHash,
          mustChange: false,
          clearPasskeys: true,
          recoveryCodeToUse: codeRow.id,
        });
      } catch (error) {
        if (error instanceof RecoveryCodeConflictError) {
          recoveryLimiter.failure(attemptKey);
          throw new HttpError(401, 'invalid username or recovery code');
        }
        throw error;
      }
      recoveryLimiter.success(attemptKey);
      deleteExpiredSessions(db);
      const session = issueSession(db, config, row.id, req.headers['user-agent'] ?? null);
      // Old sockets must not survive the credential change; the new session has no socket yet.
      realtime.closeUserSessions(row.id, { code: 4002, reason: 'password recovered' });
      console.log(
        `recovery code used for ${row.username}; ${consequence.sessionsRevoked} session(s) revoked, ${accountSecurity(db, row.id).recoveryCodesRemaining} recovery code(s) remaining`,
      );
      const user = toPublicUser(row);
      json(
        res,
        200,
        {
          user,
          states: presence.states(),
          detailedReadReceipts: detailedReadReceiptsEnabled(db),
          markdownEnabled: markdownEnabled(db),
          ...securityFor(row.id),
          ...adminRegistrationField(user),
        },
        {
          'Set-Cookie': sessionCookie(config, session.token, Math.floor(config.sessionTtlMs / 1000)),
        },
      );
      return true;
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = sessionTokenFromRequest(req, config);
      if (token) {
        realtime.closeSession(hashToken(token));
        revokeSession(db, token);
      }
      json(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(config) });
      return true;
    }

    if (pathname === '/api/me' && req.method === 'GET') {
      const user = currentUser(req);
      json(res, 200, {
        user,
        state: presence.stateFor(user.id),
        states: presence.states(),
        detailedReadReceipts: detailedReadReceiptsEnabled(db),
        markdownEnabled: markdownEnabled(db),
        ...securityFor(user.id),
        ...adminRegistrationField(user),
      });
      return true;
    }

    if (pathname === '/api/me/passkeys' && req.method === 'GET') {
      const user = currentUser(req);
      json(res, 200, { passkeys: passkeyList(user.id) });
      return true;
    }

    if (pathname === '/api/me/passkeys/options' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      await verifyPasskeyManagementPassword(req, user, body);
      if (listUserPasskeys(db, user.id).length >= MAX_PASSKEYS_PER_USER) {
        throw new HttpError(
          409,
          `An account can have at most ${MAX_PASSKEYS_PER_USER} passkeys. Remove one before adding another.`,
          { code: 'passkey_limit' },
        );
      }
      const context = passkeyContext(req);
      const flow = createPasskeyChallenge(db, {
        type: 'registration',
        userId: user.id,
      });
      const options = passkeyCreationOptions({
        challenge: flow.challenge,
        rpId: context.rpId,
        userHandle: user.id,
        username: user.username,
        displayName: user.displayName,
        excludeCredentials: passkeyCredentialDescriptors(user.id),
      });
      json(res, 200, { flowId: flow.flowId, options });
      return true;
    }

    if (pathname === '/api/me/passkeys' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const flowId = typeof body.flowId === 'string' ? body.flowId : '';
      if (!flowId) throw new HttpError(400, 'passkey flowId is required');
      const name = passkeyDisplayName(body.name);
      const challenge = consumePasskeyChallenge(db, flowId, 'registration');
      if (!challenge || challenge.user_id !== user.id) {
        throw new HttpError(400, 'passkey registration expired; try again', {
          code: 'passkey_challenge_expired',
        });
      }
      const context = passkeyContext(req);
      let verified: ReturnType<typeof verifyPasskeyRegistration>;
      try {
        verified = verifyPasskeyRegistration({
          credential: body.credential,
          challenge: challenge.challenge,
          origin: context.origin,
          rpId: context.rpId,
        });
      } catch (error) {
        if (error instanceof PasskeyVerificationError) {
          console.log(`passkey registration failed for ${user.username}: ${error.message}`);
          throw new HttpError(400, 'passkey registration failed');
        }
        throw error;
      }
      let created: PasskeyRow;
      try {
        created = createUserPasskey(db, {
          userId: user.id,
          credentialId: verified.credentialId,
          publicKey: verified.publicKey,
          algorithm: verified.algorithm,
          signCount: verified.signCount,
          name,
          transports: verified.transports,
          aaguid: verified.aaguid,
        });
      } catch (error) {
        if (error instanceof PasskeyConflictError) {
          throw new HttpError(409, 'This passkey is already registered.', {
            code: 'passkey_conflict',
          });
        }
        if (error instanceof PasskeyLimitError) {
          throw new HttpError(409, error.message, { code: 'passkey_limit' });
        }
        throw error;
      }
      console.log(`${user.username} added passkey "${name}"`);
      json(res, 201, { passkey: passkeyInfo(created), passkeys: passkeyList(user.id) });
      return true;
    }

    const passkeyDeleteMatch = /^\/api\/me\/passkeys\/([^/]+)$/.exec(pathname);
    if (passkeyDeleteMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      await verifyPasskeyManagementPassword(req, user, body);
      const id = decodePart(passkeyDeleteMatch[1]);
      if (!deleteUserPasskey(db, user.id, id)) throw new HttpError(404, 'passkey not found');
      console.log(`${user.username} removed a passkey`);
      json(res, 200, { ok: true, passkeys: passkeyList(user.id) });
      return true;
    }

    if (pathname === '/api/me' && req.method === 'PATCH') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      let changed = false;
      if (body.displayName !== undefined) {
        updateUserDisplayName(db, user.id, requiredString(body, 'displayName', { min: 1, max: 80 }));
        changed = true;
      }
      if (body.avatarColor !== undefined) {
        updateUserAvatarColor(db, user.id, requiredAvatarColor(body));
        changed = true;
      }
      if (body.statusText !== undefined) {
        updateUserStatusText(db, user.id, optionalString(body, 'statusText', { max: 120 }) ?? null);
        changed = true;
      }
      let statusChanged = false;
      if (body.status !== undefined) {
        presence.setManualStatus(user.id, requiredPresenceStatus(body));
        statusChanged = true;
      }
      if (!changed && !statusChanged) {
        throw new HttpError(400, 'displayName, avatarColor, statusText or status is required');
      }
      if (!statusChanged) presence.refresh(user.id);
      if (body.displayName !== undefined || body.avatarColor !== undefined) {
        announceCommunityIdentityChange(user.id);
      }
      const updated = getPublicUser(db, user.id);
      if (!updated) throw new HttpError(404, 'user not found');
      json(res, 200, { user: updated, state: presence.stateFor(user.id) });
      return true;
    }

    if (pathname === '/api/me/password' && req.method === 'POST') {
      const user = currentUser(req);
      const token = sessionTokenFromRequest(req, config);
      if (!token) throw new HttpError(401, 'authentication required');
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const currentPassword = passwordRequired(body, 'currentPassword');
      const newPassword = passwordRequired(body, 'newPassword');
      if (newPassword === currentPassword) {
        throw new HttpError(400, 'the new password must be different from the current one');
      }
      const attemptKey = credentialKey('password', req, user.id);
      assertAttemptAllowed(passwordLimiter, attemptKey);
      const row = findUserById(db, user.id);
      if (!row || !(await verifyPassword(row.password_hash, currentPassword))) {
        passwordLimiter.failure(attemptKey);
        throw new HttpError(403, 'current password is incorrect');
      }
      const problem = passwordPolicyProblem(newPassword, {
        username: row.username,
        displayName: row.display_name,
      });
      if (problem) throw new HttpError(400, problem);
      const passwordHash = await hashPassword(newPassword);
      const currentTokenHash = hashToken(token);
      const consequence = applyPasswordChange(db, {
        userId: user.id,
        passwordHash,
        mustChange: false,
        keepTokenHash: currentTokenHash,
      });
      passwordLimiter.success(attemptKey);
      // The credential change retires even the session that made it. Issue a fresh
      // session for this response and set its cookie, so the current tab stays signed in
      // while the old cookie can no longer be used.
      deleteSessionForUser(db, user.id, currentTokenHash);
      const session = issueSession(db, config, user.id, req.headers['user-agent'] ?? null);
      realtime.closeUserSessions(user.id, {
        exceptTokenHash: currentTokenHash,
        code: 4001,
        reason: 'password changed',
      });
      presence.refresh(user.id);
      const updated = getPublicUser(db, user.id);
      if (!updated) throw new HttpError(404, 'user not found');
      console.log(
        `${user.username} changed their password; ${consequence.sessionsRevoked} other session(s) ended and the current session was rotated`,
      );
      json(
        res,
        200,
        {
          ok: true,
          user: updated,
          sessionsRevoked: consequence.sessionsRevoked,
          rotated: true,
          ...securityFor(user.id),
        },
        {
          'Set-Cookie': sessionCookie(
            config,
            session.token,
            Math.floor(config.sessionTtlMs / 1000),
          ),
        },
      );
      return true;
    }

    if (pathname === '/api/me/recovery-codes' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const currentPassword = passwordRequired(body, 'currentPassword');
      const attemptKey = credentialKey('recovery-generate', req, user.id);
      assertAttemptAllowed(passwordLimiter, attemptKey);
      const row = findUserById(db, user.id);
      if (!row || !(await verifyPassword(row.password_hash, currentPassword))) {
        passwordLimiter.failure(attemptKey);
        throw new HttpError(403, 'current password is incorrect');
      }
      passwordLimiter.success(attemptKey);
      const set = generateRecoveryCodeSet();
      replaceRecoveryCodes(db, user.id, set.hashes);
      console.log(`${user.username} generated ${set.codes.length} recovery codes`);
      json(res, 200, { codes: set.codes, ...securityFor(user.id) });
      return true;
    }

    if (pathname === '/api/presence' && req.method === 'GET') {
      currentUser(req);
      json(res, 200, { states: presence.states() });
      return true;
    }

    const userAvatarMatch = /^\/api\/users\/([^/]+)\/avatar$/.exec(pathname);
    if (userAvatarMatch) {
      const viewer = currentUser(req);
      const userId = decodePart(userAvatarMatch[1]);
      const target = getPublicUser(db, userId);
      if (!target) throw new HttpError(404, 'user not found');

      if (req.method === 'GET' || req.method === 'HEAD') {
        const avatar = getUserAvatar(db, userId);
        if (!avatar) throw new HttpError(404, 'avatar not found');
        const file = path.join(avatarDir(), avatar.file);
        if (!file.startsWith(`${avatarDir()}${path.sep}`)) {
          throw new HttpError(404, 'avatar not found');
        }
        // The avatar URL carries ?v=<version>, which changes on every replacement, so
        // the bytes behind a given URL never change and can be cached immutably.
        sendFile(req, res, file, {
          cacheControl: PRIVATE_IMMUTABLE_CACHE,
          headers: { 'Content-Type': avatar.mime },
        });
        return true;
      }

      // A person manages their own photo; an administrator may also replace or remove
      // it while editing the account. A member cannot write someone else's avatar.
      const adminEditingOther = target.id !== viewer.id;
      if (adminEditingOther && viewer.role !== 'admin') {
        throw new HttpError(403, 'you can only change your own avatar');
      }

      if (req.method === 'POST') {
        const bytes = await readRawBody(req, config.maxAvatarBytes);
        if (bytes.length === 0) throw new HttpError(400, 'the avatar is empty');
        const sniffed = sniffImage(bytes);
        if (!sniffed) {
          throw new HttpError(415, 'avatars must be PNG, JPEG, WebP or GIF images');
        }
        if (
          (sniffed.width !== null && sniffed.width > 4096) ||
          (sniffed.height !== null && sniffed.height > 4096)
        ) {
          throw new HttpError(413, 'the avatar dimensions are too large');
        }
        const stored = `${userId}-${crypto.randomUUID()}.${sniffed.extension}`;
        const file = path.join(avatarDir(), stored);
        const release = await fileMutationGate.acquireWrite();
        try {
          fs.mkdirSync(avatarDir(), { recursive: true });
          fs.writeFileSync(file, bytes, { mode: 0o600 });
        } finally {
          release();
        }
        let previous: string | null = null;
        try {
          previous = setUserAvatar(db, userId, {
            file: stored,
            mime: sniffed.mime,
            version: crypto.randomUUID(),
          });
        } catch (error) {
          fileMutationGate.deleteFile(file);
          throw error;
        }
        unlinkAvatar(previous);
        if (adminEditingOther) {
          console.log(`admin ${viewer.username} replaced the avatar of ${target.username}`);
        }
        const updated = getPublicUser(db, userId);
        if (!updated) throw new HttpError(404, 'user not found');
        presence.refresh(userId);
        announceCommunityIdentityChange(userId);
        json(res, 200, { user: updated, state: presence.stateFor(userId) });
        return true;
      }

      if (req.method === 'DELETE') {
        const previous = clearUserAvatar(db, userId);
        if (!previous) throw new HttpError(404, 'this user has no custom avatar');
        unlinkAvatar(previous);
        if (adminEditingOther) {
          console.log(`admin ${viewer.username} removed the avatar of ${target.username}`);
        }
        const updated = getPublicUser(db, userId);
        if (!updated) throw new HttpError(404, 'user not found');
        presence.refresh(userId);
        announceCommunityIdentityChange(userId);
        json(res, 200, { user: updated, state: presence.stateFor(userId) });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    if (pathname === '/api/emoji/custom' && req.method === 'GET') {
      currentUser(req);
      json(res, 200, { emojis: listCustomEmoji(db), limits: emojiLimits() });
      return true;
    }

    if (pathname === '/api/rooms' && req.method === 'GET') {
      const user = currentUser(req);
      json(res, 200, { rooms: listRoomsForUser(db, user.id) });
      return true;
    }

    // The Directory page's one read: every channel the viewer may join or already
    // belongs to, with member counts, plus whether any channel available to this viewer
    // was created after their last Directory visit. An admin sees every channel, private
    // or public, including ones they have left; a member sees public channels and private
    // channels they belong to. DMs are never discoverable here.
    if (pathname === '/api/directory' && req.method === 'GET') {
      const user = currentUser(req);
      const isAdmin = user.role === 'admin';
      const snapshot: DirectorySnapshot = {
        channels: listDirectoryForUser(db, user.id, { isAdmin }),
        hasNew: directoryHasNew(db, user.id, { isAdmin }),
      };
      json(res, 200, snapshot);
      return true;
    }

    // Opening the Directory clears the globe hint for this account. The marker is stored
    // server-side so the hint does not come back on another browser or a reload.
    if (pathname === '/api/directory/seen' && req.method === 'POST') {
      const user = currentUser(req);
      const at = nowIso();
      markDirectorySeen(db, user.id, at);
      json(res, 200, { seenAt: at, hasNew: false });
      return true;
    }

    if (pathname === '/api/sessions' && req.method === 'GET') {
      const user = currentUser(req);
      const token = sessionTokenFromRequest(req, config);
      const current = token ? hashToken(token) : '';
      json(res, 200, {
        sessions: listSessionsForUser(db, user.id).map((session) => ({
          ...session,
          current: session.id === current,
        })),
      });
      return true;
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
    if (sessionMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const id = decodePart(sessionMatch[1]);
      const token = sessionTokenFromRequest(req, config);
      const isCurrent = token !== undefined && id === hashToken(token);
      const changes = deleteSessionForUser(db, user.id, id);
      if (changes === 0) throw new HttpError(404, 'session not found');
      // A revoked session must not keep its socket (and presence) alive.
      realtime.closeSession(id);
      json(res, 200, { ok: true }, isCurrent ? { 'Set-Cookie': clearSessionCookie(config) } : {});
      return true;
    }

    const roomInfoMatch = /^\/api\/rooms\/([^/]+)\/info$/.exec(pathname);
    if (roomInfoMatch && req.method === 'GET') {
      const user = currentUser(req);
      const roomId = decodePart(roomInfoMatch[1]);
      const room = getRoomForUser(db, user.id, roomId) ?? (user.role === 'admin' ? getRoomById(db, roomId) : undefined);
      if (!room) throw new HttpError(404, 'room not found');
      const canEdit = room.kind === 'channel' && canManageRoom(user, room);
      // The allowlist is administrative data: only the owner or an admin may read it.
      // A plain member learns that the channel is private, not who else is on the list.
      json(res, 200, {
        room,
        canEdit,
        owner: getPublicUser(db, room.createdBy) ?? null,
        members: canEdit ? listRoomMembers(db, room.id) : [],
        users: canEdit ? listUsers(db) : [],
      });
      return true;
    }

    // The Members modal's roster. Every room member may see who is in the room; only the
    // channel creator or an admin may add people or hand out an invite link. A DM's two
    // participants are a roster too, but it has no membership manager.
    const roomMembersMatch = /^\/api\/rooms\/([^/]+)\/members$/.exec(pathname);
    if (roomMembersMatch) {
      const user = currentUser(req);
      const roomId = decodePart(roomMembersMatch[1]);
      const room =
        getRoomForUser(db, user.id, roomId) ??
        (user.role === 'admin' ? getRoomById(db, roomId) : undefined);
      if (!room) throw new HttpError(404, 'room not found');
      const canManage = room.kind === 'channel' && canManageRoom(user, room);

      if (req.method === 'GET') {
        json(res, 200, roomMembersSurface(room, canManage));
        return true;
      }
      if (req.method === 'POST') {
        if (room.kind !== 'channel') {
          throw new HttpError(400, 'direct messages cannot add members');
        }
        if (!canManage) {
          throw new HttpError(403, 'only the room creator or an admin can add members');
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const raw = body.userIds;
        if (
          !Array.isArray(raw) ||
          raw.length === 0 ||
          raw.some((id) => typeof id !== 'string')
        ) {
          throw new HttpError(400, 'userIds must be a non-empty array of user ids');
        }
        const userIds = [...new Set(raw as string[])];
        if (userIds.length > 100) {
          throw new HttpError(400, 'at most 100 people can be added at once');
        }
        for (const userId of userIds) {
          if (!getPublicUser(db, userId)) throw new HttpError(400, 'unknown member id');
        }
        const added = addChannelMembers(room, userIds);
        const updated = getRoomById(db, room.id) ?? room;
        json(res, 200, {
          ...roomMembersSurface(updated, true),
          added,
        });
        return true;
      }
      throw new HttpError(405, 'method not allowed');
    }

    // Mint an invite link. The token is returned once; only its SHA-256 is stored. The link
    // lets any signed-in workspace member join the channel, including a private one.
    const roomInvitesMatch = /^\/api\/rooms\/([^/]+)\/invites$/.exec(pathname);
    if (roomInvitesMatch) {
      const user = currentUser(req);
      const roomId = decodePart(roomInvitesMatch[1]);
      const room =
        getRoomForUser(db, user.id, roomId) ??
        (user.role === 'admin' ? getRoomById(db, roomId) : undefined);
      if (!room) throw new HttpError(404, 'room not found');
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (room.kind !== 'channel') {
        throw new HttpError(400, 'direct messages do not have invite links');
      }
      if (!canManageRoom(user, room)) {
        throw new HttpError(403, 'only the room creator or an admin can create invite links');
      }
      const token = newSessionToken();
      const expiresAt = new Date(Date.now() + ROOM_INVITE_TTL_MS).toISOString();
      createRoomInvite(db, {
        roomId: room.id,
        tokenHash: hashToken(token),
        createdBy: user.id,
        expiresAt,
      });
      const link: RoomInviteLink = { path: `/join/${token}`, expiresAt };
      json(res, 201, link);
      return true;
    }

    // The invite landing route. A signed-in person with a valid token learns which room the
    // link is for; POST joins it. Expired, revoked and unknown tokens are all the same 404.
    const inviteMatch = /^\/api\/invites\/([^/]+)(\/join)?$/.exec(pathname);
    if (inviteMatch) {
      const user = currentUser(req);
      const invite = findRoomInviteByHash(db, hashToken(decodePart(inviteMatch[1])));
      const now = nowIso();
      if (!invite || invite.revokedAt || invite.expiresAt <= now) {
        throw new HttpError(404, 'this invite link is not valid or has expired', {
          code: 'invite_invalid',
        });
      }
      const room = getRoomById(db, invite.roomId);
      if (!room || room.kind !== 'channel') {
        throw new HttpError(404, 'this invite link is not valid or has expired', {
          code: 'invite_invalid',
        });
      }
      const joining = inviteMatch[2] !== undefined;
      if (joining && req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (!joining && req.method !== 'GET') throw new HttpError(405, 'method not allowed');

      if (joining) {
        const added = addChannelMembers(room, [user.id]);
        const joined = getRoomForUser(db, user.id, room.id) ?? room;
        json(res, 200, { room: joined, joined: added > 0 });
        return true;
      }
      const context: InviteContext = {
        room: {
          id: room.id,
          name: room.name,
          displayName: room.displayName,
          kind: room.kind,
          topic: room.topic,
          isPrivate: room.isPrivate,
          memberCount: countRoomMembers(db, room.id),
        },
        alreadyMember: isRoomMember(db, user.id, room.id),
        expiresAt: invite.expiresAt,
      };
      json(res, 200, context);
      return true;
    }

    // The composer's mention typeahead: a member of the room may see who can be mentioned
    // there. This is the room's own membership, not the private-channel allowlist of a room
    // the caller is not in, so it is safe for any member. The AI bot is included even though
    // it has no `room_members` row, because it answers mentions without joining the list.
    const mentionableMatch = /^\/api\/rooms\/([^/]+)\/mentionable$/.exec(pathname);
    if (mentionableMatch && req.method === 'GET') {
      const user = currentUser(req);
      const room = getRoomForUser(db, user.id, decodePart(mentionableMatch[1]));
      if (!room) throw new HttpError(404, 'room not found');
      // With AI on, the bot belongs in the typeahead even before it has posted here.
      if (runtimeAiConfig(db, config.ai).enabled) await ensureAiBot(db);
      const people = listRoomMembers(db, room.id).filter((member) => member.id !== user.id);
      const botRow = findAiBotRow(db);
      const bot = botRow ? toPublicUser(botRow) : undefined;
      if (bot && !people.some((person) => person.id === bot.id)) people.push(bot);
      people.sort((a, b) => a.displayName.localeCompare(b.displayName));
      json(res, 200, { users: people, botId: bot?.id ?? null });
      return true;
    }

    const roomJoinMatch = /^\/api\/rooms\/([^/]+)\/join$/.exec(pathname);
    if (roomJoinMatch && req.method === 'POST') {
      const user = currentUser(req);
      const room = getRoomById(db, decodePart(roomJoinMatch[1]));
      if (!room) throw new HttpError(404, 'room not found');
      if (room.kind !== 'channel') throw new HttpError(400, 'direct messages cannot be joined');
      if (!isRoomMember(db, user.id, room.id)) {
        // A member cannot join a private channel from the Directory. An admin may: the
        // Directory shows every channel to an admin, so leaving a private channel must
        // leave a way back in that does not require Admin → Rooms → Edit.
        if (room.isPrivate && user.role !== 'admin') {
          throw new HttpError(403, 'this channel is private');
        }
        addRoomMemberIfMissing(db, { roomId: room.id, userId: user.id, lastReadAt: nowIso() });
        if (room.isPrivate) {
          realtime.restrictRoom(
            room.id,
            new Set(listRoomMembers(db, room.id).map((member) => member.id)),
          );
        }
        broadcastReadPoint(room.id);
      }
      const joined = getRoomForUser(db, user.id, room.id);
      if (!joined) throw new HttpError(404, 'room not found');
      json(res, 200, { room: joined });
      return true;
    }

    // Leaving removes only the caller's membership row. Messages, uploads, mentions and
    // receipts stay in the room, so the people who remain keep the full history. Public
    // channels return to the discoverable Join state; a private channel returns there too
    // for an admin (the Directory shows an admin every channel), while it and DMs
    // disappear from a member's list. A channel creator hands ownership to the
    // longest-standing remaining member. Every socket of the leaver drops its subscription
    // below, so no further message, read point or notification frame can reach them for
    // that room.
    const roomLeaveMatch = /^\/api\/rooms\/([^/]+)\/leave$/.exec(pathname);
    if (roomLeaveMatch) {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      const user = currentUser(req);
      const room = getRoomForUser(db, user.id, decodePart(roomLeaveMatch[1]));
      if (!room) throw new HttpError(404, 'room not found');
      const result = leaveRoom(db, room.id, user.id);
      if (!result.left) throw new HttpError(404, 'room not found');
      realtime.restrictRoom(
        room.id,
        new Set(listRoomMembers(db, room.id).map((member) => member.id)),
      );
      broadcastReadPoint(room.id);
      realtime.broadcast(room.id, { type: 'rooms_changed' });
      json(res, 200, {
        ok: true,
        ownerTransferredTo: result.ownerTransferredTo,
      });
      return true;
    }

    // Prune is a channel-management action: the creator or an admin only. The GET is the
    // modal's one source for the author filter and the room's baseline message count; the
    // POST is both the dry run (`preview: true`) and the destructive call.
    const roomPruneMatch = /^\/api\/rooms\/([^/]+)\/prune$/.exec(pathname);
    if (roomPruneMatch) {
      const user = currentUser(req);
      const roomId = decodePart(roomPruneMatch[1]);
      const room =
        getRoomForUser(db, user.id, roomId) ??
        (user.role === 'admin' ? getRoomById(db, roomId) : undefined);
      if (!room) throw new HttpError(404, 'room not found');
      if (room.kind !== 'channel') {
        throw new HttpError(400, 'direct messages cannot be pruned');
      }
      if (!canManageRoom(user, room)) {
        throw new HttpError(403, 'only the room creator or an admin can prune messages');
      }

      if (req.method === 'GET') {
        const counts = previewPrune(db, { roomId: room.id });
        json(res, 200, {
          room: { id: room.id, displayName: room.displayName, kind: room.kind },
          canPrune: true,
          messageCount: counts.messages,
          authors: listPruneAuthors(db, room.id),
        });
        return true;
      }

      if (req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const preview = optionalBoolean(body, 'preview');
        const newest = pruneInstant(body.newest, 'newest');
        const oldest = pruneInstant(body.oldest, 'oldest');
        if (newest && oldest && newest > oldest) {
          throw new HttpError(400, 'the newer boundary cannot be after the older one');
        }
        const criteria = {
          roomId: room.id,
          newest,
          oldest,
          inclusive: optionalBoolean(body, 'inclusive'),
          userIds: pruneUserIds(body.userIds),
          filesOnly: optionalBoolean(body, 'filesOnly'),
        };

        if (preview) {
          const counts = previewPrune(db, criteria);
          json(res, 200, {
            roomId: room.id,
            count: criteria.filesOnly ? counts.messagesWithFiles : counts.messages,
            files: counts.files,
            preview: true,
          });
          return true;
        }

        const outcome = pruneMessages(db, criteria);
        unlinkStoredUploads(outcome.storedFiles);
        if (outcome.count > 0) {
          realtime.broadcast(room.id, {
            type: 'messages_pruned',
            roomId: room.id,
            count: outcome.count,
          });
          realtime.broadcastAll({ type: 'rooms_changed' });
        }
        if (outcome.files > 0) {
          realtime.broadcast(room.id, { type: 'files_changed', roomId: room.id });
        }
        json(res, 200, {
          roomId: room.id,
          count: outcome.count,
          files: outcome.files,
          preview: false,
        });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    const roomIconMatch = /^\/api\/rooms\/([^/]+)\/icon$/.exec(pathname);
    if (roomIconMatch) {
      const user = currentUser(req);
      const roomId = decodePart(roomIconMatch[1]);
      const room = getRoomById(db, roomId);
      if (!room) throw new HttpError(404, 'room not found');

      if (req.method === 'GET' || req.method === 'HEAD') {
        const member = isRoomMember(db, user.id, room.id);
        if (!member && (room.kind !== 'channel' || room.isPrivate)) {
          throw new HttpError(404, 'room icon not found');
        }
        const icon = getRoomIcon(db, room.id);
        if (!icon) throw new HttpError(404, 'room icon not found');
        const file = path.join(roomIconDir(), icon.file);
        if (!file.startsWith(`${roomIconDir()}${path.sep}`)) {
          throw new HttpError(404, 'room icon not found');
        }
        // Like avatars, a room icon URL carries ?v=<version> and is safe to cache
        // immutably; a new icon arrives under a new versioned URL.
        sendFile(req, res, file, {
          cacheControl: PRIVATE_IMMUTABLE_CACHE,
          headers: { 'Content-Type': icon.mime },
        });
        return true;
      }

      if (!canManageRoom(user, room)) {
        throw new HttpError(403, 'only the room creator or an admin can change the icon');
      }
      if (room.kind !== 'channel') {
        throw new HttpError(400, 'direct messages do not have a room icon');
      }

      if (req.method === 'POST') {
        const bytes = await readRawBody(req, config.maxRoomIconBytes);
        if (bytes.length === 0) throw new HttpError(400, 'the icon is empty');
        const sniffed = sniffImage(bytes);
        if (!sniffed) {
          throw new HttpError(415, 'room icons must be PNG, JPEG, WebP or GIF images');
        }
        if (
          (sniffed.width !== null && sniffed.width > 4096) ||
          (sniffed.height !== null && sniffed.height > 4096)
        ) {
          throw new HttpError(413, 'the icon dimensions are too large');
        }
        const stored = `${room.id}-${crypto.randomUUID()}.${sniffed.extension}`;
        const file = path.join(roomIconDir(), stored);
        const release = await fileMutationGate.acquireWrite();
        try {
          fs.mkdirSync(roomIconDir(), { recursive: true });
          fs.writeFileSync(file, bytes, { mode: 0o600 });
        } finally {
          release();
        }
        let previous: string | null = null;
        try {
          previous = setRoomIcon(db, room.id, {
            file: stored,
            mime: sniffed.mime,
            version: crypto.randomUUID(),
          });
        } catch (error) {
          fileMutationGate.deleteFile(file);
          throw error;
        }
        unlinkRoomIcon(previous);
        const updated = getRoomById(db, room.id);
        if (!updated) throw new HttpError(404, 'room not found');
        announceRoom(updated);
        json(res, 200, { room: updated, icon: roomUpdate(updated).iconUrl });
        return true;
      }

      if (req.method === 'DELETE') {
        const previous = clearRoomIcon(db, room.id);
        if (!previous) throw new HttpError(404, 'this room has no custom icon');
        unlinkRoomIcon(previous);
        const updated = getRoomById(db, room.id);
        if (!updated) throw new HttpError(404, 'room not found');
        announceRoom(updated);
        json(res, 200, { room: updated });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    const roomMatch = /^\/api\/rooms\/([^/]+)$/.exec(pathname);
    if (roomMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const user = currentUser(req);
      const room = getRoomById(db, decodePart(roomMatch[1]));
      if (!room) throw new HttpError(404, 'room not found');
      if (!canManageRoom(user, room)) {
        throw new HttpError(403, 'only the room creator or an admin can change this channel');
      }
      if (room.kind !== 'channel') {
        throw new HttpError(400, 'direct messages cannot be edited here');
      }

      if (req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const displayName = optionalString(body, 'displayName', { max: 80 });
        const topic = optionalString(body, 'topic', { max: 500 });
        if (displayName === null) throw new HttpError(400, 'displayName cannot be empty');
        let isPrivate: boolean | undefined;
        if (body.isPrivate !== undefined) {
          if (typeof body.isPrivate !== 'boolean') {
            throw new HttpError(400, 'isPrivate must be true or false');
          }
          isPrivate = body.isPrivate;
        }
        let memberIds: string[] | undefined;
        if (body.memberIds !== undefined) {
          if (!Array.isArray(body.memberIds) || body.memberIds.some((id) => typeof id !== 'string')) {
            throw new HttpError(400, 'memberIds must be an array of user ids');
          }
          // A deleted owner is a tombstone: it cannot be re-added as a member, so drop a
          // stale client's owner id instead of rejecting the whole save.
          const liveOwner = getPublicUser(db, room.createdBy);
          memberIds = [...new Set(body.memberIds as string[])].filter(
            (id) => id !== room.createdBy || Boolean(liveOwner),
          );
          for (const memberId of memberIds) {
            if (!getPublicUser(db, memberId)) throw new HttpError(400, 'unknown member id');
          }
          if (memberIds.length === 0) {
            throw new HttpError(400, 'a private channel needs at least one allowed person');
          }
          if (liveOwner && !memberIds.includes(room.createdBy)) {
            throw new HttpError(400, 'the channel owner must stay in the allowlist');
          }
        }
        if (displayName === undefined && topic === undefined && isPrivate === undefined && memberIds === undefined) {
          throw new HttpError(400, 'displayName, topic, isPrivate or memberIds is required');
        }
        const targetPrivate = isPrivate ?? room.isPrivate;
        if (targetPrivate && memberIds === undefined && countRoomMembers(db, room.id) === 0) {
          throw new HttpError(400, 'a private channel needs at least one allowed person');
        }

        updateRoom(db, room.id, { displayName: displayName ?? undefined, topic, isPrivate });
        if (memberIds !== undefined) {
          setRoomMembers(db, room.id, memberIds);
          broadcastReadPoint(room.id);
        }
        const updated = getRoomById(db, room.id);
        if (!updated) throw new HttpError(404, 'room not found');
        realtime.restrictRoom(
          updated.id,
          updated.isPrivate ? new Set(listRoomMembers(db, updated.id).map((member) => member.id)) : null,
        );
        announceRoom(updated);
        if (isPrivate !== undefined || memberIds !== undefined) {
          realtime.broadcastAll({ type: 'rooms_changed' });
        }
        json(res, 200, {
          room: getRoomForUser(db, user.id, updated.id) ?? updated,
          canEdit: true,
          members: listRoomMembers(db, updated.id),
        });
        return true;
      }

      const icon = getRoomIcon(db, room.id);
      // `uploads` cascade with the room; collect the stored names before the rows vanish
      // so deleting a channel does not leave its attachment bytes orphaned on disk.
      const storedFiles = listRoomUploads(db, room.id).map((file) => file.storedName);
      deleteRoom(db, room.id);
      unlinkStoredUploads(storedFiles);
      unlinkRoomIcon(icon?.file ?? null);
      const event = { type: 'room_deleted' as const, roomId: room.id };
      if (room.isPrivate) realtime.broadcast(room.id, event);
      else realtime.broadcastAll(event);
      json(res, 200, { ok: true });
      return true;
    }

    const roomAiMatch = /^\/api\/rooms\/([^/]+)\/ai$/.exec(pathname);
    if (roomAiMatch) {
      const user = currentUser(req);
      const roomId = roomAiMatch[1] ?? '';
      // The admin Rooms list opens this surface for channels the administrator does not
      // belong to, just as Room info already does. A DM's AI state stays private to its
      // participants; the admin fallback is limited to channels.
      let room = getRoomForUser(db, user.id, roomId);
      if (!room && user.role === 'admin') {
        const fallback = getRoomById(db, roomId);
        if (fallback?.kind === 'channel') room = fallback;
      }
      if (!room) throw new HttpError(404, 'room not found');
      const owner = db.prepare('SELECT created_by FROM rooms WHERE id = ?').get(room.id) as
        | { created_by: string }
        | undefined;
      const canEdit = user.role === 'admin' || owner?.created_by === user.id;
      if (req.method === 'GET') {
        // Same rule as the room info modal: the member list is not for plain members.
        const members = canEdit
          ? listRoomMembers(db, room.id).map((member) => ({
              username: member.username,
              displayName: member.displayName,
            }))
          : [];
        json(res, 200, {
          state: getRoomAiState(db, room.id),
          defaults: roomAiDefaults(db),
          canEdit,
          members,
          agent: resolveAiAgentIdentity(db),
        });
        return true;
      }
      if (!canEdit) throw new HttpError(403, 'only the room creator or an admin can change this');
      if (req.method === 'DELETE') {
        resetRoomAiState(db, room.id);
        json(res, 200, {
          state: getRoomAiState(db, room.id),
          defaults: roomAiDefaults(db),
          canEdit,
          agent: resolveAiAgentIdentity(db),
        });
        return true;
      }
      if (req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (Array.isArray(body.allowed)) {
          const members = new Set(listRoomMembers(db, room.id).map((member) => member.username.toLowerCase()));
          for (const name of body.allowed) {
            if (typeof name !== 'string' || !members.has(name.replace(/^@/, '').toLowerCase())) {
              throw new HttpError(400, `not a room member: ${String(name)}`);
            }
          }
        }
        const saved = saveRoomAiState(db, room.id, body, user.id);
        if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
        json(res, 200, {
          state: saved.state,
          defaults: roomAiDefaults(db),
          canEdit,
          agent: resolveAiAgentIdentity(db),
        });
        return true;
      }
    }

    const readMatch = /^\/api\/rooms\/([^/]+)\/read$/.exec(pathname);
    if (readMatch && req.method === 'POST') {
      const user = currentUser(req);
      const roomId = decodePart(readMatch[1]);
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      const previousReadAt = roomMemberReadAt(db, room.id, user.id);
      const readAt = nowIso();
      markRoomRead(db, room.id, user.id, readAt);
      recordReadReceipts(db, {
        roomId: room.id,
        userId: user.id,
        fromExclusive: previousReadAt,
        toInclusive: readAt,
        readAt,
      });
      // Opening a room clears its notifications too, so the delivery log stays consistent
      // with the sidebar's unread badge about what the person has already seen.
      markRoomNotificationsRead(db, room.id, user.id);
      broadcastReadPoint(room.id);
      json(res, 200, {
        unreadCount: 0,
        notificationUnread: countUnreadNotifications(db, user.id),
        lastReadAt: readAt,
      });
      return true;
    }

    const notificationsMatch = pathname === '/api/notifications';
    if (notificationsMatch) {
      const user = currentUser(req);
      if (req.method === 'GET') {
        json(res, 200, {
          settings: getNotificationSettings(db, user.id),
          sounds: SOUND_CATALOG,
          rooms: listRoomNotificationSettings(db, user.id),
          unreadCount: countUnreadNotifications(db, user.id),
          recent: listRecentNotifications(db, user.id),
        });
        return true;
      }
      if (req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const saved = saveNotificationSettings(db, user.id, body, user.id);
        if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
        json(res, 200, { settings: saved.settings });
        return true;
      }
      throw new HttpError(405, 'method not allowed');
    }

    if (pathname === '/api/notifications/read' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      let ids: string[] = [];
      if (body.ids !== undefined) {
        if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string')) {
          throw new HttpError(400, 'ids must be an array of strings');
        }
        ids = body.ids as string[];
      }
      markNotificationsRead(db, user.id, ids);
      json(res, 200, { unreadCount: countUnreadNotifications(db, user.id) });
      return true;
    }

    const roomNotificationsMatch = /^\/api\/rooms\/([^/]+)\/notifications$/.exec(pathname);
    if (roomNotificationsMatch && req.method === 'PATCH') {
      const user = currentUser(req);
      const roomId = decodePart(roomNotificationsMatch[1]);
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      if (!isRoomMember(db, user.id, room.id)) throw new HttpError(404, 'room not found');
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const saved = setRoomNotificationLevel(db, room.id, user.id, body.level);
      if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
      json(res, 200, { level: saved.level });
      return true;
    }

    const favoriteMatch = /^\/api\/rooms\/([^/]+)\/favorite$/.exec(pathname);
    if (favoriteMatch && req.method === 'POST') {
      const user = currentUser(req);
      const roomId = decodePart(favoriteMatch[1]);
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      if (typeof body.favorite !== 'boolean') {
        throw new HttpError(400, 'favorite must be true or false');
      }
      setRoomFavorite(db, room.id, user.id, body.favorite);
      const updated = getRoomForUser(db, user.id, room.id);
      // Favorites are per user, so only that user's other clients need to refetch.
      realtime.broadcastToUser(user.id, { type: 'rooms_changed' });
      json(res, 200, { room: updated });
      return true;
    }

    const messagesMatch = /^\/api\/rooms\/([^/]+)\/messages$/.exec(pathname);
    if (messagesMatch) {
      const user = currentUser(req);
      const roomId = decodePart(messagesMatch[1]);
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');

      if (req.method === 'GET') {
        const requested = Number(url.searchParams.get('limit') ?? 50);
        const limit = Number.isFinite(requested)
          ? Math.min(Math.max(Math.trunc(requested), 1), 200)
          : 50;
        const before = url.searchParams.get('before') ?? undefined;
        const page = listMessages(db, room.id, limit, before);
        json(res, 200, { room, messages: page.messages, hasMore: page.hasMore });
        return true;
      }

      if (req.method === 'POST') {
        const body = (await readJson(req, config.maxBodyBytes)) as
          | { body?: unknown; uploadId?: unknown; uploadIds?: unknown }
          | undefined;
        let uploadIds: string[] = [];
        if (body?.uploadIds !== undefined) {
          if (!Array.isArray(body.uploadIds) || body.uploadIds.some((id) => typeof id !== 'string')) {
            throw new HttpError(400, 'uploadIds must be an array of file ids');
          }
          const rawIds = body.uploadIds as string[];
          if (rawIds.some((id) => id.length === 0)) {
            throw new HttpError(400, 'uploadIds must be an array of file ids');
          }
          if (rawIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
            throw new HttpError(
              400,
              `a message can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} files`,
            );
          }
          if (new Set(rawIds).size !== rawIds.length) {
            throw new HttpError(400, 'uploadIds must be unique');
          }
          uploadIds = rawIds;
        } else if (typeof body?.uploadId === 'string' && body.uploadId.length > 0) {
          uploadIds = [body.uploadId];
        }
        let text = typeof body?.body === 'string' ? body.body.trim() : '';
        const uploads = uploadIds.map((uploadId) => {
          const upload = getUploadForUser(db, user.id, uploadId);
          if (!upload || upload.roomId !== room.id) throw new HttpError(400, 'unknown upload');
          if (isUploadAttached(db, uploadId)) throw new HttpError(400, 'upload already attached');
          return upload;
        });
        if (!text && uploads[0]) text = uploads[0].filename;
        if (!text) throw new HttpError(400, 'message body is required');
        if (text.length > config.maxMessageLength) {
          throw new HttpError(413, `message body exceeds ${config.maxMessageLength} characters`);
        }
        // Human posts are capped per user. Server and AI replies use the store directly,
        // so they never consume or hit this bucket.
        const messageKey = `message:${user.id}`;
        assertAttemptAllowed(messageLimiter, messageKey);
        messageLimiter.failure(messageKey);
        if (mentionsAiBotByUsername(text)) await ensureAiBot(db);
        const message = insertMessage(db, {
          roomId: room.id,
          userId: user.id,
          body: text,
          uploadIds,
        });
        // Synchronous and cheap: a handful of indexed reads plus one insert per eligible
        // recipient, so it runs before the response rather than in a background task.
        postMessage(room, message);
        json(res, 201, { message });
        void maybeAnswer(
          db,
          runtimeAiConfig(db, config.ai),
          room,
          message,
          (reply) => {
            postMessage(room, reply);
          },
          typing,
          options.visionFetch,
        ).catch((error: unknown) => {
          console.error('AI mention reply failed', error instanceof Error ? error.message : error);
        });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    const roomFilesMatch = /^\/api\/rooms\/([^/]+)\/files$/.exec(pathname);
    if (roomFilesMatch) {
      const user = currentUser(req);
      const roomId = decodePart(roomFilesMatch[1]);
      const room =
        getRoomForUser(db, user.id, roomId) ??
        (user.role === 'admin' ? getRoomById(db, roomId) : undefined);
      if (!room) throw new HttpError(404, 'room not found');
      // A DM has no channel owner: only the uploader (or an admin) may delete there.
      const canManageAll =
        user.role === 'admin' || (room.kind === 'channel' && room.createdBy === user.id);
      const canDeleteFile = (file: { userId: string }): boolean =>
        canManageAll || file.userId === user.id;

      if (req.method === 'GET') {
        cleanupExpiredPendingUploads();
        // Abandoned uploads stay usable by their uploader until the composer posts them,
        // but they are not channel files and do not count toward channel bytes.
        const files = listRoomUploads(db, room.id).filter((file) => file.messageId !== null);
        const channelFiles: ChannelFile[] = files.map((file) => ({
          id: file.id,
          filename: file.filename,
          mime: file.mime,
          size: file.size,
          createdAt: file.createdAt,
          url: `/uploads/${file.id}`,
          messageId: file.messageId,
          author: file.author,
          canDelete: canDeleteFile(file),
        }));
        const surface: ChannelFilesSurface = {
          room: {
            id: room.id,
            displayName: room.displayName,
            kind: room.kind,
          },
          files: channelFiles,
          canManageAll,
          disk: uploadsDiskUsage(),
          channelBytes: files.reduce((sum, file) => sum + file.size, 0),
        };
        json(res, 200, surface);
        return true;
      }

      if (req.method === 'DELETE') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const rawIds = body.ids;
        if (!Array.isArray(rawIds) || rawIds.length === 0) {
          throw new HttpError(400, 'ids must be a non-empty array of file ids');
        }
        if (rawIds.length > 200) {
          throw new HttpError(400, 'at most 200 files can be deleted in one batch');
        }
        if (rawIds.some((id) => typeof id !== 'string')) {
          throw new HttpError(400, 'ids must be an array of file ids');
        }
        const ids = [...new Set(rawIds as string[])];
        if (ids.some((id) => id.length === 0 || id.length > 100)) {
          throw new HttpError(400, 'ids must be an array of file ids');
        }
        // All-or-nothing: a stale tab cannot half-apply a batch, and an id from another
        // channel never leaks into this room's delete.
        const files = getRoomUploads(db, room.id, ids);
        if (files.length !== ids.length) {
          throw new HttpError(404, 'one or more files no longer exist');
        }
        if (files.some((file) => !canDeleteFile(file))) {
          throw new HttpError(403, 'you can only delete files you uploaded');
        }
        const deleted = deleteRoomUploads(db, room.id, ids);
        unlinkStoredUploads(deleted.map((file) => file.storedName));
        const messageIds = [
          ...new Set(
            deleted
              .map((file) => file.messageId)
              .filter((id): id is string => Boolean(id)),
          ),
        ];
        for (const messageId of messageIds) {
          const message = getMessage(db, messageId);
          if (message) realtime.broadcast(room.id, { type: 'message_updated', message });
        }
        realtime.broadcast(room.id, { type: 'files_changed', roomId: room.id });
        json(res, 200, { deleted: deleted.length, messageIds });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    const uploadMatch = /^\/api\/rooms\/([^/]+)\/uploads$/.exec(pathname);
    if (uploadMatch && req.method === 'POST') {
      const user = currentUser(req);
      const roomId = decodePart(uploadMatch[1]);
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      cleanupExpiredPendingUploads();
      const rawFilename = req.headers['x-file-name'];
      if (typeof rawFilename !== 'string' || rawFilename.length === 0) {
        throw new HttpError(400, 'x-file-name is required');
      }
      let filename = cleanFilename(rawFilename);
      const rawMime = req.headers['content-type'];
      let mime =
        typeof rawMime === 'string' && rawMime.length > 0
          ? rawMime.split(';')[0]!.trim().slice(0, 120)
          : 'application/octet-stream';
      const mediaSettings = getChatMediaSettings(db, config.maxUploadBytes);
      const category = mediaCategory(mime, filename);
      const allowed = mediaAllowed(mediaSettings, category);
      // Upload acceptance and inline rendering are separate policies. The workspace
      // upload limit is already bounded by the operator ceiling; the embed threshold
      // never changes which files are accepted.
      let bytes = await readRawBody(req, mediaSettings.maxUploadBytes);
      if (bytes.length === 0) throw new HttpError(400, 'upload is empty');
      if (!allowed) {
        throw new HttpError(415, `${mediaCategoryLabel(category)} are not allowed in chat`);
      }
      if (mediaSettings.optimizeImages && category === 'image') {
        const requestedOrigin = req.headers['x-image-origin'];
        const optimized = await optimizeImage(bytes, {
          origin: requestedOrigin === 'camera' ? 'camera' : 'upload',
        });
        if (optimized) {
          bytes = optimized.bytes;
          mime = optimized.mime;
          filename = withFileExtension(filename, optimized.extension);
        }
      }
      const storedName = `${crypto.randomUUID()}${fileExtension(filename)}`;
      const release = await fileMutationGate.acquireWrite();
      try {
        fs.writeFileSync(path.join(config.uploadsDir, storedName), bytes, { mode: 0o600 });
      } finally {
        release();
      }
      const upload = createUpload(db, {
        roomId: room.id,
        userId: user.id,
        filename,
        mime,
        size: bytes.length,
        storedName,
      });
      // An open Files modal in another tab should see the upload even before it is posted.
      realtime.broadcast(room.id, { type: 'files_changed', roomId: room.id });
      json(res, 201, { upload });
      return true;
    }

    const messageReceiptsMatch = /^\/api\/messages\/([^/]+)\/read-receipts$/.exec(pathname);
    if (messageReceiptsMatch && req.method === 'GET') {
      const user = currentUser(req);
      const messageId = decodePart(messageReceiptsMatch[1]);
      const row = db
        .prepare('SELECT room_id AS roomId, deleted_at AS deletedAt FROM messages WHERE id = ?')
        .get(messageId) as { roomId: string; deletedAt: string | null } | undefined;
      if (!row || row.deletedAt) throw new HttpError(404, 'message not found');
      if (!getRoomForUser(db, user.id, row.roomId)) throw new HttpError(404, 'room not found');
      json(res, 200, { receipts: listMessageReadReceipts(db, messageId) });
      return true;
    }

    const attachmentMatch = /^\/api\/messages\/([^/]+)\/attachment$/.exec(pathname);
    if (attachmentMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const messageId = decodePart(attachmentMatch[1]);
      const message = detachMessageUpload(db, messageId, user.id, user.role === 'admin');
      if (!message) throw new HttpError(404, 'message or attachment not found');
      realtime.broadcast(message.roomId, { type: 'message_updated', message });
      realtime.broadcast(message.roomId, { type: 'files_changed', roomId: message.roomId });
      json(res, 200, { message });
      return true;
    }

    const messageMatch = /^\/api\/messages\/([^/]+)$/.exec(pathname);
    if (messageMatch) {
      const user = currentUser(req);
      const messageId = decodePart(messageMatch[1]);
      const existing = getMessage(db, messageId);
      if (!existing) throw new HttpError(404, 'message not found');

      if (req.method === 'PATCH') {
        const body = (await readJson(req, config.maxBodyBytes)) as { body?: unknown } | undefined;
        const text = typeof body?.body === 'string' ? body.body.trim() : '';
        if (!text) throw new HttpError(400, 'message body is required');
        if (text.length > config.maxMessageLength) {
          throw new HttpError(413, `message body exceeds ${config.maxMessageLength} characters`);
        }
        if (mentionsAiBotByUsername(text)) await ensureAiBot(db);
        const message = updateMessage(db, messageId, user.id, text, user.role === 'admin');
        if (!message) throw new HttpError(404, 'message not found');
        realtime.broadcast(existing.roomId, { type: 'message_updated', message });
        json(res, 200, { message });
        return true;
      }

      if (req.method === 'DELETE') {
        const outcome = softDeleteMessage(db, messageId, user.id, user.role === 'admin');
        if (outcome.changes === 0) throw new HttpError(404, 'message not found');
        unlinkStoredUploads(outcome.storedFiles);
        realtime.broadcast(existing.roomId, {
          type: 'message_deleted',
          messageId,
          roomId: existing.roomId,
        });
        if (outcome.storedFiles.length > 0) {
          realtime.broadcast(existing.roomId, {
            type: 'files_changed',
            roomId: existing.roomId,
          });
        }
        json(res, 200, { ok: true });
        return true;
      }

      throw new HttpError(405, 'method not allowed');
    }

    if (pathname === '/api/search' && req.method === 'GET') {
      const user = currentUser(req);
      const query = (url.searchParams.get('q') ?? '').trim();
      if (query.length < 2) throw new HttpError(400, 'search needs at least 2 characters');
      if (query.length > 100) throw new HttpError(400, 'search query is too long');
      const requested = Number(url.searchParams.get('limit') ?? 50);
      const limit = Number.isFinite(requested)
        ? Math.min(Math.max(Math.trunc(requested), 1), 100)
        : 50;
      json(res, 200, { hits: searchMessages(db, user.id, query, limit) });
      return true;
    }

    if (pathname === '/api/chat/media' && req.method === 'GET') {
      currentUser(req);
      json(res, 200, {
        settings: getChatMediaSettings(db, config.maxUploadBytes),
        maxUploadBytes: config.maxUploadBytes,
      });
      return true;
    }

    if (pathname === '/api/chat/emoji' && req.method === 'GET') {
      currentUser(req);
      json(res, 200, {
        display: getEmojiDisplaySize(db),
        presets: EMOJI_SIZE_PRESETS,
        limits: { min: EMOJI_DISPLAY_MIN, max: EMOJI_DISPLAY_MAX },
      });
      return true;
    }


    if (pathname === '/api/community-gallery/status' && req.method === 'GET') {
      const user = currentUser(req);
      json(res, 200, communityGalleryStatusFor(user));
      return true;
    }

    if (pathname === '/api/community-gallery' && req.method === 'GET') {
      const user = currentUser(req);
      if (!getCommunityGallerySettings(db).enabled) {
        throw new HttpError(403, 'the Community Gallery is turned off');
      }
      const status = communityGalleryStatusFor(user);
      const rawSort = url.searchParams.get('sort');
      let sort: CommunityGallerySort = status.sort;
      if (rawSort !== null) {
        if (!(COMMUNITY_GALLERY_SORTS as readonly string[]).includes(rawSort)) {
          throw new HttpError(400, 'sort must be shuffle, newest, oldest or popular');
        }
        sort = rawSort as CommunityGallerySort;
      }
      const marker = communityGalleryPublishedMarker(db);
      const listing: CommunityGalleryListing = {
        items: listPublishedCommunityGallery(db, marker, sort, user.id).map((row) =>
          communityGalleryCardFor(user, row),
        ),
        marker,
        status,
      };
      json(res, 200, listing);
      return true;
    }

    if (pathname === '/api/community-gallery/share' && req.method === 'POST') {
      const user = currentUser(req);
      const settings = getCommunityGallerySettings(db);
      if (!settings.enabled) throw new HttpError(403, 'the Community Gallery is turned off');
      if (user.role !== 'admin' && !settings.membersCanShare) {
        throw new HttpError(403, 'sharing to the Community Gallery is turned off for members');
      }
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const imageId = requiredString(body, 'imageId');
      const result = publishCommunityGalleryImage(db, user.id, imageId, settings.maxImages);
      if (result.kind === 'missing') throw new HttpError(404, 'image not found');
      if (result.kind === 'unsaved') {
        throw new HttpError(409, 'save the image to your private gallery before sharing it');
      }
      if (result.kind === 'blocked') {
        throw new HttpError(
          403,
          'an administrator removed this image from the Community Gallery; sharing stays blocked until an administrator allows it again',
        );
      }
      if (result.kind === 'full') {
        throw new HttpError(
          409,
          `the Community Gallery is full (${settings.maxImages} published images). Nothing was shared.`,
        );
      }
      broadcastCommunityGallery('items', settings);
      json(res, 200, {
        contributionId: result.contributionId,
        addedAt: result.addedAt,
        alreadyPublished: result.alreadyPublished,
        status: communityGalleryStatusFor(user),
      });
      return true;
    }

    if (pathname === '/api/community-gallery/preference' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const sort = body.sort;
      if (
        typeof sort !== 'string' ||
        !(COMMUNITY_GALLERY_SORTS as readonly string[]).includes(sort)
      ) {
        throw new HttpError(400, 'sort must be shuffle, newest, oldest or popular');
      }
      saveCommunityGallerySortPreference(db, user.id, sort as CommunityGallerySort);
      broadcastCommunityGalleryToUser(user.id, 'preference');
      json(res, 200, { status: communityGalleryStatusFor(user) });
      return true;
    }

    if (pathname === '/api/community-gallery/seen' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const marker = body.marker;
      if (
        typeof marker !== 'number' ||
        !Number.isInteger(marker) ||
        marker < 0 ||
        marker > Number.MAX_SAFE_INTEGER
      ) {
        throw new HttpError(400, 'marker must be a non-negative whole number from a listing');
      }
      const seenMarker = markCommunityGallerySeen(db, user.id, marker);
      broadcastCommunityGalleryToUser(user.id, 'seen');
      json(res, 200, {
        marker: seenMarker,
        hasNew: communityGalleryHasNew(db, user.id),
      });
      return true;
    }

    const communityItemVoteMatch =
      /^\/api\/community-gallery\/items\/([^/]+)\/vote$/.exec(pathname);
    if (
      communityItemVoteMatch &&
      (req.method === 'POST' || req.method === 'DELETE')
    ) {
      const user = currentUser(req);
      if (!getCommunityGallerySettings(db).enabled) {
        throw new HttpError(403, 'the Community Gallery is turned off');
      }
      const contributionId = decodePart(communityItemVoteMatch[1]);
      let value: CommunityGalleryVote | null = null;
      if (req.method !== 'DELETE') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const parsed = parseCommunityVoteValue(body.value);
        if (!parsed.ok) throw new HttpError(400, 'vote must be up, down or null');
        value = parsed.value;
      }
      const result = setCommunityGalleryVote(db, user.id, contributionId, value);
      if (result.kind === 'missing' || result.kind === 'unpublished') {
        throw new HttpError(404, 'image not found');
      }
      if (result.changed) broadcastCommunityGallery('votes');
      json(res, 200, communityVoteResponse(result.contributionId, result.votes));
      return true;
    }

    const communityContentMatch =
      /^\/api\/community-gallery\/items\/([^/]+)\/(content|download)$/.exec(pathname);
    if (
      communityContentMatch &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      currentUser(req);
      if (!getCommunityGallerySettings(db).enabled) {
        throw new HttpError(403, 'the Community Gallery is turned off');
      }
      const reference = getPublishedCommunityContribution(
        db,
        decodePart(communityContentMatch[1]),
      );
      if (!reference) throw new HttpError(404, 'image not found');
      sendCommunityGalleryImage(
        req,
        res,
        reference,
        communityContentMatch[2] === 'download',
      );
      return true;
    }

    const communityPermanentMatch =
      /^\/api\/community-gallery\/items\/([^/]+)\/permanent$/.exec(pathname);
    if (communityPermanentMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const id = decodePart(communityPermanentMatch[1]);
      const reference = getCommunityContributionReference(db, id);
      if (!reference) {
        // Already gone: the owner's intent is satisfied and the page can refresh cleanly.
        json(res, 200, { ok: true, id });
        return true;
      }
      if (reference.user_id !== user.id) throw new HttpError(404, 'contribution not found');
      const deleted = deletePlaygroundImageAndAnnounce(user.id, reference.image_id);
      json(res, 200, {
        ok: true,
        id,
        fileRemoved: Boolean(deleted),
      });
      return true;
    }

    const communityOwnerRemoveMatch = /^\/api\/community-gallery\/items\/([^/]+)$/.exec(pathname);
    if (communityOwnerRemoveMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const id = decodePart(communityOwnerRemoveMatch[1]);
      const result = unpublishCommunityGalleryItem(db, user.id, id);
      if (result.kind === 'forbidden') throw new HttpError(404, 'contribution not found');
      if (result.kind === 'unpublished') broadcastCommunityGallery('items');
      json(res, 200, {
        ok: true,
        id,
        removed: result.kind === 'unpublished',
        blocked: result.kind === 'blocked',
      });
      return true;
    }

    if (pathname === '/api/image-playground' && req.method === 'GET') {
      const user = currentUser(req);
      cleanupImagePlaygroundPreviews();
      const settings = getImagePlaygroundSettings(db, config.image);
      const reason = generationUnavailableReason(settings);
      const candidates = listRecentSavedPlaygroundImages(db, user.id, 30);
      const recent = playgroundImagesPayload(
        sampleRecentImages(candidates, 8, 30),
        user.id,
      );
      const resolved = resolveWorkflowProfile(db);
      let resources: Awaited<ReturnType<typeof resourcesWithin>>['value'] = null;
      let shape: Awaited<ReturnType<typeof shapesWithin>>['value'] = null;
      let listDetail = '';
      if (reason === null) {
        // Only cached reads here: the playground page must not wait on a slow ComfyUI.
        resources = peekResources(settings.comfyUrl);
        shape = peekShape(settings.comfyUrl, resolved.profile.checkpoint);
        if (!resources) {
          const read = await resourcesWithin(settings.comfyUrl, 1200);
          resources = read.value;
          listDetail = read.detail;
          shape = shape ?? (await shapesWithin(settings.comfyUrl, resolved.profile.checkpoint, 600)).value;
        }
      } else {
        listDetail = reason === 'disabled' ? 'image generation is turned off' : 'no image service is configured';
      }
      json(res, 200, {
        generationAvailable: reason === null,
        unavailableReason: reason,
        galleryMax: settings.galleryMax,
        galleryCount: countSavedPlaygroundImages(db, user.id),
        recent,
        workflow: resolved.settings,
        options: workflowOptions(resolved.settings, resources, shape, listDetail),
      });
      return true;
    }

    if (pathname === '/api/image-playground/gallery' && req.method === 'GET') {
      const user = currentUser(req);
      cleanupImagePlaygroundPreviews();
      const settings = getImagePlaygroundSettings(db, config.image);
      const images = playgroundImagesPayload(
        listSavedPlaygroundImages(db, user.id),
        user.id,
      );
      json(res, 200, {
        images,
        galleryMax: settings.galleryMax,
        galleryCount: images.length,
      });
      return true;
    }

    if (pathname === '/api/image-playground/generate' && req.method === 'POST') {
      const user = currentUser(req);
      if (activeImageGenerations.has(user.id)) {
        throw new HttpError(429, 'an image is already being generated for this account', {
          retryAfterSeconds: 5,
        });
      }
      activeImageGenerations.add(user.id);
      try {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const prompt = requiredString(body, 'prompt', { min: 1, max: 2000 });
        const settings = getImagePlaygroundSettings(db, config.image);
        const reason = generationUnavailableReason(settings);
        if (reason === 'disabled') {
          throw new HttpError(503, 'image generation is turned off (Admin → Image Playground)');
        }
        if (reason === 'not-configured') {
          throw new HttpError(503, 'the ComfyUI service URL is not configured');
        }
        const resolved = resolveWorkflowProfile(db);
        const resources = peekResources(settings.comfyUrl);
        const shape = peekShape(settings.comfyUrl, resolved.profile.checkpoint);
        const options = workflowOptions(resolved.settings, resources, shape);
        const stale = missingCheckpointProblem(resources, resolved.profile.checkpoint);
        if (stale) throw new HttpError(503, stale);
        const merged = applyWorkflowOverrides(resolved.settings, body.overrides, options);
        if (merged.errors.length > 0) throw new HttpError(400, merged.errors.join('; '));
        const workflow = merged.settings;
        let seed: number | undefined;
        if (body.seed !== undefined && body.seed !== null) {
          if (
            typeof body.seed !== 'number' ||
            !Number.isInteger(body.seed) ||
            body.seed < workflow.seedMin ||
            body.seed > workflow.seedMax
          ) {
            throw new HttpError(
              400,
              `seed must be a whole number from ${workflow.seedMin} to ${workflow.seedMax}`,
            );
          }
          seed = body.seed;
        }
        cleanupImagePlaygroundPreviews();
        const generated = await generateImage({
          baseUrl: settings.comfyUrl,
          prompt,
          seed,
          template: resolved.template,
          settings: workflow,
        });
        if (!getPublicUser(db, user.id)) {
          throw new HttpError(401, 'this account is no longer available');
        }
        const now = Date.now();
        const id = crypto.randomUUID();
        let storedName = `${id}.png`;
        let filename = `image-${generated.seed}.png`;
        let mime = 'image/png';
        let imageBytes = generated.bytes;
        let imageWidth = generated.width;
        let imageHeight = generated.height;
        const mediaSettings = getChatMediaSettings(db, config.maxUploadBytes);
        if (mediaSettings.optimizeImages) {
          const optimized = await optimizeImage(generated.bytes, { origin: 'generated' });
          if (optimized) {
            storedName = `${id}.${optimized.extension}`;
            filename = `image-${generated.seed}.${optimized.extension}`;
            mime = optimized.mime;
            imageBytes = optimized.bytes;
            imageWidth = optimized.width;
            imageHeight = optimized.height;
          }
        }
        const file = imagePlaygroundFile(storedName);
        const release = await fileMutationGate.acquireWrite();
        try {
          fs.writeFileSync(file, imageBytes, { mode: 0o600 });
        } finally {
          release();
        }
        try {
          createPlaygroundImage(db, {
            id,
            userId: user.id,
            prompt: generated.prompt,
            seed: generated.seed,
            storedName,
            filename,
            mime,
            fileSize: imageBytes.length,
            width: imageWidth,
            height: imageHeight,
            workflowName: workflow.name,
            workflowLabel: workflow.label,
            modelName: workflow.modelName,
            generationSettings: JSON.stringify(workflow),
            createdAt: new Date(now).toISOString(),
            expiresAt: new Date(now + IMAGE_PREVIEW_TTL_MS).toISOString(),
          });
        } catch (error) {
          unlinkImagePlaygroundFiles([storedName]);
          throw error;
        }
        const row = getPlaygroundImageForUser(db, user.id, id);
        if (!row) throw new Error('the generated image could not be read back');
        unlinkImagePlaygroundFiles(pruneUnsavedPlaygroundImages(db, user.id, id));
        json(res, 201, { image: playgroundImagePayload(row), settings: workflow });
        return true;
      } catch (error) {
        if (error instanceof ImageGenerationError) {
          if (error.modelMissing) {
            invalidateComfyResources(getImagePlaygroundSettings(db, config.image).comfyUrl);
          }
          throw new HttpError(error.timedOut ? 504 : 502, error.message.slice(0, 300));
        }
        throw error;
      } finally {
        activeImageGenerations.delete(user.id);
      }
    }

    const playgroundImageMatch =
      /^\/api\/image-playground\/images\/([^/]+)\/(content|save)$/.exec(pathname);
    if (
      playgroundImageMatch &&
      playgroundImageMatch[2] === 'content' &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      const user = currentUser(req);
      const row = getPlaygroundImageForUser(db, user.id, decodePart(playgroundImageMatch[1]));
      if (!row) throw new HttpError(404, 'image not found');
      if (isPlaygroundImageExpired(row)) {
        const removed = deletePlaygroundImageForUser(db, user.id, row.id);
        if (removed) unlinkImagePlaygroundFiles([row.stored_name]);
        throw new HttpError(410, 'this image preview has expired');
      }
      const disposition = url.searchParams.get('download') === '1' ? 'attachment' : 'inline';
      sendFile(req, res, imagePlaygroundFile(row.stored_name), {
        cacheControl: PRIVATE_REVALIDATE_CACHE,
        headers: {
          'Content-Type': row.mime,
          'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        },
      });
      return true;
    }

    if (playgroundImageMatch && playgroundImageMatch[2] === 'save' && req.method === 'POST') {
      const user = currentUser(req);
      const id = decodePart(playgroundImageMatch[1]);
      const settings = getImagePlaygroundSettings(db, config.image);
      const pruneOldest = url.searchParams.get('pruneOldest') === '1';
      const expectedPruneCountRaw = url.searchParams.get('pruneCount');
      const expectedPruneCount =
        expectedPruneCountRaw && /^\d+$/.test(expectedPruneCountRaw)
          ? Number(expectedPruneCountRaw)
          : undefined;
      const expectedOldestId = url.searchParams.get('oldestId') || undefined;
      const contributionsBefore = countContributionsForUser(db, user.id);
      const result = savePlaygroundImage(db, user.id, id, settings.galleryMax, undefined, {
        pruneOldest,
        expectedPruneCount,
        expectedOldestId,
      });
      if (result.kind === 'missing') throw new HttpError(404, 'image not found');
      if (result.kind === 'expired') {
        const removed = deletePlaygroundImageForUser(db, user.id, id);
        if (removed) unlinkImagePlaygroundFiles([removed.stored_name]);
        throw new HttpError(410, 'this image preview has expired; generate it again to save it');
      }
      if (result.kind === 'disabled') {
        throw new HttpError(
          409,
          'saving is disabled by the administrator (gallery limit 0)',
          { code: 'gallery_save_disabled' },
        );
      }
      if (result.kind === 'full') {
        const galleryCount = countSavedPlaygroundImages(db, user.id);
        const pruneCount = result.pruneCount;
        const message =
          pruneCount === 1
            ? `your gallery is full (${settings.galleryMax} images); confirm to remove your oldest saved image and save this one`
            : `your gallery is over the limit (${galleryCount} saved, limit ${settings.galleryMax}); confirm to remove the ${pruneCount} oldest saved images and save this one`;
        throw new HttpError(409, message, {
          code: 'gallery_full',
          details: {
            galleryMax: settings.galleryMax,
            galleryCount,
            pruneCount,
            oldest: result.oldest ? playgroundImagePayload(result.oldest) : null,
          },
        });
      }
      if (result.pruned.length > 0) {
        unlinkImagePlaygroundFiles(result.pruned.map((item) => item.stored_name));
        if (countContributionsForUser(db, user.id) < contributionsBefore) {
          broadcastCommunityGallery('items');
        }
      }
      json(res, 200, {
        image: playgroundImagePayload(result.image.row),
        alreadySaved: result.image.alreadySaved,
        prunedCount: result.pruned.length,
      });
      return true;
    }

    const playgroundDeleteMatch = /^\/api\/image-playground\/images\/([^/]+)$/.exec(pathname);
    if (playgroundDeleteMatch && req.method === 'DELETE') {
      const user = currentUser(req);
      const deleted = deletePlaygroundImageAndAnnounce(
        user.id,
        decodePart(playgroundDeleteMatch[1]),
      );
      if (!deleted) throw new HttpError(404, 'image not found');
      json(res, 200, {
        ok: true,
        id: deleted.row.id,
        communityGalleryRemoved: deleted.hadContribution,
      });
      return true;
    }

    if (pathname === '/api/ai/clear' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const roomId = requiredString(body, 'roomId');
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      const result = clearRoomAiContext(db, room.id);
      json(res, 200, {
        removed: result.summaryRemoved,
        messagesForgotten: result.messagesForgotten,
        clearedAt: result.clearedAt,
        message: clearContextMessage(result),
      });
      return true;
    }

    if (pathname === '/api/ai/status' && req.method === 'GET') {
      const user = currentUser(req);
      const ai = runtimeAiConfig(db, config.ai);
      const status = await probeAiStatus(ai);
      status.enabled = ai.enabled;
      if (user.role === 'admin') {
        json(res, 200, { status });
        return true;
      }
      // Members get the useful status without internal hosts or the raw model list.
      const engine = { reachable: status.engine.reachable };
      json(res, 200, {
        status: {
          enabled: status.enabled,
          model: status.model,
          searchConfigured: status.searchConfigured,
          searchEnabled: status.searchEnabled,
          engine,
        },
      });
      return true;
    }

    if (pathname === '/api/ai/ask' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const roomId = requiredString(body, 'roomId');
      const prompt = requiredString(body, 'prompt', { min: 1, max: 4000 });
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      const ai = runtimeAiConfig(db, config.ai);
      if (!ai.enabled) {
        throw new HttpError(503, 'Inumio Intelligence is switched off (AI_Enabled is false)');
      }
      if (roomAiDisabled(db, room.id)) {
        throw new HttpError(403, 'this room switched its own AI off');
      }
      const aiState = getRoomAiState(db, room.id);
      const overrides = roomEngineOverrides(db, room.id, getAiSettingOverrides(db));
      const reader = settingsReader(overrides);
      const userLimit = await reader.getInt('AI_Rate_Limit_Per_Min');
      const roomLimit = await reader.getInt('AI_Rate_Limit_Per_Room_Per_Min');
      if (!allowRate(user.id, room.id, userLimit, roomLimit)) {
        throw new HttpError(429, 'the AI rate limit for this user or room is reached');
      }
      const replyMax = await reader.getInt('AI_Reply_Max_Chars');
      const bot = await ensureAiBot(db);
      const botAlias = (await reader.getString('AI_Bot_Alias')).trim();
      const botAvatar = (await reader.getString('AI_Bot_Avatar_Url')).trim();
      const identityAliases = [
        await reader.getString('AI_Bot_Mention_Aliases'),
        botAlias,
        (await reader.getString('AI_Bot_Display_Name')).trim(),
      ]
        .filter(Boolean)
        .join(',');
      const replyNames = assistantReplyNames(bot, identityAliases);
      const userMessage = insertMessage(db, { roomId: room.id, userId: user.id, body: prompt });
      postMessage(room, userMessage);
      // Accepted: the room reads "the assistant is typing…" until the answer or the failure.
      // The lease renews every 5 s, so the 15 s indicator lapse cannot outrun an engine.
      const typingHandle = typing.begin(room.id, bot, 'agent');
      try {
        const history = listAiContextMessages(db, room.id, 100);
        const images = await visionImages(db, ai, history, await readVisionSettings(reader), {
          fetchTransport: options.visionFetch,
        });
        const messages: ChatMessage[] = [
          {
            role: 'system',
            content: assistantSystemPrompt(
              room.displayName,
              currentTimeText(await reader.getString('AI_Timezone')),
            ),
          },
          ...(await buildRoomContext(
            db,
            ai,
            room,
            bot,
            history,
            overrides,
            getModelOverride(db),
            images,
            identityAliases,
          )),
        ];
        let answer: { content: string; model: string };
        try {
          answer = searchAvailable(ai)
            ? await runSearchLoop(ai, messages, {
                overrides,
                roomTemp: aiState.temp,
                modelOverride: getModelOverride(db),
                maxResults: await reader.getInt('AI_Search_Max_Results'),
                loopCap: await reader.getInt('AI_Search_Tool_Max_Loops'),
                deadlineSeconds: await reader.getInt('AI_Request_Deadline_Seconds'),
              })
            : await askEngine(ai, messages, {
                overrides,
                roomTemp: aiState.temp,
                modelOverride: getModelOverride(db),
              });
        } catch (error) {
          const detail = error instanceof Error ? error.message : 'engine failed';
          throw new HttpError(502, detail.slice(0, 300));
        }
        const replies = [];
        for (const chunk of splitReply(stripSpeakerPrefix(answer.content, replyNames), replyMax)) {
          const reply = insertMessage(db, { roomId: room.id, userId: bot.id, body: chunk, alias: botAlias || null, avatarUrl: botAvatar || null });
          postMessage(room, reply);
          replies.push(reply);
        }
        json(res, 200, { model: answer.model, messages: [userMessage, ...replies] });
      } finally {
        typingHandle.end();
      }
      return true;
    }

    if (pathname === '/api/ai/search' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const roomId = requiredString(body, 'roomId');
      const prompt = requiredString(body, 'prompt', { min: 1, max: 4000 });
      const room = getRoomForUser(db, user.id, roomId);
      if (!room) throw new HttpError(404, 'room not found');
      const ai = runtimeAiConfig(db, config.ai);
      if (!ai.enabled) {
        throw new HttpError(503, 'Inumio Intelligence is switched off (AI_Enabled is false)');
      }
      if (!ai.searchEnabled) {
        throw new HttpError(503, 'web search is switched off (AI_Web_Search_Enabled is false)');
      }
      if (roomAiDisabled(db, room.id)) {
        throw new HttpError(403, 'this room switched its own AI off');
      }
      const aiState = getRoomAiState(db, room.id);
      const overrides = roomEngineOverrides(db, room.id, getAiSettingOverrides(db));
      const reader = settingsReader(overrides);
      const userLimit = await reader.getInt('AI_Rate_Limit_Per_Min');
      const roomLimit = await reader.getInt('AI_Rate_Limit_Per_Room_Per_Min');
      if (!allowRate(user.id, room.id, userLimit, roomLimit)) {
        throw new HttpError(429, 'the AI rate limit for this user or room is reached');
      }
      const replyMax = await reader.getInt('AI_Reply_Max_Chars');
      const bot = await ensureAiBot(db);
      const botAlias = (await reader.getString('AI_Bot_Alias')).trim();
      const botAvatar = (await reader.getString('AI_Bot_Avatar_Url')).trim();
      const identityAliases = [
        await reader.getString('AI_Bot_Mention_Aliases'),
        botAlias,
        (await reader.getString('AI_Bot_Display_Name')).trim(),
      ]
        .filter(Boolean)
        .join(',');
      const replyNames = assistantReplyNames(bot, identityAliases);
      const userMessage = insertMessage(db, { roomId: room.id, userId: user.id, body: prompt });
      postMessage(room, userMessage);
      const typingHandle = typing.begin(room.id, bot, 'agent');
      try {
        let searched;
        try {
          const maxResults = await reader.getInt('AI_Search_Max_Results');
          searched = await searchWeb(ai, prompt, maxResults);
        } catch (error) {
          const detail = error instanceof Error ? error.message : 'search failed';
          throw new HttpError(502, detail.slice(0, 300));
        }
        if (searched.results.length === 0) {
          throw new HttpError(502, 'the search provider returned no results');
        }
        const history = listAiContextMessages(db, room.id, 100);
        const images = await visionImages(db, ai, history, await readVisionSettings(reader), {
          fetchTransport: options.visionFetch,
        });
        const messages: ChatMessage[] = [
          {
            role: 'system',
            content: assistantSystemPrompt(
              room.displayName,
              currentTimeText(await reader.getString('AI_Timezone')),
              'Answer in Markdown, concisely, using the web results below. Cite the sources by URL.',
            ),
          },
          ...(await buildRoomContext(
            db,
            ai,
            room,
            bot,
            history,
            overrides,
            getModelOverride(db),
            images,
            identityAliases,
          )),
          { role: 'user', content: `Web results for the question:\n\n${searchContext(searched.results)}` },
        ];
        let answer;
        try {
          answer = await askEngine(ai, messages, {
            overrides,
            roomTemp: aiState.temp,
            modelOverride: getModelOverride(db),
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : 'engine failed';
          throw new HttpError(502, detail.slice(0, 300));
        }
        const text = `${stripSpeakerPrefix(answer.content, replyNames)}${sourceList(searched.results)}`;
        const replies = [];
        for (const chunk of splitReply(text, replyMax)) {
          const reply = insertMessage(db, { roomId: room.id, userId: bot.id, body: chunk, alias: botAlias || null, avatarUrl: botAvatar || null });
          postMessage(room, reply);
          replies.push(reply);
        }
        json(res, 200, {
          model: answer.model,
          provider: searched.provider,
          sources: searched.results.map((result) => ({ title: result.title, url: result.url })),
          messages: [userMessage, ...replies],
        });
      } finally {
        typingHandle.end();
      }
      return true;
    }

    if (pathname === '/api/users' && req.method === 'GET') {
      const user = currentUser(req);
      json(res, 200, { users: listUsers(db).filter((entry) => entry.id !== user.id) });
      return true;
    }

    if (pathname === '/api/dms' && req.method === 'POST') {
      const user = currentUser(req);
      const body = bodyRecord(await readJson(req, config.maxBodyBytes));
      const otherId = requiredString(body, 'userId');
      if (!getPublicUser(db, otherId)) throw new HttpError(404, 'user not found');
      try {
        const room = findOrCreateDm(db, user.id, otherId);
        // The other person's open windows have to learn that a conversation row now
        // belongs in their sidebar before the first message can reach them. Creating a
        // DM adds membership just like adding a channel member does, so announce it the
        // same way; otherwise the room stays invisible until an unrelated reconnect or
        // tab switch refetches the room list.
        const event = { type: 'rooms_changed' as const };
        realtime.broadcastToUser(user.id, event);
        realtime.broadcastToUser(otherId, event);
        json(res, 201, { room });
      } catch (error) {
        if (error instanceof Error && error.message.includes('yourself')) {
          throw new HttpError(400, error.message);
        }
        throw error;
      }
      return true;
    }

    if (pathname.startsWith('/api/admin/')) {
      const admin = currentAdmin(req);

      if (pathname === '/api/admin/community-gallery') {
        if (req.method === 'GET') {
          json(res, 200, communityGalleryAdminPayload());
          return true;
        }
        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          const saved = saveCommunityGallerySettings(db, body, admin.id);
          if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
          broadcastCommunityGallery('settings', saved.settings);
          json(res, 200, communityGalleryAdminPayload());
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      const adminCommunityContentMatch =
        /^\/api\/admin\/community-gallery\/items\/([^/]+)\/content$/.exec(pathname);
      if (
        adminCommunityContentMatch &&
        (req.method === 'GET' || req.method === 'HEAD')
      ) {
        const reference = getCommunityContributionForAdmin(
          db,
          decodePart(adminCommunityContentMatch[1]),
        );
        if (!reference) throw new HttpError(404, 'contribution not found');
        sendCommunityGalleryImage(req, res, reference, false);
        return true;
      }

      const adminCommunityBlockMatch =
        /^\/api\/admin\/community-gallery\/items\/([^/]+)\/block$/.exec(pathname);
      if (adminCommunityBlockMatch && req.method === 'POST') {
        const blocked = blockCommunityGalleryItem(
          db,
          admin.id,
          decodePart(adminCommunityBlockMatch[1]),
        );
        if (!blocked) throw new HttpError(404, 'contribution not found');
        broadcastCommunityGallery('items');
        json(res, 200, communityGalleryAdminPayload());
        return true;
      }

      const adminCommunityReleaseMatch =
        /^\/api\/admin\/community-gallery\/items\/([^/]+)\/release$/.exec(pathname);
      if (adminCommunityReleaseMatch && req.method === 'POST') {
        const result = releaseCommunityGalleryItem(
          db,
          decodePart(adminCommunityReleaseMatch[1]),
        );
        if (result === 'missing') throw new HttpError(404, 'contribution not found');
        broadcastCommunityGallery('items');
        json(res, 200, communityGalleryAdminPayload());
        return true;
      }

      if (pathname === '/api/admin/image-playground') {
        if (req.method === 'GET') {
          json(res, 200, await imagePlaygroundAdminPayload());
          return true;
        }
        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          const saved = saveImagePlaygroundSettings(db, body, admin.id, config.image);
          if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
          json(res, 200, await imagePlaygroundAdminPayload());
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      if (pathname === '/api/admin/image-playground/check' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (body.comfyUrl !== undefined && typeof body.comfyUrl !== 'string') {
          throw new HttpError(400, 'comfyUrl must be a string');
        }
        const settings = getImagePlaygroundSettings(db, config.image);
        const url = typeof body.comfyUrl === 'string' ? body.comfyUrl : settings.comfyUrl;
        json(res, 200, { check: await checkImageService(url) });
        return true;
      }

      /**
       * Re-read the model, VAE, sampler and scheduler lists now. A failure is reported in
       * the returned payload's resourcesStatus rather than as an empty list.
       */
      if (pathname === '/api/admin/image-playground/resources' && req.method === 'POST') {
        const settings = getImagePlaygroundSettings(db, config.image);
        if (!settings.comfyUrl) {
          throw new HttpError(503, 'the ComfyUI service URL is not configured');
        }
        await resourcesWithin(settings.comfyUrl, 12_000, { refresh: true });
        json(res, 200, await imagePlaygroundAdminPayload());
        return true;
      }

      /** Ask ComfyUI what shape one checkpoint file has, without generating anything. */
      if (pathname === '/api/admin/image-playground/inspect' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const checkpoint = typeof body.checkpoint === 'string' ? body.checkpoint.trim() : '';
        if (!checkpoint) throw new HttpError(400, 'checkpoint is required');
        const problem = modelNameProblem(checkpoint);
        if (problem) throw new HttpError(400, `the checkpoint name ${problem}`);
        const settings = getImagePlaygroundSettings(db, config.image);
        if (!settings.comfyUrl) {
          throw new HttpError(503, 'the ComfyUI service URL is not configured');
        }
        const read = await shapesWithin(settings.comfyUrl, checkpoint, 12_000, {
          refresh: body.refresh === true,
        });
        if (!read.value) {
          throw new HttpError(502, `The checkpoint shape could not be determined — ${read.detail}`);
        }
        const resources = peekResources(settings.comfyUrl);
        const limits = effectiveLimits(read.value.family, resources);
        json(res, 200, {
          shape: read.value,
          recommended: recommendFor(read.value, resources),
          limits,
          /** Presets for the checkpoint this read just described, so the picker follows it. */
          resolutions: resolutionPresets(
            { width: read.value.width, height: read.value.height },
            limits,
          ),
          /** A name the admin can accept or overrule; never applied without their Save. */
          suggestedLabel: suggestLabel(read.value.name),
        });
        return true;
      }

      /** Save the active workflow configuration. Nothing here is applied silently. */
      if (pathname === '/api/admin/image-playground/workflow' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const settings = getImagePlaygroundSettings(db, config.image);
        const resources = peekResources(settings.comfyUrl);
        const proposed =
          typeof body.checkpoint === 'string' && body.checkpoint.trim()
            ? body.checkpoint.trim()
            : resolveWorkflowProfile(db).profile.checkpoint;
        const saved = saveWorkflowProfile(db, body, admin.id, {
          resources,
          shape: peekShape(settings.comfyUrl, proposed),
        });
        if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
        const payload = await imagePlaygroundAdminPayload();
        json(res, 200, { ...payload, warnings: saved.warnings });
        return true;
      }

      /**
       * Run one generation with the saved configuration and store nothing. The result is
       * returned as data, not as an HTTP error, so the admin sees ComfyUI's own reason.
       */
      if (pathname === '/api/admin/image-playground/test' && req.method === 'POST') {
        if (activeImageTestGeneration) {
          throw new HttpError(409, 'a test generation is already running');
        }
        activeImageTestGeneration = true;
        try {
          const settings = getImagePlaygroundSettings(db, config.image);
          const reason = generationUnavailableReason(settings);
          if (reason === 'disabled') {
            throw new HttpError(503, 'image generation is turned off (Admin → Image Playground)');
          }
          if (reason === 'not-configured') {
            throw new HttpError(503, 'the ComfyUI service URL is not configured');
          }
          const resolved = resolveWorkflowProfile(db);
          const started = Date.now();
          try {
            const generated = await generateImage({
              baseUrl: settings.comfyUrl,
              prompt: 'a red apple on a wooden table, soft studio light',
              template: resolved.template,
              settings: resolved.settings,
            });
            json(res, 200, {
              test: {
                ok: true,
                ms: Date.now() - started,
                detail: `Generated ${generated.width} × ${generated.height} at seed ${generated.seed}.`,
                width: generated.width,
                height: generated.height,
              },
            });
          } catch (error) {
            if (error instanceof ImageWorkflowError) {
              // The saved configuration cannot build a graph: state that in the panel, in the
              // same shape as any other test result, instead of as an unexplained 500.
              json(res, 200, {
                test: { ok: false, ms: Date.now() - started, detail: error.message.slice(0, 400) },
              });
              return true;
            }
            if (!(error instanceof ImageGenerationError)) throw error;
            if (error.modelMissing) invalidateComfyResources(settings.comfyUrl);
            json(res, 200, {
              test: { ok: false, ms: Date.now() - started, detail: error.message.slice(0, 400) },
            });
          }
        } finally {
          activeImageTestGeneration = false;
        }
        return true;
      }

      if (pathname === '/api/admin/health' && req.method === 'GET') {
        json(res, 200, {
          ok: true,
          name: config.appName,
          version: config.version,
          instanceId,
          startedAt,
          pid: process.pid,
          restartMode: config.restartMode,
        });
        return true;
      }

      if (pathname === '/api/admin/timezone') {
        if (req.method === 'GET') {
          json(res, 200, { timezone: getAppTimezone(db), zones: IANA_TIMEZONES });
          return true;
        }
        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          if (typeof body.timezone !== 'string' || Object.keys(body).some((key) => key !== 'timezone')) {
            throw new HttpError(400, 'timezone must be an IANA timezone name');
          }
          const saved = saveAppTimezone(db, body.timezone, admin.id);
          if (saved.errors.length > 0 || !saved.timezone) {
            throw new HttpError(400, saved.errors.join('; ') || 'invalid timezone');
          }
          console.log(`admin ${admin.username} set the workspace timezone to ${saved.timezone}`);
          json(res, 200, { timezone: saved.timezone, zones: IANA_TIMEZONES });
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      if (pathname === '/api/admin/registrations' && req.method === 'GET') {
        json(res, 200, registrationAdminState(db));
        return true;
      }

      if (pathname === '/api/admin/registrations/settings' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (typeof body.enabled !== 'boolean' || Object.keys(body).some((key) => key !== 'enabled')) {
          throw new HttpError(400, 'enabled must be true or false');
        }
        saveRegistrationsEnabled(db, body.enabled, admin.id);
        console.log(
          `admin ${admin.username} ${body.enabled ? 'enabled' : 'disabled'} public registrations`,
        );
        broadcastRegistrations();
        json(res, 200, registrationAdminState(db));
        return true;
      }

      const registrationDecision = /^\/api\/admin\/registrations\/([^/]+)\/decision$/.exec(pathname);
      if (registrationDecision && req.method === 'POST') {
        const id = decodePart(registrationDecision[1]);
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          (body.decision !== 'approve' && body.decision !== 'decline') ||
          Object.keys(body).some((key) => key !== 'decision')
        ) {
          throw new HttpError(400, 'decision must be approve or decline');
        }
        try {
          if (body.decision === 'approve') {
            const user = approveRegistration(db, id, admin.id);
            console.log(`admin ${admin.username} approved registration ${id} as @${user.username}`);
          } else {
            declineRegistration(db, id, admin.id);
            console.log(`admin ${admin.username} declined registration ${id}`);
          }
        } catch (error) {
          throwRegistrationError(error);
        }
        broadcastRegistrations();
        json(res, 200, registrationAdminState(db));
        return true;
      }

      const registrationRelease = /^\/api\/admin\/registrations\/([^/]+)$/.exec(pathname);
      if (registrationRelease && req.method === 'DELETE') {
        const id = decodePart(registrationRelease[1]);
        let released: { username: string };
        try {
          released = releaseDeclinedRegistration(db, id);
        } catch (error) {
          throwRegistrationError(error);
        }
        console.log(
          `admin ${admin.username} released declined username @${released.username}`,
        );
        broadcastRegistrations();
        json(res, 200, registrationAdminState(db));
        return true;
      }

      if (pathname === '/api/admin/emoji' && req.method === 'GET') {
        json(res, 200, {
          emojis: listCustomEmoji(db).map(adminEmojiView),
          limits: emojiLimits(),
          count: countCustomEmoji(db),
        });
        return true;
      }

      if (pathname === '/api/admin/emoji' && req.method === 'POST') {
        const nameHeader = req.headers['x-inumio-emoji-name'];
        const name = normalizeEmojiName(
          Array.isArray(nameHeader) ? (nameHeader[0] ?? '') : (nameHeader ?? ''),
        );
        const aliases = checkedEmojiAliases(
          parseAliasHeader(req.headers['x-inumio-emoji-aliases']),
        );
        checkCustomEmojiVocabulary(name, aliases);
        const bytes = await readRawBody(req, config.maxCustomEmojiBytes);
        const image = sniffCustomEmoji(bytes);
        const file = await storeCustomEmojiFile(bytes, image.extension);
        let emoji: CustomEmoji;
        try {
          emoji = createCustomEmoji(db, {
            name,
            aliases,
            file,
            mime: image.mime,
            extension: image.extension,
            size: bytes.length,
            width: image.width,
            height: image.height,
            animated: image.animated,
            createdBy: admin.id,
          });
        } catch (error) {
          unlinkCustomEmojiFile(file);
          throwCustomEmojiError(error);
        }
        console.log(`admin ${admin.username} added custom emoji :${emoji.name}:`);
        broadcastEmoji(emoji);
        json(res, 201, { emoji, limits: emojiLimits() });
        return true;
      }

      const adminEmojiImageMatch = /^\/api\/admin\/emoji\/([^/]+)\/image$/.exec(pathname);
      if (adminEmojiImageMatch && req.method === 'POST') {
        const id = decodePart(adminEmojiImageMatch[1]);
        const existing = getCustomEmoji(db, id);
        if (!existing) throw new HttpError(404, 'custom emoji not found');
        const bytes = await readRawBody(req, config.maxCustomEmojiBytes);
        const image = sniffCustomEmoji(bytes);
        const file = await storeCustomEmojiFile(bytes, image.extension);
        const replaced = setCustomEmojiImage(db, id, {
          file,
          mime: image.mime,
          extension: image.extension,
          size: bytes.length,
          width: image.width,
          height: image.height,
          animated: image.animated,
        });
        if (!replaced) {
          unlinkCustomEmojiFile(file);
          throw new HttpError(404, 'custom emoji not found');
        }
        unlinkCustomEmojiFile(replaced.previousFile);
        console.log(`admin ${admin.username} replaced the image for :${replaced.emoji.name}:`);
        broadcastEmoji(replaced.emoji);
        json(res, 200, { emoji: replaced.emoji, limits: emojiLimits() });
        return true;
      }

      const adminEmojiMatch = /^\/api\/admin\/emoji\/([^/]+)$/.exec(pathname);
      if (adminEmojiMatch) {
        const id = decodePart(adminEmojiMatch[1]);
        const existing = getCustomEmoji(db, id);
        if (!existing) throw new HttpError(404, 'custom emoji not found');

        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          if (body.name === undefined && body.aliases === undefined) {
            throw new HttpError(400, 'name or aliases is required');
          }
          const name =
            body.name === undefined
              ? existing.name.toLowerCase()
              : normalizeEmojiName(
                  typeof body.name === 'string' ? body.name : String(body.name ?? ''),
                );
          const aliases =
            body.aliases === undefined
              ? existing.aliases
              : checkedEmojiAliases(body.aliases);
          checkCustomEmojiVocabulary(name, aliases);
          let updated;
          try {
            updated = updateCustomEmoji(db, id, { name, aliases });
          } catch (error) {
            throwCustomEmojiError(error);
          }
          if (!updated) throw new HttpError(404, 'custom emoji not found');
          console.log(`admin ${admin.username} edited custom emoji :${updated.name}:`);
          broadcastEmoji(updated);
          json(res, 200, { emoji: updated, limits: emojiLimits() });
          return true;
        }

        if (req.method === 'DELETE') {
          const deleted = deleteCustomEmoji(db, id);
          if (!deleted) throw new HttpError(404, 'custom emoji not found');
          unlinkCustomEmojiFile(deleted.file);
          console.log(`admin ${admin.username} deleted custom emoji :${deleted.emoji.name}:`);
          broadcastEmoji(undefined, id);
          json(res, 200, { ok: true, id, name: deleted.emoji.name });
          return true;
        }

        throw new HttpError(405, 'method not allowed');
      }

      if (pathname === '/api/admin/updates/controller' && req.method === 'GET') {
        json(res, 200, await controllerView());
        return true;
      }

      if (pathname === '/api/admin/updates/history' && req.method === 'GET') {
        if (!updateControl) throw new HttpError(503, 'the update service is unavailable');
        const history: UpdateHistoryView = await updateControl.history();
        json(res, 200, history);
        return true;
      }

      const updateJobStatus = /^\/api\/admin\/updates\/controller\/jobs\/([^/]+)$/.exec(pathname);
      if (updateJobStatus && req.method === 'GET') {
        if (!updateControl) throw new HttpError(503, 'the update service is unavailable');
        const job = await updateControl.job(decodePart(updateJobStatus[1]));
        json(res, 200, { job });
        return true;
      }

      if (pathname === '/api/admin/updates/uploads' && req.method === 'POST') {
        if (!installConfigured()) {
          throw new HttpError(409, 'browser updates are not enabled on this installation', {
            code: 'update_install_unavailable',
          });
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (Object.keys(body).some((key) => key !== 'name' && key !== 'size')) {
          throw new HttpError(400, 'unexpected upload fields');
        }
        const upload = await uploadStore.create(body.size, body.name);
        console.log(`admin ${admin.username} began package upload ${upload.uploadId} (${upload.size} bytes)`);
        json(res, 201, upload);
        return true;
      }

      const updateUpload = /^\/api\/admin\/updates\/uploads\/([^/]+)(?:\/(chunk|complete))?$/.exec(pathname);
      if (updateUpload) {
        const uploadId = decodePart(updateUpload[1]);
        const action = updateUpload[2];
        if (!action && req.method === 'GET') {
          json(res, 200, uploadStore.status(uploadId));
          return true;
        }
        if (!action && req.method === 'DELETE') {
          uploadStore.remove(uploadId);
          json(res, 200, { ok: true });
          return true;
        }
        if (action === 'chunk' && req.method === 'PUT') {
          if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/octet-stream')) {
            throw new HttpError(415, 'content-type must be application/octet-stream');
          }
          const rawOffset = url.searchParams.get('offset');
          if (rawOffset === null || !/^\d+$/.test(rawOffset)) {
            throw new HttpError(400, 'offset is required');
          }
          const offset = Number(rawOffset);
          const session = uploadStore.status(uploadId);
          const bytes = await readRawBody(req, session.chunkSize);
          const view = await uploadStore.append(uploadId, offset, bytes);
          json(res, 200, view);
          return true;
        }
        if (action === 'complete' && req.method === 'POST') {
          if (!installConfigured() || !config.update.stagingDir) {
            throw new HttpError(409, 'browser updates are not enabled on this installation', {
              code: 'update_install_unavailable',
            });
          }
          const restoreJobId = url.searchParams.get('snapshotJobId');
          let restoreSourceJob: UpdateJobView | undefined;
          if (restoreJobId !== null) {
            if (restoreJobId.length === 0) {
              throw new HttpError(400, 'snapshotJobId is invalid');
            }
            restoreSourceJob = await restoreSource(restoreJobId);
          }
          const stagingDir = config.update.stagingDir;
          let prepared;
          try {
            prepared = await uploadStore.complete(uploadId, async (archivePath) => {
              const result = await prepareUploadedRelease(
                archivePath,
                stagingDir,
                config.update.trustedKeys,
              );
              uploadStore.remove(uploadId);
              return result;
            });
          } catch (error) {
            if (error instanceof UploadError) throw error;
            throw new HttpError(422, error instanceof Error ? error.message : 'the package could not be verified');
          }
          let view: UpdatePreparationView;
          if (restoreSourceJob) {
            view = restorePreparationView(restoreSourceJob, prepared);
          } else {
            const plan = planPreparedRelease({
              manifest: prepared.manifest,
              directory: prepared.directory,
              currentVersion: config.version,
              currentChannel: config.update.channel,
              databasePath: config.dbPath,
            });
            view = {
              preparationId: prepared.preparationId,
              manifestSha256: prepared.manifestSha256,
              version: prepared.manifest.version,
              releaseId: prepared.manifest.releaseId,
              channel: prepared.manifest.channel,
              publishedAt: prepared.manifest.publishedAt,
              ...(prepared.manifest.notes ? { notes: prepared.manifest.notes } : {}),
              fromVersion: config.version,
              pendingMigrations: plan.pendingMigrations,
              blockers: plan.blockers,
              warnings: plan.warnings,
              canStart: plan.blockers.length === 0,
            };
          }
          console.log(
            `admin ${admin.username} verified package ${prepared.manifest.releaseId} (${prepared.manifest.version}) as preparation ${prepared.preparationId}`,
          );
          json(res, 200, view);
          return true;
        }
      }

      if (pathname === '/api/admin/updates/preparations/feed' && req.method === 'POST') {
        if (!installConfigured() || !config.update.stagingDir) {
          throw new HttpError(409, 'browser updates are not enabled on this installation', {
            code: 'update_install_unavailable',
          });
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some((key) => key !== 'version' && key !== 'releaseId') ||
          typeof body.version !== 'string' ||
          typeof body.releaseId !== 'string'
        ) {
          throw new HttpError(400, 'version and releaseId are required');
        }
        const release = updater.checkedRelease();
        if (!release?.package) {
          throw new HttpError(409, 'No checked release package is ready. Check for new versions first.', {
            code: 'update_check_required',
          });
        }
        if (release.version !== body.version || release.releaseId !== body.releaseId) {
          throw new HttpError(409, 'The checked release changed. Check for new versions again.', {
            code: 'update_check_stale',
          });
        }
        let downloaded;
        try {
          downloaded = await downloadUpdatePackage(release.package, {
            directory: config.update.uploadDir,
            allowedOrigins: config.update.assetOrigins,
            maxBytes: config.update.maxPackageBytes,
            production: config.nodeEnv === 'production',
          });
        } catch (error) {
          if (error instanceof UpdateDownloadError) {
            throw new HttpError(502, error.message, { code: 'update_download_failed' });
          }
          throw error;
        }
        let prepared;
        try {
          prepared = await prepareUploadedRelease(
            downloaded.path,
            config.update.stagingDir,
            config.update.trustedKeys,
          );
          if (
            prepared.manifest.version !== release.version ||
            prepared.manifest.releaseId !== release.releaseId
          ) {
            throw new Error('The downloaded package does not match the checked release.');
          }
        } catch (error) {
          if (prepared) fs.rmSync(prepared.directory, { recursive: true, force: true });
          throw new HttpError(
            422,
            error instanceof Error ? error.message : 'the package could not be verified',
          );
        } finally {
          fs.rmSync(downloaded.path, { force: true });
        }
        const plan = planPreparedRelease({
          manifest: prepared.manifest,
          directory: prepared.directory,
          currentVersion: config.version,
          currentChannel: config.update.channel,
          databasePath: config.dbPath,
        });
        const view: UpdatePreparationView = {
          preparationId: prepared.preparationId,
          manifestSha256: prepared.manifestSha256,
          version: prepared.manifest.version,
          releaseId: prepared.manifest.releaseId,
          channel: prepared.manifest.channel,
          publishedAt: prepared.manifest.publishedAt,
          ...(prepared.manifest.notes ? { notes: prepared.manifest.notes } : {}),
          fromVersion: config.version,
          pendingMigrations: plan.pendingMigrations,
          blockers: plan.blockers,
          warnings: plan.warnings,
          canStart: plan.blockers.length === 0,
        };
        console.log(
          `admin ${admin.username} downloaded release ${prepared.manifest.releaseId} (${prepared.manifest.version}) as preparation ${prepared.preparationId}`,
        );
        json(res, 200, view);
        return true;
      }

      if (pathname === '/api/admin/updates/preparations/feed-path' && req.method === 'POST') {
        if (!installConfigured() || !config.update.stagingDir) {
          throw new HttpError(409, 'browser updates are not enabled on this installation', {
            code: 'update_install_unavailable',
          });
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some((key) => key !== 'version' && key !== 'releaseId') ||
          typeof body.version !== 'string' ||
          typeof body.releaseId !== 'string'
        ) {
          throw new HttpError(400, 'version and releaseId are required');
        }
        const release = updater.checkedRelease();
        if (!release?.package) {
          throw new HttpError(409, 'No checked release package is ready. Check for new versions first.', {
            code: 'update_check_required',
          });
        }
        if (release.version !== body.version || release.releaseId !== body.releaseId) {
          throw new HttpError(409, 'The checked release changed. Check for new versions again.', {
            code: 'update_check_stale',
          });
        }
        const pathReleases = updater.checkedPath();
        if (!pathReleases || pathReleases.length === 0) {
          const sources = (release.directFrom ?? []).slice(0, 5);
          const sourceHint =
            sources.length === 0
              ? ''
              : ` It can be installed directly from ${sources.map((version) => `v${version}`).join(', ')}${
                  (release.directFrom?.length ?? 0) > sources.length ? ' or another listed release' : ''
                }.`;
          throw new HttpError(
            409,
            `The checked release v${release.version} has no signed upgrade path from v${config.version}.${sourceHint} Restore an earlier release first, then check again.`,
            { code: 'update_path_unavailable' },
          );
        }
        const target = pathReleases[pathReleases.length - 1]!;
        if (target.version !== body.version || target.releaseId !== body.releaseId) {
          throw new HttpError(409, 'The checked release changed. Check for new versions again.', {
            code: 'update_check_stale',
          });
        }
        if (pathReleases.some((release) => !release.package)) {
          throw new HttpError(409, 'A release in the checked bridge path has no downloadable package.', {
            code: 'update_package_missing',
          });
        }
        const preparedDirectories: string[] = [];
        try {
          const steps: UpdatePreparationView[] = [];
          let previousVersion = config.version;
          for (const release of pathReleases) {
            const allowedOrigins = config.update.assetOrigins;
            let downloaded;
            try {
              downloaded = await downloadUpdatePackage(release.package!, {
                directory: config.update.uploadDir,
                allowedOrigins,
                maxBytes: config.update.maxPackageBytes,
                production: config.nodeEnv === 'production',
              });
            } catch (error) {
              if (error instanceof UpdateDownloadError) {
                throw new HttpError(502, error.message, { code: 'update_download_failed' });
              }
              throw error;
            }
            let prepared;
            try {
              prepared = await prepareUploadedRelease(
                downloaded.path,
                config.update.stagingDir,
                config.update.trustedKeys,
              );
              if (
                prepared.manifest.version !== release.version ||
                prepared.manifest.releaseId !== release.releaseId
              ) {
                throw new Error('A downloaded bridge package does not match its checked release.');
              }
            } catch (error) {
              if (prepared) fs.rmSync(prepared.directory, { recursive: true, force: true });
              throw new HttpError(
                422,
                error instanceof Error ? error.message : 'a bridge package could not be verified',
              );
            } finally {
              fs.rmSync(downloaded.path, { force: true });
            }
            preparedDirectories.push(prepared.directory);
            const plan = planPreparedRelease({
              manifest: prepared.manifest,
              directory: prepared.directory,
              currentVersion: previousVersion,
              currentChannel: config.update.channel,
              databasePath: config.dbPath,
            });
            steps.push({
              preparationId: prepared.preparationId,
              manifestSha256: prepared.manifestSha256,
              version: prepared.manifest.version,
              releaseId: prepared.manifest.releaseId,
              channel: prepared.manifest.channel,
              publishedAt: prepared.manifest.publishedAt,
              ...(prepared.manifest.notes ? { notes: prepared.manifest.notes } : {}),
              fromVersion: previousVersion,
              pendingMigrations: plan.pendingMigrations,
              blockers: plan.blockers,
              warnings: plan.warnings,
              canStart: plan.blockers.length === 0,
            });
            previousVersion = prepared.manifest.version;
          }
          const final = steps[steps.length - 1]!;
          const blockers = steps.flatMap((step) =>
            step.blockers.map((blocker) =>
              steps.length > 1 ? `v${step.version}: ${blocker}` : blocker,
            ),
          );
          const warnings = [...new Set(steps.flatMap((step) => step.warnings))];
          const view: UpdatePathPreparationView = {
            fromVersion: config.version,
            targetVersion: final.version,
            targetReleaseId: final.releaseId,
            steps,
            pendingMigrations: final.pendingMigrations,
            blockers,
            warnings,
            canStart: steps.every((step) => step.canStart),
          };
          console.log(
            `admin ${admin.username} downloaded ${steps.length} release(s) ending at ${final.releaseId} as a bridge path`,
          );
          json(res, 200, view);
          return true;
        } catch (error) {
          for (const directory of preparedDirectories) {
            fs.rmSync(directory, { recursive: true, force: true });
          }
          throw error;
        }
      }

      if (pathname === '/api/admin/updates/preparations/restore/feed' && req.method === 'POST') {
        if (!installConfigured() || !config.update.stagingDir) {
          throw new HttpError(409, 'browser updates are not enabled on this installation', {
            code: 'update_install_unavailable',
          });
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some((key) => key !== 'snapshotJobId') ||
          typeof body.snapshotJobId !== 'string' ||
          body.snapshotJobId.length === 0
        ) {
          throw new HttpError(400, 'snapshotJobId is required');
        }
        const source = await restoreSource(body.snapshotJobId);
        const targetVersion = source.fromVersion;
        const targetReleaseId = source.fromReleaseId;
        if (!targetVersion || !targetReleaseId) {
          throw new HttpError(409, 'The selected update has no release to restore.', {
            code: 'restore_point_missing',
          });
        }
        let release;
        try {
          release = await updater.lookupRelease(targetVersion, targetReleaseId);
        } catch (error) {
          if (error instanceof UpdateCheckUnavailableError) {
            throw new HttpError(409, error.message, { code: 'restore_release_unavailable' });
          }
          throw error;
        }
        if (!release?.package) {
          throw new HttpError(
            409,
            `Release v${targetVersion} is not available from the update feed. Upload the package instead.`,
            { code: 'restore_release_unavailable' },
          );
        }
        let downloaded;
        try {
          downloaded = await downloadUpdatePackage(release.package, {
            directory: config.update.uploadDir,
            allowedOrigins: config.update.assetOrigins,
            maxBytes: config.update.maxPackageBytes,
            production: config.nodeEnv === 'production',
          });
        } catch (error) {
          if (error instanceof UpdateDownloadError) {
            throw new HttpError(502, error.message, { code: 'update_download_failed' });
          }
          throw error;
        }
        let prepared;
        try {
          prepared = await prepareUploadedRelease(
            downloaded.path,
            config.update.stagingDir,
            config.update.trustedKeys,
          );
          if (
            prepared.manifest.version !== release.version ||
            prepared.manifest.releaseId !== release.releaseId
          ) {
            throw new Error('The downloaded package does not match the release recorded by the restore point.');
          }
        } catch (error) {
          if (prepared) fs.rmSync(prepared.directory, { recursive: true, force: true });
          throw new HttpError(
            422,
            error instanceof Error ? error.message : 'the restore package could not be verified',
          );
        } finally {
          fs.rmSync(downloaded.path, { force: true });
        }
        const view = restorePreparationView(source, prepared);
        console.log(
          `admin ${admin.username} downloaded release ${prepared.manifest.releaseId} (${prepared.manifest.version}) to restore ${source.id}`,
        );
        json(res, 200, view);
        return true;
      }

      if (pathname === '/api/admin/updates/rollbacks' && req.method === 'POST') {
        if (!updateControl) {
          throw new HttpError(503, 'the update service is unavailable');
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some(
            (key) =>
              key !== 'snapshotJobId' &&
              key !== 'currentPassword' &&
              key !== 'preparationId' &&
              key !== 'expectedManifestSha256',
          ) ||
          typeof body.snapshotJobId !== 'string'
        ) {
          throw new HttpError(400, 'snapshotJobId and currentPassword are required');
        }
        let releasePreparation:
          | { preparationId: string; expectedManifestSha256: string }
          | undefined;
        if (body.preparationId !== undefined || body.expectedManifestSha256 !== undefined) {
          if (
            typeof body.preparationId !== 'string' ||
            typeof body.expectedManifestSha256 !== 'string'
          ) {
            throw new HttpError(400, 'preparationId and expectedManifestSha256 must be provided together');
          }
          releasePreparation = {
            preparationId: body.preparationId,
            expectedManifestSha256: body.expectedManifestSha256,
          };
        }
        const currentPassword = passwordRequired(body, 'currentPassword');
        const attemptKey = credentialKey('update-rollback', req, admin.id);
        assertAttemptAllowed(passwordLimiter, attemptKey);
        const row = findUserById(db, admin.id);
        if (!row || !(await verifyPassword(row.password_hash, currentPassword))) {
          passwordLimiter.failure(attemptKey);
          throw new HttpError(403, 'current password is incorrect');
        }
        passwordLimiter.success(attemptKey);
        const job = await updateControl.rollback(body.snapshotJobId, releasePreparation);
        console.log(`admin ${admin.username} started rollback job ${job.id} from restore point ${body.snapshotJobId}`);
        json(res, 202, { job });
        return true;
      }

      if (pathname === '/api/admin/updates/jobs' && req.method === 'POST') {
        if (!updateControl) {
          throw new HttpError(503, 'the update service is unavailable');
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some(
            (key) =>
              key !== 'preparationId' &&
              key !== 'expectedManifestSha256' &&
              key !== 'currentPassword' &&
              key !== 'intermediate',
          )
        ) {
          throw new HttpError(400, 'unexpected update fields');
        }
        if (
          typeof body.preparationId !== 'string' ||
          typeof body.expectedManifestSha256 !== 'string'
        ) {
          throw new HttpError(400, 'preparationId and expectedManifestSha256 are required');
        }
        let intermediate: Array<{ preparationId: string; expectedManifestSha256: string }> | undefined;
        if (body.intermediate !== undefined) {
          if (!Array.isArray(body.intermediate) || body.intermediate.length > 64) {
            throw new HttpError(400, 'intermediate bridge preparations are invalid');
          }
          intermediate = body.intermediate.map((raw) => {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
              throw new HttpError(400, 'an intermediate bridge preparation is invalid');
            }
            const step = raw as Record<string, unknown>;
            if (
              typeof step.preparationId !== 'string' ||
              typeof step.expectedManifestSha256 !== 'string'
            ) {
              throw new HttpError(400, 'an intermediate bridge preparation is invalid');
            }
            return {
              preparationId: step.preparationId,
              expectedManifestSha256: step.expectedManifestSha256,
            };
          });
        }
        const currentPassword = passwordRequired(body, 'currentPassword');
        const attemptKey = credentialKey('update-confirm', req, admin.id);
        assertAttemptAllowed(passwordLimiter, attemptKey);
        const row = findUserById(db, admin.id);
        if (!row || !(await verifyPassword(row.password_hash, currentPassword))) {
          passwordLimiter.failure(attemptKey);
          throw new HttpError(403, 'current password is incorrect');
        }
        passwordLimiter.success(attemptKey);
        const job = await updateControl.createJob({
          preparationId: body.preparationId,
          expectedManifestSha256: body.expectedManifestSha256,
          ...(intermediate && intermediate.length > 0 ? { intermediate } : {}),
        });
        console.log(`admin ${admin.username} started update job ${job.id}`);
        json(res, 202, { job });
        return true;
      }

      if (pathname === '/api/admin/updates' && req.method === 'GET') {
        const view = updater.view();
        if (installConfigured()) {
          const control = await controllerView();
          view.installAvailable = control.available;
          if (control.available) {
            view.rollbackAvailable = Boolean(
              control.status?.jobs.some(
                (job) =>
                  (job.kind ?? 'update') === 'update' &&
                  job.state === 'succeeded' &&
                  job.snapshotId !== undefined &&
                  job.toVersion === config.version,
              ),
            );
          }
        }
        json(res, 200, view);
        return true;
      }

      if (pathname === '/api/admin/updates/settings' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (
          Object.keys(body).some((key) => key !== 'autoCheck') ||
          typeof body.autoCheck !== 'boolean'
        ) {
          throw new HttpError(400, 'autoCheck must be a boolean');
        }
        if (body.autoCheck) {
          const current = updater.view();
          if (!current.checkAvailable) {
            throw new HttpError(
              409,
              current.unavailableReason ?? 'Update checking is unavailable on this installation.',
              { code: 'update_check_unavailable' },
            );
          }
        }
        try {
          if (body.autoCheck) {
            updater.setAutoCheck(true);
            console.log(`admin ${admin.username} enabled automatic update checks`);
            json(res, 200, await updater.check());
          } else {
            const view = updater.setAutoCheck(false);
            console.log(`admin ${admin.username} disabled automatic update checks`);
            json(res, 200, view);
          }
        } catch (error) {
          if (error instanceof UpdateCheckUnavailableError) {
            throw new HttpError(409, error.message, { code: 'update_check_unavailable' });
          }
          throw error;
        }
        return true;
      }

      if (pathname === '/api/admin/updates/check' && req.method === 'POST') {
        console.log(`admin ${admin.username} requested an update check`);
        try {
          const view = await updater.check();
          console.log(`update check for admin ${admin.username}: ${view.lastAttempt?.outcome ?? 'unknown'}`);
          json(res, 200, view);
        } catch (error) {
          if (error instanceof UpdateCheckUnavailableError) {
            throw new HttpError(409, error.message, { code: 'update_check_unavailable' });
          }
          throw error;
        }
        return true;
      }

      if (pathname === '/api/admin/restart' && req.method === 'POST') {
        if (!options.onRestart) throw new HttpError(501, 'restart is not available in this process');
        if (restartRequested) throw new HttpError(409, 'a restart is already in progress');
        restartRequested = true;
        console.log(`admin ${admin.username} requested a server restart`);
        let scheduled = false;
        const scheduleRestart = (): void => {
          if (scheduled) return;
          scheduled = true;
          // Let the 202 reach the client before the entry point closes this process.
          setTimeout(() => {
            try {
              options.onRestart?.();
            } catch (error) {
              restartRequested = false;
              console.error('restart handler failed', error);
            }
          }, 100);
        };
        res.once('finish', scheduleRestart);
        res.once('close', scheduleRestart);
        json(res, 202, {
          restarting: true,
          mode: config.restartMode,
          instanceId,
          startedAt,
          pid: process.pid,
        });
        return true;
      }

      if (pathname === '/api/admin/users' && req.method === 'GET') {
        json(res, 200, {
          users: listAdminUsers(db).map(withLoginLockout),
          botId: findAiBotRow(db)?.id ?? null,
        });
        return true;
      }

      if (pathname === '/api/admin/users' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const username = requiredString(body, 'username', { min: 2, max: 32 });
        if (!/^[a-z0-9][a-z0-9._-]*$/i.test(username)) {
          throw new HttpError(400, 'username may contain letters, digits, dot, underscore and dash');
        }
        if (isReservedAiBotUsername(username)) {
          throw new HttpError(400, AI_BOT_RESERVED_USERNAME_MESSAGE, {
            fields: { username: AI_BOT_RESERVED_USERNAME_MESSAGE },
          });
        }
        const displayName = requiredString(body, 'displayName', { min: 1, max: 80 });
        const password = body.password;
        if (typeof password !== 'string') {
          throw new HttpError(400, 'password is required');
        }
        const problem = passwordPolicyProblem(password, { username, displayName });
        if (problem) throw new HttpError(400, problem);
        if (
          body.requirePasswordChange !== undefined &&
          typeof body.requirePasswordChange !== 'boolean'
        ) {
          throw new HttpError(400, 'requirePasswordChange must be true or false');
        }
        const mustChangePassword = body.requirePasswordChange !== false;
        const role = body.role === undefined ? 'member' : requiredRole(body);
        if (usernameUnavailable(db, username)) throw new HttpError(409, 'username already exists');
        const passwordHash = await hashPassword(password);
        const user = (() => {
          try {
            return createUser(db, {
              username,
              displayName,
              passwordHash,
              role,
              mustChangePassword,
            });
          } catch (error) {
            ensureUnique(error);
          }
        })();
        json(res, 201, { user: { ...user, ...securityFor(user.id) } });
        return true;
      }

      const adminUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
      if (adminUserMatch && req.method === 'DELETE') {
        const targetId = decodePart(adminUserMatch[1]);
        const target = findUserById(db, targetId);
        if (!target) throw new HttpError(404, 'user not found');
        if (target.id === admin.id) {
          throw new HttpError(400, 'you cannot delete your own account');
        }
        if (target.is_bot === 1 || target.id === findAiBotRow(db)?.id) {
          throw new HttpError(400, 'the AI bot account cannot be deleted');
        }
        if (target.role === 'admin' && countAdmins(db) <= 1) {
          throw new HttpError(400, 'cannot delete the last admin');
        }
        const affectedRooms = listRoomIdsForUser(db, target.id);
        const hadCommunityGalleryContributions = countContributionsForUser(db, target.id) > 0;
        const deleted = deleteUserAccount(db, target.id);
        if (!deleted) throw new HttpError(404, 'user not found');
        const deletedPlaygroundFiles = deleteAllPlaygroundImagesForUser(db, target.id);
        // A deleted account's in-memory failure windows must not follow a future
        // account that reuses the username.
        loginLimiter.clearIdentity(target.username);
        // The database no longer has this account's sessions; forget its in-memory
        // presence first so the socket close cannot write a last-active stamp back onto
        // the tombstone, then drop any socket that still holds the old session.
        presence.forget(target.id);
        realtime.closeUserSessions(target.id, {
          code: 4003,
          reason: 'account deleted',
        });
        unlinkAvatar(deleted.avatarFile);
        unlinkImagePlaygroundFiles(deletedPlaygroundFiles);
        realtime.broadcastAll({
          type: 'user_deleted',
          userId: target.id,
          username: target.username,
        });
        if (hadCommunityGalleryContributions) broadcastCommunityGallery('items');
        if (deleted.communityVotesRemoved > 0) broadcastCommunityGallery('votes');
        for (const affectedRoom of affectedRooms) broadcastReadPoint(affectedRoom);
        console.log(
          `admin ${admin.username} deleted ${target.username}; ${deleted.sessionsRemoved} session(s) ended, ${deleted.recoveryCodesRemoved} recovery code(s) removed, ${deleted.channelMembershipsRemoved} channel membership(s) removed, ${deleted.dmMembershipsKept} direct message(s) kept`,
        );
        json(res, 200, {
          ok: true,
          userId: target.id,
          username: target.username,
          sessionsRemoved: deleted.sessionsRemoved,
          recoveryCodesRemoved: deleted.recoveryCodesRemoved,
          channelMembershipsRemoved: deleted.channelMembershipsRemoved,
          dmMembershipsKept: deleted.dmMembershipsKept,
          notificationsRemoved: deleted.notificationsRemoved,
          notificationSettingsRemoved: deleted.notificationSettingsRemoved,
          readReceiptsRemoved: deleted.readReceiptsRemoved,
          directoryViewsRemoved: deleted.directoryViewsRemoved,
          communityPreferencesRemoved: deleted.communityPreferencesRemoved,
          communityViewsRemoved: deleted.communityViewsRemoved,
          communityVotesRemoved: deleted.communityVotesRemoved,
          avatarRemoved: Boolean(deleted.avatarFile),
        });
        return true;
      }

      if (adminUserMatch && req.method === 'PATCH') {
        const targetId = decodePart(adminUserMatch[1]);
        const target = findUserById(db, targetId);
        if (!target) throw new HttpError(404, 'user not found');
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const role = body.role === undefined ? undefined : requiredRole(body);
        const displayName = optionalString(body, 'displayName', { max: 80 });
        if (role === undefined && displayName === undefined) {
          throw new HttpError(400, 'role or displayName is required');
        }
        if (displayName === null) throw new HttpError(400, 'displayName cannot be null');
        if (role === 'member' && target.role === 'admin' && countAdmins(db) <= 1) {
          throw new HttpError(400, 'cannot demote the last admin');
        }
        if (role) updateUserRole(db, targetId, role);
        if (displayName !== undefined) updateUserDisplayName(db, targetId, displayName);
        presence.refresh(targetId);
        if (displayName !== undefined) announceCommunityIdentityChange(targetId);
        const updated = getPublicUser(db, targetId);
        if (!updated) throw new HttpError(404, 'user not found');
        json(res, 200, { user: { ...updated, ...securityFor(targetId) } });
        return true;
      }

      const adminResetMatch = /^\/api\/admin\/users\/([^/]+)\/reset-password$/.exec(pathname);
      if (adminResetMatch && req.method === 'POST') {
        const targetId = decodePart(adminResetMatch[1]);
        const target = findUserById(db, targetId);
        if (!target) throw new HttpError(404, 'user not found');
        if (target.id === admin.id) {
          throw new HttpError(
            400,
            'use My Account to change your own password; it requires your current password',
          );
        }
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const password = body.password;
        if (typeof password !== 'string') throw new HttpError(400, 'password is required');
        if (
          body.requirePasswordChange !== undefined &&
          typeof body.requirePasswordChange !== 'boolean'
        ) {
          throw new HttpError(400, 'requirePasswordChange must be true or false');
        }
        const problem = passwordPolicyProblem(password, {
          username: target.username,
          displayName: target.display_name,
        });
        if (problem) throw new HttpError(400, problem);
        const passwordHash = await hashPassword(password);
        const consequence = applyPasswordChange(db, {
          userId: target.id,
          passwordHash,
          mustChange: body.requirePasswordChange !== false,
          clearRecoveryCodes: true,
          clearPasskeys: true,
        });
        // The reset ends every existing session and every unused recovery code: an
        // administrator reset is the fallback when the old credential may be lost or
        // exposed, so nothing from before it may still open the account.
        realtime.closeUserSessions(target.id, {
          code: 4002,
          reason: 'password reset by an administrator',
        });
        // A support reset is the intended way to release a lockout: clear every
        // source address's login-failure window so the new password works at once.
        loginLimiter.clearIdentity(target.username);
        presence.refresh(target.id);
        const updated = getPublicUser(db, target.id);
        if (!updated) throw new HttpError(404, 'user not found');
        console.log(
          `admin ${admin.username} reset the password for ${target.username}; ${consequence.sessionsRevoked} session(s) ended, ${consequence.recoveryCodesCleared} recovery code(s) burned, ${consequence.passkeysRemoved} passkey(s) removed and any login lockout cleared`,
        );
        json(res, 200, {
          user: { ...withLoginLockout(updated), ...securityFor(target.id) },
          sessionsRevoked: consequence.sessionsRevoked,
          recoveryCodesCleared: consequence.recoveryCodesCleared,
          passkeysRemoved: consequence.passkeysRemoved,
          loginLockoutCleared: true,
        });
        return true;
      }

      const adminUnlockMatch = /^\/api\/admin\/users\/([^/]+)\/unlock-login$/.exec(pathname);
      if (adminUnlockMatch && req.method === 'POST') {
        const targetId = decodePart(adminUnlockMatch[1]);
        const target = findUserById(db, targetId);
        if (!target) throw new HttpError(404, 'user not found');
        const wasLocked = loginLimiter.lockedUntil(target.username) !== null;
        loginLimiter.clearIdentity(target.username);
        console.log(
          `admin ${admin.username} ${wasLocked ? 'cleared the login lockout for' : 'checked login lockout for'} ${target.username}`,
        );
        json(res, 200, {
          ok: true,
          userId: target.id,
          username: target.username,
          wasLocked,
          loginLockedUntil: null,
        });
        return true;
      }

      if (pathname === '/api/admin/ai/status' && req.method === 'GET') {
        const ai = runtimeAiConfig(db, config.ai);
        const status = await probeAiStatus(ai);
        status.enabled = ai.enabled;
        json(res, 200, { status });
        return true;
      }

      if (pathname === '/api/admin/ai/models' && req.method === 'GET') {
        json(res, 200, await adminModelState(runtimeAiConfig(db, config.ai), getModelOverride(db)));
        return true;
      }

      if (pathname === '/api/admin/ai/models' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const model = typeof body.model === 'string' ? body.model.trim() : '';
        if (model.length > 200) throw new HttpError(400, 'a model id cannot exceed 200 characters');
        setModelOverride(db, model, admin.id);
        json(res, 200, await adminModelState(runtimeAiConfig(db, config.ai), getModelOverride(db)));
        return true;
      }

      if (pathname === '/api/admin/chat/emoji' && req.method === 'GET') {
        json(res, 200, {
          display: getEmojiDisplaySize(db),
          presets: EMOJI_SIZE_PRESETS,
          limits: { min: EMOJI_DISPLAY_MIN, max: EMOJI_DISPLAY_MAX },
        });
        return true;
      }

      if (pathname === '/api/admin/chat/emoji' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const saved = saveEmojiDisplaySize(db, body, admin.id);
        if (saved.errors.length > 0 || !saved.display) {
          throw new HttpError(400, saved.errors.join('; ') || 'invalid emoji size');
        }
        realtime.broadcastAll({ type: 'emoji_display_changed', emojiDisplay: saved.display });
        json(res, 200, {
          display: saved.display,
          presets: EMOJI_SIZE_PRESETS,
          limits: { min: EMOJI_DISPLAY_MIN, max: EMOJI_DISPLAY_MAX },
        });
        return true;
      }

      if (pathname === '/api/admin/chat/media' && req.method === 'GET') {
        json(res, 200, {
          settings: getChatMediaSettings(db, config.maxUploadBytes),
          maxUploadBytes: config.maxUploadBytes,
        });
        return true;
      }

      if (pathname === '/api/admin/chat/media' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const saved = saveChatMediaSettings(db, body, admin.id, undefined, config.maxUploadBytes);
        if (saved.errors.length > 0) throw new HttpError(400, saved.errors.join('; '));
        json(res, 200, { settings: saved.settings, maxUploadBytes: config.maxUploadBytes });
        return true;
      }

      if (pathname === '/api/admin/chat/read-receipts') {
        if (req.method === 'GET') {
          json(res, 200, { detailed: detailedReadReceiptsEnabled(db) });
          return true;
        }
        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          if (typeof body.detailed !== 'boolean') {
            throw new HttpError(400, 'detailed must be true or false');
          }
          saveDetailedReadReceipts(db, body.detailed, admin.id);
          realtime.broadcastAll({
            type: 'read_receipts_changed',
            detailedReadReceipts: body.detailed,
          });
          json(res, 200, { detailed: body.detailed });
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      if (pathname === '/api/admin/chat/markdown') {
        if (req.method === 'GET') {
          json(res, 200, { enabled: markdownEnabled(db) });
          return true;
        }
        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          if (typeof body.enabled !== 'boolean') {
            throw new HttpError(400, 'enabled must be true or false');
          }
          saveMarkdownEnabled(db, body.enabled, admin.id);
          realtime.broadcastAll({
            type: 'markdown_changed',
            markdownEnabled: body.enabled,
          });
          json(res, 200, { enabled: body.enabled });
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      if (pathname === '/api/admin/ai/validate' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const field = requiredString(body, 'field', { min: 3, max: 64 });
        if (!['AI_Base_URL', 'AI_API_Key', 'AI_Model'].includes(field)) {
          throw new HttpError(400, 'unknown field');
        }
        const check = await validateAiField(runtimeAiConfig(db, config.ai), {
          field,
          value: typeof body.value === 'string' ? body.value : '',
          baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
          apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        });
        json(res, 200, { check });
        return true;
      }

      if (pathname === '/api/admin/ai/settings' && req.method === 'GET') {
        const values = effectiveAiSettings(db);
        const capabilities = aiCapabilityStates(db, config.ai);
        const knownSettings = new Set(SETTINGS.map((setting) => setting.id));
        for (const id of Object.keys(values)) {
          if (!knownSettings.has(id)) delete values[id];
        }
        // The cards show what the runtime will actually use. A requested switch whose
        // prerequisites are missing is off here and carries the fixes in `capabilities`.
        values.AI_Enabled = capabilities.AI_Enabled.enabled;
        values.AI_Web_Search_Enabled = capabilities.AI_Web_Search_Enabled.enabled;
        const overrides = getAiSettingOverrides(db);
        // The four env-backed fields are write-only from the browser's point of view:
        // the GET says whether a value is configured and where it came from, never the
        // value itself.
        const envSecret: Record<string, string> = {
          AI_API_Key: config.ai.apiKey,
          AI_Model: config.ai.model,
          AI_Search_API_Key: config.ai.searchKey,
          AI_MCP_Token: config.ai.mcpToken,
        };
        const secrets: Record<string, boolean> = {};
        const secretSources: Record<string, 'env' | 'stored' | 'none'> = {};
        const secretStored: Record<string, boolean> = {};
        for (const id of Object.keys(ENV_BACKED)) {
          const fromEnv = Boolean(envSecret[id]);
          const stored =
            (id === 'AI_API_Key' || id === 'AI_Search_API_Key') &&
            typeof overrides[id] === 'string' &&
            (overrides[id] as string).trim().length > 0;
          // A key saved from Admin → AI wins for the engine; the search key keeps the
          // environment preference. Report the effective source, never the value.
          const source =
            id === 'AI_API_Key'
              ? stored
                ? 'stored'
                : fromEnv
                  ? 'env'
                  : 'none'
              : fromEnv
                ? 'env'
                : stored
                  ? 'stored'
                  : 'none';
          secrets[id] = source !== 'none';
          secretSources[id] = source;
          secretStored[id] = stored;
          delete values[id];
        }
        const setup = aiSetupSnapshot(db, config.ai);
        json(res, 200, {
          sections: SECTIONS,
          settings: SETTINGS.map((setting) => ({
            ...setting,
            env: ENV_BACKED[setting.id] ?? null,
            secret: setting.id in ENV_BACKED,
          })),
          values,
          secrets,
          secretSources,
          secretStored,
          capabilities,
          // The environment URL is the fallback when the form's saved override is
          // empty; the browser needs it to judge readiness before the next save.
          environment: { engineBaseUrl: config.ai.baseUrl },
          agent: setup.agent,
          agentReady: setup.ready,
        });
        return true;
      }

      if (pathname === '/api/admin/ai/setup' && req.method === 'GET') {
        json(res, 200, aiSetupSnapshot(db, config.ai));
        return true;
      }

      if (pathname === '/api/admin/ai/setup/connection' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (typeof body.baseUrl !== 'string') throw new HttpError(400, 'baseUrl must be a string');
        if (typeof body.apiKey !== 'string') throw new HttpError(400, 'apiKey must be a string');
        if (body.baseUrl.length > 1000) {
          throw new HttpError(400, 'a base URL cannot exceed 1000 characters');
        }
        json(
          res,
          200,
          await checkAiConnection(db, config.ai, { baseUrl: body.baseUrl, apiKey: body.apiKey }),
        );
        return true;
      }

      if (pathname === '/api/admin/ai/setup/agent' && req.method === 'PUT') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (typeof body.displayName !== 'string') {
          throw new HttpError(400, 'displayName must be a string', {
            fields: { 'agent.displayName': 'Enter a name for the agent.' },
          });
        }
        if (body.aliases !== undefined && typeof body.aliases !== 'string') {
          throw new HttpError(400, 'aliases must be a string', {
            fields: { 'agent.aliases': 'Aliases must be comma-separated text.' },
          });
        }
        const result = await configureAiAgent(
          db,
          { displayName: body.displayName, aliases: body.aliases },
          admin.id,
        );
        if (!result.ok || !result.agent) {
          const fields: Record<string, string> = {};
          for (const [key, value] of Object.entries(result.errors ?? {})) {
            if (typeof value === 'string' && value) fields[key] = value;
          }
          throw new HttpError(400, 'Check the highlighted fields and try again.', { fields });
        }
        if (result.botId) presence.refresh(result.botId);
        console.log(
          `admin ${admin.username} named the AI agent "${result.agent.displayName}" (@${result.agent.username})`,
        );
        json(res, 200, { agent: result.agent });
        return true;
      }

      if (pathname === '/api/admin/ai/setup/test' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        if (body.kind !== 'agent' && body.kind !== 'vision') {
          throw new HttpError(400, 'kind must be "agent" or "vision"');
        }
        json(res, 200, await testAiAgent(db, config.ai, body.kind));
        return true;
      }

      if (pathname === '/api/admin/ai/setup/finish' && req.method === 'POST') {
        const result = await finishAiSetup(db, config.ai, admin.id);
        const botRow = findAiBotRow(db);
        if (botRow) presence.refresh(botRow.id);
        console.log(`admin ${admin.username} finished the AI agent setup`);
        json(res, 200, result);
        return true;
      }

      if (pathname === '/api/admin/ai/settings' && req.method === 'PATCH') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const values = body.values;
        if (!values || typeof values !== 'object' || Array.isArray(values)) {
          throw new HttpError(400, 'values must be an object');
        }
        const saved = saveAiSettings(db, values as Record<string, unknown>, admin.id, undefined, config.ai);
        if (saved.errors.length > 0) {
          throw new HttpError(400, saved.errors.join('; '));
        }
        // Turning the master switch on creates the bot row now, so a mention in the next
        // message is a real mention target rather than only a text match.
        if (runtimeAiConfig(db, config.ai).enabled) await ensureAiBot(db);
        // The response echoes the saved form for convenience, but the write-only fields
        // are omitted so a saved search key cannot travel back to the browser.
        const echoed = effectiveAiSettings(db);
        const knownSettings = new Set(SETTINGS.map((setting) => setting.id));
        for (const id of Object.keys(echoed)) {
          if (!knownSettings.has(id)) delete echoed[id];
        }
        for (const id of Object.keys(ENV_BACKED)) delete echoed[id];
        json(res, 200, {
          saved: saved.saved,
          ignoredSecrets: saved.ignoredSecrets,
          warnings: saved.warnings,
          values: echoed,
        });
        return true;
      }

      if (pathname === '/api/admin/rooms' && req.method === 'GET') {
        const rooms: AdminRoomSummary[] = listAllRooms(db).map((room) =>
          room.kind === 'dm'
            ? { ...room, participants: listRoomMembers(db, room.id) }
            : room,
        );
        json(res, 200, { rooms });
        return true;
      }

      if (pathname === '/api/admin/rooms' && req.method === 'POST') {
        const body = bodyRecord(await readJson(req, config.maxBodyBytes));
        const name = requiredString(body, 'name', { min: 2, max: 32 });
        if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
          throw new HttpError(400, 'room name may contain letters, digits and dash');
        }
        const displayName = requiredString(body, 'displayName', { min: 1, max: 80 });
        const topic = optionalString(body, 'topic', { max: 500 });
        if (body.isPrivate !== undefined && typeof body.isPrivate !== 'boolean') {
          throw new HttpError(400, 'isPrivate must be true or false');
        }
        if (findRoomByName(db, name)) throw new HttpError(409, 'room already exists');
        const room = (() => {
          try {
            return createRoom(db, {
              name,
              displayName,
              topic: topic ?? null,
              // Admin-created channels are public unless privacy is chosen explicitly.
              // Public is the form default and the API default, so no path is silent.
              isPrivate: body.isPrivate === undefined ? false : body.isPrivate,
              createdBy: admin.id,
            });
          } catch (error) {
            ensureUnique(error);
          }
        })();
        addRoomMemberIfMissing(db, { roomId: room.id, userId: admin.id });
        const memberIds = body.memberIds;
        if (memberIds !== undefined) {
          if (!Array.isArray(memberIds) || memberIds.some((id) => typeof id !== 'string')) {
            throw new HttpError(400, 'memberIds must be an array of user ids');
          }
          for (const memberId of memberIds as string[]) {
            if (!getPublicUser(db, memberId)) throw new HttpError(400, 'unknown member id');
            addRoomMemberIfMissing(db, { roomId: room.id, userId: memberId });
          }
        }
        const created = getRoomForUser(db, admin.id, room.id);
        // A new channel changes every viewer's Directory and may light the globe hint.
        realtime.broadcastAll({ type: 'rooms_changed' });
        json(res, 201, { room: created });
        return true;
      }

      const adminRoomMembersMatch = /^\/api\/admin\/rooms\/([^/]+)\/members(?:\/([^/]+))?$/.exec(
        pathname,
      );
      if (adminRoomMembersMatch) {
        const roomId = decodePart(adminRoomMembersMatch[1]);
        const room = getRoomById(db, roomId);
        if (!room) throw new HttpError(404, 'room not found');
        const userId = adminRoomMembersMatch[2] ? decodePart(adminRoomMembersMatch[2]) : undefined;

        if (req.method === 'GET' && userId === undefined) {
          json(res, 200, { members: listRoomMembers(db, room.id) });
          return true;
        }
        if (req.method === 'POST' && userId === undefined) {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          const memberId = requiredString(body, 'userId');
          if (!getPublicUser(db, memberId)) throw new HttpError(404, 'user not found');
          try {
            addRoomMember(db, { roomId: room.id, userId: memberId });
          } catch (error) {
            ensureUnique(error);
          }
          broadcastReadPoint(room.id);
          json(res, 200, { members: listRoomMembers(db, room.id) });
          return true;
        }
        if (req.method === 'DELETE' && userId !== undefined) {
          if (countRoomMembers(db, room.id) <= 1) {
            throw new HttpError(400, 'a room must keep at least one member');
          }
          const changes = removeRoomMember(db, room.id, userId);
          if (changes === 0) throw new HttpError(404, 'member not found');
          broadcastReadPoint(room.id);
          json(res, 200, { ok: true });
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      const adminRoomMatch = /^\/api\/admin\/rooms\/([^/]+)$/.exec(pathname);
      if (adminRoomMatch) {
        const roomId = decodePart(adminRoomMatch[1]);
        const room = getRoomById(db, roomId);
        if (!room) throw new HttpError(404, 'room not found');

        if (req.method === 'PATCH') {
          const body = bodyRecord(await readJson(req, config.maxBodyBytes));
          const displayName = optionalString(body, 'displayName', { max: 80 });
          const topic = optionalString(body, 'topic', { max: 500 });
          if (displayName === undefined && topic === undefined) {
            throw new HttpError(400, 'displayName or topic is required');
          }
          if (displayName === null) throw new HttpError(400, 'displayName cannot be null');
          updateRoom(db, room.id, { displayName: displayName ?? undefined, topic });
          const updated = getRoomById(db, room.id);
          if (!updated) throw new HttpError(404, 'room not found');
          announceRoom(updated);
          json(res, 200, { room: updated });
          return true;
        }
        if (req.method === 'DELETE') {
          const icon = getRoomIcon(db, room.id);
          deleteRoom(db, room.id);
          unlinkRoomIcon(icon?.file ?? null);
          const event = { type: 'room_deleted' as const, roomId: room.id };
          if (room.isPrivate) realtime.broadcast(room.id, event);
          else realtime.broadcastAll(event);
          json(res, 200, { ok: true });
          return true;
        }
        throw new HttpError(405, 'method not allowed');
      }

      throw new HttpError(404, 'not found');
    }

    throw new HttpError(404, 'not found');
  }

  function sendNotFoundPage(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
  ): void {
    fs.readFile(path.join(config.publicDir, 'not-found.html'), 'utf8', (error, template) => {
      if (error) {
        json(res, 404, { error: 'not found' });
        return;
      }
      const body = template.replaceAll('__NOT_FOUND_PATH__', escapeHtml(pathname));
      res.writeHead(404, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  }

  const maintenanceFallback =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Inumio is updating</title></head><body style="font-family: system-ui, sans-serif; background: #f2f3f5; color: #2f343d; display: grid; place-items: center; min-height: 100vh; margin: 0;"><main style="width: min(480px, 90vw); background: white; padding: 36px; border-radius: 6px;"><h1 style="margin-top: 0; font-size: 24px;">Inumio is updating</h1><p>Chat is briefly unavailable while this workspace is updated. Your messages and files are safe.</p><p>This page will return to Inumio automatically when it is ready.</p></main></body></html>';
  let maintenancePage = maintenanceFallback;
  try {
    maintenancePage = fs.readFileSync(path.join(config.publicDir, 'updating.html'), 'utf8');
  } catch {
    // Keep the self-contained fallback if the page asset is unavailable.
  }
  let maintenanceMark: Buffer | undefined;
  try {
    maintenanceMark = fs.readFileSync(path.join(config.publicDir, 'brand', 'inumio-mark-512.png'));
  } catch {
    // The maintenance page still works if the product mark is unavailable.
  }

  function maintenanceResponse(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): void {
    if (
      url.pathname === '/brand/inumio-mark-512.png' &&
      maintenanceMark &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'image/png',
        'Content-Length': String(maintenanceMark.length),
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : maintenanceMark);
      return;
    }
    const maintenanceAsset =
      url.pathname === '/aperture.css'
        ? { file: 'aperture.css', type: 'text/css; charset=utf-8' }
        : url.pathname === '/layout-boot.js'
          ? { file: 'layout-boot.js', type: 'text/javascript; charset=utf-8' }
          : url.pathname === '/favicon.ico'
            ? { file: 'favicon.ico', type: 'image/x-icon' }
            : url.pathname === '/brand/favicon-32x32.png'
              ? { file: 'brand/favicon-32x32.png', type: 'image/png' }
              : url.pathname === '/brand/apple-touch-icon.png'
                ? { file: 'brand/apple-touch-icon.png', type: 'image/png' }
                : undefined;
    if (maintenanceAsset && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const body = fs.readFileSync(path.join(config.publicDir, maintenanceAsset.file));
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': maintenanceAsset.type,
          'Content-Length': String(body.length),
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      } catch {
        // Fall through to the normal maintenance response when the asset is absent.
      }
    }
    const api = url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname === '/mcp';
    const acceptsHtml = String(req.headers.accept ?? '').includes('text/html');
    if (!api && acceptsHtml) {
      const body = Buffer.from(maintenancePage, 'utf8');
      res.writeHead(503, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Retry-After': '5',
        Refresh: '5',
        'X-Robots-Tag': 'noindex',
      });
      if (req.method !== 'HEAD') res.end(body);
      else res.end();
      return;
    }
    if (!api) {
      const body = 'Inumio is updating. Try again shortly.\n';
      res.writeHead(503, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body)),
        'Cache-Control': 'no-store',
        'Retry-After': '5',
      });
      if (req.method !== 'HEAD') res.end(body);
      else res.end();
      return;
    }
    json(
      res,
      503,
      { error: 'Inumio is updating. Try again shortly.', code: 'updating' },
      { 'Retry-After': '5' },
    );
  }

  async function handler(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const started = Date.now();
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      json(res, 400, { error: 'bad request' });
      return;
    }
    resolvedClientAddresses.set(req, resolveClientAddress(req, trustedProxies));
    try {
      if (gateActive() && !(url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD'))) {
        maintenanceResponse(req, res, url);
        return;
      }
      if (setupRequired(db) && url.pathname === '/mcp') {
        json(res, 409, {
          error: 'this installation is waiting for setup',
          code: 'setup_required',
        });
        return;
      }

      if (url.pathname === '/mcp') {
        const settings = effectiveAiSettings(db);
        const ai = runtimeAiConfig(db, config.ai);
        const configured = mcpToken(ai);
        const authorization = req.headers.authorization;
        const bearer = typeof authorization === 'string' && authorization.startsWith('Bearer ')
          ? authorization.slice('Bearer '.length).trim()
          : '';
        const headerToken = req.headers['x-mcp-token'];
        const supplied = bearer || (typeof headerToken === 'string' ? headerToken : '');
        if (!mcpEnabled(settings) || !configured || supplied !== configured) {
          json(res, 401, mcpDenied());
          return;
        }
        let body: McpRequest;
        try {
          body = (await readJson(req, config.maxBodyBytes)) as McpRequest;
        } catch {
          json(res, 400, mcpDenied(null, 'Invalid JSON'));
          return;
        }
        const outcome = handleMcp(body, ai, settings, config.version);
        if (outcome.payload === null) {
          res.writeHead(outcome.status);
          res.end();
        } else {
          json(res, outcome.status, outcome.payload);
        }
        return;
      }

      if (await handleApi(req, res, url)) return;

      const customEmojiServe = /^\/emoji-custom\/([^/]+)$/.exec(url.pathname);
      if (customEmojiServe && (req.method === 'GET' || req.method === 'HEAD')) {
        currentUser(req);
        const id = decodePart(customEmojiServe[1]);
        const fileInfo = getCustomEmojiFile(db, id);
        if (!fileInfo) throw new HttpError(404, 'custom emoji not found');
        const file = path.join(customEmojiDir(), fileInfo.file);
        if (!file.startsWith(`${customEmojiDir()}${path.sep}`)) {
          throw new HttpError(404, 'custom emoji not found');
        }
        // The client appends ?v=<updated_at>, so a replaced emoji gets a new URL and
        // the old one can stay in the browser cache indefinitely.
        sendFile(req, res, file, {
          cacheControl: PRIVATE_IMMUTABLE_CACHE,
          headers: {
            'Content-Type': fileInfo.mime,
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(id)}`,
          },
        });
        return;
      }

      const uploadServe = /^\/uploads\/([^/]+)$/.exec(url.pathname);
      if (uploadServe && (req.method === 'GET' || req.method === 'HEAD')) {
        const user = currentUser(req);
        const upload = getUploadForUser(db, user.id, decodePart(uploadServe[1]));
        if (!upload) throw new HttpError(404, 'file not found');
        // An unattached upload is a pending draft: only its uploader may read it before
        // it becomes part of a message (at which point the room membership rule applies).
        if (!isUploadAttached(db, upload.id) && upload.userId !== user.id) {
          throw new HttpError(404, 'file not found');
        }
        const file = path.join(config.uploadsDir, upload.storedName);
        if (!file.startsWith(`${config.uploadsDir}${path.sep}`)) {
          throw new HttpError(404, 'file not found');
        }
        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(file);
        } catch {
          json(res, 404, { error: 'file not found' });
          return;
        }
        const download = url.searchParams.get('download') === '1';
        const inline = !download && /^image\/(png|jpe?g|gif|webp)$/i.test(upload.mime);
        const disposition = inline ? 'inline' : 'attachment';
        // Stored uploads are write-once: the bytes behind an id never change, so
        // the URL is immutable and these validators can never go stale for a
        // live upload. Long immutable caching plus conditional revalidation keeps
        // repeat room visits off the wire; Accept-Ranges lets media elements
        // (and their range requests) reuse the cached copy instead of refetching.
        const validators = cacheValidators(stat, upload.storedName);
        const cacheControl = PRIVATE_IMMUTABLE_CACHE;
        if (requestNotModified(req, validators)) {
          res.writeHead(304, {
            ...SECURITY_HEADERS,
            'Cache-Control': cacheControl,
            ETag: validators.etag,
            'Last-Modified': validators.lastModified,
          });
          res.end();
          return;
        }
        const range = parseByteRange(req.headers.range, stat.size);
        if (range === 'unsatisfiable') {
          res.writeHead(416, {
            ...SECURITY_HEADERS,
            'Content-Type': upload.mime,
            'Content-Range': `bytes */${stat.size}`,
            'Cache-Control': cacheControl,
            ETag: validators.etag,
            'Last-Modified': validators.lastModified,
          });
          res.end();
          return;
        }
        res.writeHead(range ? 206 : 200, {
          ...SECURITY_HEADERS,
          'Content-Type': upload.mime,
          'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(upload.filename)}`,
          'Cache-Control': cacheControl,
          'Accept-Ranges': 'bytes',
          ETag: validators.etag,
          'Last-Modified': validators.lastModified,
          ...(range
            ? {
                'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
                'Content-Length': range.end - range.start + 1,
              }
            : { 'Content-Length': stat.size }),
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(
          file,
          range ? { start: range.start, end: range.end } : undefined,
        );
        stream.on('error', () => res.destroy());
        stream.pipe(res);
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const { pathname } = url;
        if (pathname === '/setup') {
          if (!setupRequired(db)) {
            redirect(res, '/');
            return;
          }
          sendFile(req, res, path.join(config.publicDir, 'setup.html'), {
            headers: {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
            },
          });
          return;
        }
        if (
          setupRequired(db) &&
          (pathname === '/' ||
            pathname === '/login' ||
            pathname === '/register' ||
            pathname.startsWith('/channel/') ||
            pathname.startsWith('/direct/') ||
            pathname.startsWith('/join/') ||
            pathname === '/directory' ||
            pathname === '/image-playground' ||
            pathname === '/community-gallery' ||
            pathname === '/ai-setup')
        ) {
          redirect(res, '/setup');
          return;
        }
        if (pathname === '/ai-setup') {
          const { user } = authenticateRequest(db, req, config);
          if (!user) {
            redirect(res, '/login');
            return;
          }
          if (user.role !== 'admin' || passwordChangePending(req)) {
            redirect(res, '/');
            return;
          }
          sendFile(req, res, path.join(config.publicDir, 'ai-setup.html'), {
            headers: {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
            },
          });
          return;
        }
        if (pathname === '/register') {
          if (!registrationsEnabled(db)) {
            redirect(res, '/login');
            return;
          }
          sendFile(req, res, path.join(config.publicDir, 'register.html'), {
            headers: {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
            },
          });
          return;
        }
        if (
          pathname === '/' ||
          pathname === '/login' ||
          pathname.startsWith('/channel/') ||
          pathname.startsWith('/direct/') ||
          pathname.startsWith('/join/') ||
          pathname === '/directory' ||
          pathname === '/image-playground' ||
          pathname === '/community-gallery'
        ) {
          sendFile(req, res, path.join(config.publicDir, 'index.html'));
          return;
        }
        if (pathname === '/styles.css') {
          sendFile(req, res, path.join(config.publicDir, 'styles.css'));
          return;
        }
        if (pathname === '/aperture.css') {
          sendFile(req, res, path.join(config.publicDir, 'aperture.css'));
          return;
        }
        if (pathname === '/layout-boot.js') {
          sendFile(req, res, path.join(config.publicDir, 'layout-boot.js'));
          return;
        }
        // Product mark assets are public before login and before setup is complete.
        if (pathname.startsWith('/brand/')) {
          const file = safeJoin(path.join(config.publicDir, 'brand'), pathname.slice('/brand'.length));
          if (file) {
            sendFile(req, res, file);
            return;
          }
        }
        if (pathname.startsWith('/fonts/')) {
          const file = safeJoin(path.join(config.publicDir, 'fonts'), pathname.slice('/fonts'.length));
          if (file) {
            sendFile(req, res, file, { cacheControl: PUBLIC_DAY_CACHE });
            return;
          }
        }
        // Notification sounds. Committed under public/sounds/ and immutable for a day,
        // exactly like the fonts; the catalog in src/shared/sounds.ts names the files.
        if (pathname.startsWith('/sounds/')) {
          const file = safeJoin(path.join(config.publicDir, 'sounds'), pathname.slice('/sounds'.length));
          if (file) {
            sendFile(req, res, file, { cacheControl: PUBLIC_DAY_CACHE });
            return;
          }
        }
        // The generated standard emoji catalog and sprite sheets. Immutable assets; the
        // client adds ?v=<catalog version>, so a rebuild is a new sprite URL.
        if (pathname.startsWith('/emoji/')) {
          const file = safeJoin(path.join(config.publicDir, 'emoji'), pathname.slice('/emoji'.length));
          if (file) {
            // Sprite sheets are immutable; the catalog is revalidated so a rebuild is seen.
            sendFile(req, res, file, {
              cacheControl: pathname.endsWith('/catalog.json')
                ? 'no-cache'
                : PUBLIC_IMMUTABLE_CACHE,
            });
            return;
          }
        }
        if (pathname.startsWith('/assets/')) {
          const file = safeJoin(config.clientDir, pathname.slice('/assets'.length));
          if (file) {
            sendFile(req, res, file);
            return;
          }
        }
        // The client imports the shared password policy at runtime; tsc emits it beside
        // the client bundle, but the browser resolves the relative import to /shared/.
        if (pathname.startsWith('/shared/')) {
          const file = safeJoin(
            path.join(config.clientDir, '..', 'shared'),
            pathname.slice('/shared'.length),
          );
          if (file) {
            sendFile(req, res, file);
            return;
          }
        }
        if (pathname === '/favicon.ico') {
          const favicon = path.join(config.publicDir, 'favicon.ico');
          if (fs.existsSync(favicon)) {
            sendFile(req, res, favicon);
          } else {
            res.writeHead(204, SECURITY_HEADERS);
            res.end();
          }
          return;
        }
      }

      if (
        (req.method === 'GET' || req.method === 'HEAD') &&
        acceptsHtml(req) &&
        !keepsAssetMiss(url.pathname)
      ) {
        sendNotFoundPage(req, res, url.pathname);
        return;
      }

      json(res, 404, { error: 'not found' });
    } catch (error) {
      if (error instanceof HttpError) {
        const headers: Record<string, string> = {};
        if (error.retryAfterSeconds !== undefined) {
          headers['Retry-After'] = String(error.retryAfterSeconds);
        }
        json(
          res,
          error.status,
          {
            ...(error.details ?? {}),
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.fields ? { fields: error.fields } : {}),
          },
          headers,
        );
      } else if (error instanceof UploadError) {
        json(res, error.status, { error: error.message, code: error.code });
      } else if (error instanceof UpdateControlError) {
        json(res, error.status ?? 502, {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
        });
      } else if (error instanceof SetupError) {
        json(res, error.status, {
          error: error.message,
          code: error.code,
          ...(error.fields ? { fields: error.fields } : {}),
        });
      } else if (error instanceof ImageWorkflowError) {
        // A graph this build cannot run is a server-side defect, and its message names the
        // node at fault, which is exactly what an administrator needs to see.
        console.error('image workflow failed', error);
        json(res, 500, { error: error.message });
      } else {
        console.error('request failed', error);
        if (!res.headersSent) json(res, 500, { error: 'internal server error' });
        else res.destroy();
      }
    } finally {
      if (config.logRequests) {
        console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
      }
    }
  }

  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  server.on('upgrade', (req, socket, head) => {
    if (gateActive()) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (setupRequired(db)) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    realtime.handleUpgrade(req, socket, head);
  });

  let backupHook: BackupSnapshotHook | undefined;
  if (config.backupHookSocket) {
    backupHook = new BackupSnapshotHook({
      socketPath: config.backupHookSocket,
      ...(config.backupHookGroup ? { socketGroup: config.backupHookGroup } : {}),
      stagingRoot: path.join(path.dirname(config.dbPath), 'backup-staging'),
      dbPath: config.dbPath,
      uploadsDir: config.uploadsDir,
      aiEnvFile: config.aiEnvFile,
      version: config.version,
      gate: fileMutationGate,
      gateActive,
    });
    try {
      await backupHook.start();
    } catch (error) {
      backupHook = undefined;
      db.close();
      throw error;
    }
  }

  return {
    server,
    db,
    config,
    realtime,
    typing,
    applied,
    port(): number {
      const address = server.address() as AddressInfo | null;
      return address ? address.port : 0;
    },
    async close(): Promise<void> {
      clearInterval(updateAutoCheckTimer);
      clearInterval(imagePreviewSweepTimer);
      if (gateTimer) clearInterval(gateTimer);
      typing.close();
      presence.close();
      realtime.close();
      if (server.listening) {
        // close() waits for active sockets; drop them first so a shutdown cannot hang on
        // an idle keep-alive or an upgraded connection.
        server.closeIdleConnections();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (backupHook) await backupHook.close();
      db.close();
    },
  };
}
