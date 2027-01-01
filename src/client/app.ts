import type {
  AccountSecurity,
  AdminUser,
  ChannelFile,
  ChannelFilesSurface,
  DirectoryChannel,
  DirectorySnapshot,
  InviteContext,
  Message,
  MessageAttachment,
  MessageReceipt,
  NotificationPayload,
  NotificationRecord,
  NotificationSettings,
  PresenceStatus,
  PruneAuthor,
  PruneResult,
  PruneSurface,
  PublicUser,
  Room,
  RoomInviteLink,
  RoomMember,
  RoomMembersSurface,
  RoomNotificationSetting,
  RoomUpdate,
  AdminRoomSummary,
  SearchHit,
  SocketEvent,
  TypingState,
  TypingUser,
  CustomEmoji,
  UploadInfo,
  UserState,
} from '../shared/types.js';
import { passwordProblem } from '../shared/password.js';
import {
  evaluateAiCapabilities,
  type AiCapabilityId,
  type AiCapabilityState,
} from '../shared/ai-capabilities.js';
import {
  MESSAGE_COUNTER_VISIBLE_AT,
  MESSAGE_MAX,
  messageCharacterCount,
  messageGroupPositions,
  messageLengthProblem,
  type MessageGroupPosition,
} from '../shared/messages.js';
import { MAX_ATTACHMENTS_PER_MESSAGE } from '../shared/uploads.js';
import {
  DEFAULT_SOUND,
  formatDuration,
  soundById,
  SOUND_NONE,
  type SoundDefinition,
} from '../shared/sounds.js';
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_MAX,
  FONT_SIZE_STORAGE_KEY,
  fontSizeScale,
  nextFontSize,
  parseFontSize,
  type FontSizePercent,
} from '../shared/font-size.js';
import {
  buildEmojiIndex,
  DEFAULT_EMOJI_DISPLAY,
  DEFAULT_PICKER_CUSTOM_EMOJI_SIZE,
  EMOJI_SIZE_PRESETS,
  emojiAliasLabel,
  emojiChoices,
  emojiDisplayName,
  emojiDisplaySize,
  emojiInsertText,
  emojiSizePresetFor,
  emojiTokenBeforeCaret,
  normalizeEmojiName,
  rankEmojiMatches,
  splitAliasInput,
  tokenizeEmoji,
  type EmojiCatalog,
  type EmojiDisplaySize,
  type EmojiEntry,
  type EmojiIndex,
  type EmojiSizePresetDefinition,
} from '../shared/emoji.js';
import { isJoined } from './room-join.js';
import { landingRoom } from './landing.js';
import { safeRenderUrl } from './safe-url.js';
import {
  createPasskeyCredential,
  getPasskeyCredential,
  passkeyConditionalAvailable,
  passkeyErrorMessage,
  passkeysSupported,
} from './passkeys.js';
import type {
  PasskeyAssertionResponseJSON,
  PasskeyCreationOptions,
  PasskeyInfo,
  PasskeyRequestOptions,
} from '../shared/passkeys.js';
import {
  IMAGE_VIEWER_MAX_SCALE,
  IMAGE_VIEWER_ZOOM_STEP,
  fitImageViewerTransform,
  imageViewerFitScale,
  imageViewerRotatedSize,
  panImageViewer,
  resizeImageViewer,
  rotateImageViewer,
  zoomImageViewer,
  type ImageViewerPoint,
  type ImageViewerRotation,
  type ImageViewerSize,
  type ImageViewerTransform,
} from './image-viewer-geometry.js';
import {
  cameraScreenNaturalLandscape,
  cameraRotationTransform,
  cameraCaptureRotation,
  cameraPreviewRotation,
  composeCameraGeometry,
  exifOrientationRotation,
  exifOrientationTransform,
  normalizeCameraAngle,
  readJpegExifOrientation,
  resolveCameraScreenAngle,
  stripJpegExif,
  type CameraPhotoGeometry,
  type CameraScreenState,
} from './camera-orientation.js';
import {
  REGISTRATION_RESUME_KEY,
  type RegistrationAdminState,
  type PendingRegistration,
} from '../shared/registration.js';
import type {
  ImagePlaygroundAdminPayload,
  ImagePlaygroundBootstrap,
  ImagePlaygroundGallery,
  ImagePlaygroundImage,
  ImagePlaygroundOptions,
  ImagePlaygroundSavePlan,
  ImagePlaygroundSaveResponse,
  ImageResolutionPreset,
  ImageServiceCheck,
  ImageWorkflowLimits,
  ImageWorkflowOverrides,
  ImageWorkflowProfile,
  ImageWorkflowSettings,
  ImageWorkflowTestResult,
  CheckpointShape,
  ComfyResources,
  ModelFamily,
  RecommendedSettings,
} from '../shared/image-playground.js';
import {
  COMMUNITY_GALLERY_SORTS,
  type CommunityGalleryAdminItem,
  type CommunityGalleryAdminPayload,
  type CommunityGalleryCard,
  type CommunityGalleryEvent,
  type CommunityGalleryListing,
  type CommunityGallerySort,
  type CommunityGalleryStatus,
  type CommunityGalleryVote,
  type CommunityGalleryVoteSummary,
} from '../shared/community-gallery.js';
import {
  checkedUpgradePath,
  type AdminUpdatesView,
  type UpdateControllerView,
  type UpdateHistoryView,
  type UpdatePathPreparationView,
  type UpdateJobView,
  type UpdatePreparationView,
  type UpdateRelease,
  type UpdateUploadView,
} from '../shared/updater.js';
import { typingNames } from '../shared/typing.js';
import type { LayoutMode, LayoutPreference } from '../shared/layout.js';
import { initLayout, type LayoutController } from './layout.js';
import { ReconnectSchedule } from './reconnect-schedule.js';
import { mergeMessageHistory } from './message-sync.js';
import {
  isSafeHref,
  parseMarkdown,
  parsePlainText,
  parseRichText,
  type MarkdownBlock,
  type RichToken,
} from '../shared/richtext.js';

class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly payload: Record<string, unknown> | undefined;
  constructor(
    status: number,
    message: string,
    code?: string,
    payload?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

interface AiSettingDef {
  id: string;
  section: string;
  type: 'boolean' | 'number' | 'string' | 'select';
  label: string;
  description: string;
  defaultValue: boolean | number | string;
  values?: string[];
  env: string | null;
  secret: boolean;
}

interface ChatMediaSettings {
  allowImages: boolean;
  allowVideo: boolean;
  allowText: boolean;
  optimizeImages: boolean;
  maxEmbedBytes: number;
  maxUploadBytes: number;
}

interface WorkspaceTimezone {
  timezone: string;
  zones: string[];
}

interface RoomAiState {
  declared: boolean;
  enabled: boolean;
  gating: 'gated' | 'gateless';
  allowed: string[];
  effort: 'default' | 'low' | 'medium' | 'high';
  temp: number | null;
}

interface RoomAiPayload {
  state: RoomAiState;
  defaults: { enabled: boolean; gating: 'gated' | 'gateless'; effort: string };
  canEdit: boolean;
  members?: Array<{ username: string; displayName: string }>;
  agent: { exists: boolean; username: string; displayName: string };
}

interface RoomInfoPayload {
  room: Room;
  canEdit: boolean;
  owner: PublicUser | null;
  members: PublicUser[];
  users: PublicUser[];
}

interface AdminModelState {
  models: string[];
  engineModel: string;
  configuredModel: string;
  effectiveModel: string;
  selection: string;
  source: 'selection' | 'default';
  reachable: boolean;
  detail: string;
}

interface FieldCheck {
  verdict: 'valid' | 'invalid' | 'unknown' | 'empty';
  detail: string;
  status?: number;
  ms: number;
}

interface AiSettingsPayload {
  sections: string[];
  settings: AiSettingDef[];
  values: Record<string, unknown>;
  secrets: Record<string, boolean>;
  /** Where the effective secret comes from; the value itself is never sent. */
  secretSources?: Record<string, 'env' | 'stored' | 'none'>;
  /** Whether a fallback key is saved in the database, even when the env wins. */
  secretStored?: Record<string, boolean>;
  /** The bot account behind the wizard; no credential is ever included. */
  agent?: {
    exists: boolean;
    username: string;
    displayName: string;
    aliases: string;
  };
  /** True when the wizard has left the agent on, named and vision-enabled. */
  agentReady?: boolean;
  /** Readiness and unmet prerequisites for the capability switches. */
  capabilities?: Record<string, AiCapabilityState>;
  /** Environment fallbacks the form needs to judge readiness before saving. */
  environment?: { engineBaseUrl?: string };
}

interface SessionView {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

interface ServerInfo {
  ok: boolean;
  name: string;
  version: string;
  instanceId: string;
  startedAt: string;
  pid: number;
  restartMode: 'spawn' | 'exit';
}

interface ClientSettings {
  detailedReadReceipts: boolean;
  markdownEnabled: boolean;
}

/** Which Aperture screen the phone shell is showing. Desktop CSS ignores it. */
type ApertureView =
  | 'chats'
  | 'room'
  | 'directory'
  | 'image-playground'
  | 'community-gallery';

type ApertureRoomFilter = 'all' | 'unread' | 'channels' | 'direct';

/** One attachment shown in the optimistic upload message before the server answers. */
interface UploadDraftFile {
  name: string;
  mime: string;
  /** Local object URL for an image or video preview; revoked when the draft ends. */
  previewUrl?: string;
}

/**
 * The message the uploader is about to post. It renders in the chat immediately so a
 * slow upload or server-side image optimization never looks like a dead send button.
 */
interface UploadDraft {
  roomId: string;
  caption: string;
  files: UploadDraftFile[];
  /** How many files the server has accepted so far, for the multi-file status line. */
  uploadedCount: number;
  /** True once every file is uploaded and the message post is in flight. */
  posting: boolean;
}

interface State {
  user?: PublicUser;
  /** Live profile plus presence, keyed by user id; updated by ready/presence frames. */
  userStates: Map<string, UserState>;
  mustChangePassword: boolean;
  recoveryCodesRemaining: number;
  forcedPassword: boolean;
  /** The page font-size preference, restored from this browser on load. */
  fontSize: FontSizePercent;
  /** The Aperture phone/tablet view; the same DOM and state drive every layout. */
  apertureView: ApertureView;
  /** True while the tablet portrait room-list overlay is open. */
  apertureRoomListOpen: boolean;
  /** Client-side Chats filter: All, Unread, Rooms or Direct. */
  apertureRoomFilter: ApertureRoomFilter;
  /** The last room open in Aperture, so Chats can restore it after a pane. */
  lastApertureRoomId?: string;
  rooms: Room[];
  room?: Room;
  /** The Directory page rows, loaded from GET /api/directory. */
  directoryChannels: DirectoryChannel[];
  /** Whether a channel available to this viewer is newer than their last Directory visit. */
  directoryHasNew: boolean;
  /** True while the main canvas is showing the Directory instead of a room. */
  directoryOpen: boolean;
  directoryQuery: string;
  /** True while the main canvas is showing the Image Playground. */
  imagePlaygroundOpen: boolean;
  /** Page bootstrap: availability, limit, counts and the sampled recent images. */
  imagePlayground?: ImagePlaygroundBootstrap;
  /** The full private gallery, loaded only when its view is opened. */
  imagePlaygroundGallery?: ImagePlaygroundGallery;
  /** The current preview, saved or still waiting for the explicit Save action. */
  imagePlaygroundResult?: ImagePlaygroundImage;
  /** Whether a long generated-result prompt is currently expanded. */
  imagePlaygroundPromptExpanded: boolean;
  imagePlaygroundGenerating: boolean;
  imagePlaygroundSaving: boolean;
  imagePlaygroundFullOpen: boolean;
  imagePlaygroundLoaded: boolean;
  /** Invalidates asynchronous image responses when the signed-in account changes. */
  imagePlaygroundEpoch: number;
  /** Whether the top-bar icon should be shown, plus the unread hint and share policy. */
  communityGalleryStatus?: CommunityGalleryStatus;
  /** The cards currently rendered on the Community Gallery page. */
  communityGalleryItems: CommunityGalleryCard[];
  /** The snapshot marker from the listing the page last rendered. */
  communityGalleryMarker: number;
  /** The sort mode the open page is using; a live refresh must never reorder it. */
  communityGallerySort?: CommunityGallerySort;
  communityGalleryLoaded: boolean;
  communityGalleryLoading: boolean;
  communityGalleryError?: string;
  communityGalleryOpen: boolean;
  /** Invalidates asynchronous gallery responses when the signed-in account changes. */
  communityGalleryEpoch: number;
  adminCommunityGallery?: CommunityGalleryAdminPayload;
  adminImagePlayground?: ImagePlaygroundAdminPayload;
  adminImageCheck?: ImageServiceCheck;
  messages: Message[];
  hasMore: boolean;
  loadingOlder: boolean;
  /** Search navigation target: the message to reveal after the room's history loads. */
  pendingMessageFocus?: { roomId: string; messageId: string };
  socket?: WebSocket;
  subscribedRooms: Set<string>;
  /** The room this socket last reported as actively viewed, or null/undefined when none. */
  viewingReportedRoomId?: string | null;
  /** The latest server snapshot of each room's typing line, keyed by room id. */
  typingByRoom: Map<string, TypingUser[]>;
  /** The room we last told the server this person is typing in. */
  typingSentRoomId?: string;
  typingLastSentAt: number;
  typingIdleTimer?: number;
  stopping: boolean;
  toastTimer?: number;
  adminRooms: AdminRoomSummary[];
  adminUsers: AdminUser[];
  adminEditingUser?: AdminUser;
  adminRoom?: AdminRoomSummary;
  adminMembers: PublicUser[];
  adminRegistrations: RegistrationAdminState;
  pendingRegistrations: number;
  adminAi?: AiSettingsPayload;
  adminBotId?: string;
  adminModels?: AdminModelState;
  adminChatMedia?: { settings: ChatMediaSettings; maxUploadBytes: number };
  adminTimezone?: WorkspaceTimezone;
  /** Server-side Detailed Read Receipts switch; default on. */
  detailedReadReceipts: boolean;
  adminDetailedReadReceipts?: boolean;
  /** Server-side Markdown rendering switch; default on. */
  markdownEnabled: boolean;
  adminMarkdownEnabled?: boolean;
  serverInfo?: ServerInfo;
  adminUpdates?: AdminUpdatesView;
  adminUpdateControl?: UpdateControllerView;
  /** Checked release offered by the updater, for the admin menu and notifications. */
  availableUpdate?: { version: string; releaseId: string };
  media: ChatMediaSettings;
  adminAiChecks: Record<string, FieldCheck>;
  adminAiTimers: Record<string, number>;
  pendingUpload?: UploadInfo;
  uploadDraft?: UploadDraft;
  uploading: boolean;
  searchTimer?: number;
  /** The account's notification settings, loaded at start and kept current by saves. */
  notificationSettings: NotificationSettings;
  /** The generated standard catalog, loaded at start. */
  emojiCatalog?: EmojiCatalog;
  /** Shortcode index across the standard catalog plus the live custom set. */
  emojiIndex: EmojiIndex;
  /** One row per primary shortcode, for the picker and typeahead. */
  emojiChoicesList: EmojiEntry[];
  emojiRecent: string[];
  emojiMatches: EmojiEntry[];
  emojiActive: number;
  emojiPickerCategory: string;
  emojiPickerQuery: string;
  customEmojis: CustomEmoji[];
  emojiLimits?: { maxBytes: number; maxDimension: number; maxAliases: number };
  adminEmojis: CustomEmoji[];
  adminEmojiFilter: string;
  adminEditingEmoji?: CustomEmoji;
  /** Workspace emoji boxes; loaded at start and pushed by `emoji_display_changed`. */
  emojiDisplay: EmojiDisplaySize;
  emojiDisplayPresets: readonly EmojiSizePresetDefinition[];
  emojiDisplayLimits: { min: number; max: number };
}

const state: State = {
  userStates: new Map(),
  mustChangePassword: false,
  recoveryCodesRemaining: 0,
  forcedPassword: false,
  fontSize: DEFAULT_FONT_SIZE,
  apertureView: 'chats',
  apertureRoomListOpen: false,
  apertureRoomFilter: 'all',
  rooms: [],
  directoryChannels: [],
  directoryHasNew: false,
  directoryOpen: false,
  directoryQuery: '',
  imagePlaygroundOpen: false,
  imagePlaygroundPromptExpanded: false,
  imagePlaygroundGenerating: false,
  imagePlaygroundSaving: false,
  imagePlaygroundFullOpen: false,
  imagePlaygroundLoaded: false,
  imagePlaygroundEpoch: 0,
  communityGalleryItems: [],
  communityGalleryMarker: 0,
  communityGalleryLoaded: false,
  communityGalleryLoading: false,
  communityGalleryOpen: false,
  communityGalleryEpoch: 0,
  messages: [],
  hasMore: false,
  loadingOlder: false,
  subscribedRooms: new Set(),
  typingByRoom: new Map(),
  typingLastSentAt: 0,
  stopping: false,
  adminRooms: [],
  adminUsers: [],
  adminMembers: [],
  adminRegistrations: { enabled: false, pending: [], declined: [], pendingCount: 0 },
  pendingRegistrations: 0,
  adminAiChecks: {},
  adminAiTimers: {},
  detailedReadReceipts: true,
  markdownEnabled: true,
  media: {
    allowImages: true,
    allowVideo: true,
    allowText: true,
    optimizeImages: false,
    maxEmbedBytes: 5 * 1024 * 1024,
    maxUploadBytes: 10 * 1024 * 1024,
  },
  uploading: false,
  notificationSettings: { desktopEnabled: true, alertLevel: 'all', sound: DEFAULT_SOUND, volume: 80 },
  emojiIndex: new Map(),
  emojiChoicesList: [],
  emojiRecent: [],
  emojiMatches: [],
  emojiActive: -1,
  emojiPickerCategory: 'recent',
  emojiPickerQuery: '',
  customEmojis: [],
  adminEmojis: [],
  adminEmojiFilter: '',
  emojiDisplay: DEFAULT_EMOJI_DISPLAY,
  emojiDisplayPresets: EMOJI_SIZE_PRESETS,
  emojiDisplayLimits: { min: 8, max: 128 },
};

/**
 * Which live message frames have reached this tab since it opened. A history request in
 * flight must keep anything that arrived after it started, or a reconnect/room-open race
 * would silently erase the new message from the window.
 */
let liveMessageFrame = 0;
const liveMessageFrames = new Map<string, number>();

function liveMessagesSince(sequence: number): Message[] {
  return state.messages.filter(
    (message) => (liveMessageFrames.get(message.id) ?? 0) > sequence,
  );
}

/** Initialized once the DOM refs are in place; the boot script already painted. */
let apertureLayout: LayoutController | undefined;

function $<T extends Element>(selector: string): T {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`missing element: ${selector}`);
  return element as T;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** A successful sign-in retires any registration recovery codes left in this tab. */
function clearRegistrationResume(): void {
  try {
    window.sessionStorage.removeItem(REGISTRATION_RESUME_KEY);
  } catch {
    // Storage may be unavailable; nothing to clear in that case.
  }
}

const loginView = $<HTMLDivElement>('#login');
const appView = $<HTMLDivElement>('#app');
const connectionBanner = $<HTMLDivElement>('#connection-banner');
const connectionReconnect = $<HTMLButtonElement>('#connection-reconnect');
const loginForm = $<HTMLFormElement>('#login-form');
const loginError = $<HTMLParagraphElement>('#login-error');
const loginSubmit = $<HTMLButtonElement>('#login-submit');
const loginUsername = $<HTMLInputElement>('#login-username');
const loginPassword = $<HTMLInputElement>('#login-password');
const loginPasskeyRow = $<HTMLDivElement>('#login-passkey-row');
const loginPasskey = $<HTMLButtonElement>('#login-passkey');
const loginRecoverToggle = $<HTMLButtonElement>('#login-recover-toggle');
const loginRegisterLink = $<HTMLAnchorElement>('#login-register-link');

/**
 * Conditional (autofill) passkey sign-in is passive: it stays armed while the login view
 * is visible and is silently cancelled whenever the user chooses another path. These
 * variables track that single in-flight request and its generation so a late result from
 * an aborted request can never sign in.
 */
let conditionalPasskeyController: AbortController | undefined;
let conditionalPasskeyActive = false;
let conditionalPasskeyGeneration = 0;
let conditionalPasskeyArmed: (() => void) | undefined;
const sidebarVersion = $<HTMLParagraphElement>('#sidebar-version');
const sidebarVersionText = $<HTMLSpanElement>('#sidebar-version-text');
const recoverForm = $<HTMLFormElement>('#recover-form');
const recoverUsername = $<HTMLInputElement>('#recover-username');
const recoverCode = $<HTMLInputElement>('#recover-code');
const recoverPassword = $<HTMLInputElement>('#recover-password');
const recoverConfirm = $<HTMLInputElement>('#recover-confirm');
const recoverError = $<HTMLParagraphElement>('#recover-error');
const recoverSubmit = $<HTMLButtonElement>('#recover-submit');
const recoverBack = $<HTMLButtonElement>('#recover-back');
const roomList = $<HTMLDivElement>('#room-list');
const directoryButton = $<HTMLButtonElement>('#directory-button');
const directoryPane = $<HTMLElement>('#directory-pane');
const directoryList = $<HTMLDivElement>('#directory-list');
const directoryCount = $<HTMLParagraphElement>('#directory-count');
const directoryNudge = $<HTMLDivElement>('#directory-nudge');
const directorySearch = $<HTMLInputElement>('#directory-search');
const imagePlaygroundButton = $<HTMLButtonElement>('#image-playground-button');
const imagePlaygroundPane = $<HTMLElement>('#image-playground-pane');
const imagePlaygroundHome = $<HTMLDivElement>('#image-playground-home');
const imagePlaygroundFull = $<HTMLElement>('#image-playground-full');
const imagePlaygroundUnavailable = $<HTMLParagraphElement>('#image-playground-unavailable');
const imagePlaygroundForm = $<HTMLFormElement>('#image-playground-form');
const imagePlaygroundPrompt = $<HTMLTextAreaElement>('#image-playground-prompt');
const imagePlaygroundCounter = $<HTMLSpanElement>('#image-playground-counter');
const imagePlaygroundSeed = $<HTMLInputElement>('#image-playground-seed');
const imagePlaygroundAdvanced = $<HTMLDetailsElement>('#image-playground-advanced');
const imagePlaygroundAdvancedState = $<HTMLSpanElement>('#image-playground-advanced-state');
const imagePlaygroundAdvancedNote = $<HTMLParagraphElement>('#image-playground-advanced-note');
const imagePlaygroundAdvancedReset = $<HTMLButtonElement>('#image-playground-advanced-reset');
const imagePlaygroundResolutions = $<HTMLDivElement>('#image-playground-resolutions');
const imagePlaygroundWidth = $<HTMLInputElement>('#image-playground-width');
const imagePlaygroundHeight = $<HTMLInputElement>('#image-playground-height');
const imagePlaygroundSteps = $<HTMLInputElement>('#image-playground-steps');
const imagePlaygroundStepsRange = $<HTMLInputElement>('#image-playground-steps-range');
const imagePlaygroundCfg = $<HTMLInputElement>('#image-playground-cfg');
const imagePlaygroundCfgRange = $<HTMLInputElement>('#image-playground-cfg-range');
const imagePlaygroundDenoise = $<HTMLInputElement>('#image-playground-denoise');
const imagePlaygroundDenoiseRange = $<HTMLInputElement>('#image-playground-denoise-range');
const imagePlaygroundSampler = $<HTMLSelectElement>('#image-playground-sampler');
const imagePlaygroundScheduler = $<HTMLSelectElement>('#image-playground-scheduler');
const imagePlaygroundNegative = $<HTMLTextAreaElement>('#image-playground-negative');
const imagePlaygroundGenerate = $<HTMLButtonElement>('#image-playground-generate');
const imagePlaygroundStatus = $<HTMLParagraphElement>('#image-playground-status');
const imagePlaygroundResult = $<HTMLElement>('#image-playground-result');
const imagePlaygroundResultImage = $<HTMLImageElement>('#image-playground-result-image');
const imagePlaygroundResultOpen = $<HTMLButtonElement>('#image-playground-result-open');
const imagePlaygroundResultPrompt = $<HTMLParagraphElement>('#image-playground-result-prompt');
const imagePlaygroundPromptToggle = $<HTMLButtonElement>('#image-playground-prompt-toggle');
const imagePlaygroundPromptCopy = $<HTMLButtonElement>('#image-playground-prompt-copy');
const imagePlaygroundResultMeta = $<HTMLParagraphElement>('#image-playground-result-meta');
const imagePlaygroundSave = $<HTMLButtonElement>('#image-playground-save');
const imagePlaygroundRecentCount = $<HTMLParagraphElement>('#image-playground-recent-count');
const imagePlaygroundRecentGrid = $<HTMLDivElement>('#image-playground-recent-grid');
const imagePlaygroundRecentEmpty = $<HTMLParagraphElement>('#image-playground-recent-empty');
const imagePlaygroundShuffle = $<HTMLButtonElement>('#image-playground-shuffle');
const imagePlaygroundOpenGallery = $<HTMLButtonElement>('#image-playground-open-gallery');
const imagePlaygroundOpenCommunity = $<HTMLButtonElement>('#image-playground-open-community');
const imagePlaygroundBack = $<HTMLButtonElement>('#image-playground-back');
const imagePlaygroundFullCount = $<HTMLParagraphElement>('#image-playground-full-count');
const imagePlaygroundFullGrid = $<HTMLDivElement>('#image-playground-full-grid');
const imagePlaygroundFullEmpty = $<HTMLParagraphElement>('#image-playground-full-empty');
const imagePlaygroundPruneModal = $<HTMLDivElement>('#image-playground-prune-modal');
const imagePlaygroundPruneTitle = $<HTMLHeadingElement>('#image-playground-prune-title');
const imagePlaygroundPrunePreview = $<HTMLDivElement>('#image-playground-prune-preview');
const imagePlaygroundPruneImage = $<HTMLImageElement>('#image-playground-prune-image');
const imagePlaygroundPruneCopy = $<HTMLParagraphElement>('#image-playground-prune-copy');
const imagePlaygroundPruneOldest = $<HTMLParagraphElement>('#image-playground-prune-oldest');
const imagePlaygroundPruneWarning = $<HTMLParagraphElement>('#image-playground-prune-warning');
const imagePlaygroundPruneError = $<HTMLParagraphElement>('#image-playground-prune-error');
const imagePlaygroundPruneCancel = $<HTMLButtonElement>('#image-playground-prune-cancel');
const imagePlaygroundPruneConfirm = $<HTMLButtonElement>('#image-playground-prune-confirm');
const communityGalleryButton = $<HTMLButtonElement>('#community-gallery-button');
const communityGalleryPane = $<HTMLElement>('#community-gallery-pane');
const communityGalleryCount = $<HTMLParagraphElement>('#community-gallery-count');
const communityGalleryPrivateLink = $<HTMLAnchorElement>('#community-gallery-private-link');
const imagePlaygroundCommunityLink = $<HTMLAnchorElement>('#image-playground-community-link');
const communityGalleryGrid = $<HTMLDivElement>('#community-gallery-grid');
const communityGalleryState = $<HTMLDivElement>('#community-gallery-state');
const communityGalleryStateText = $<HTMLParagraphElement>('#community-gallery-state-text');
const communityGalleryRetry = $<HTMLButtonElement>('#community-gallery-retry');
const communityGalleryOwn = $<HTMLButtonElement>('#community-gallery-own');
const communityGalleryStatusLine = $<HTMLParagraphElement>('#community-gallery-status');
const communityGalleryReshuffle = $<HTMLButtonElement>('#community-gallery-reshuffle');
const communityGallerySortButtons = [
  ...document.querySelectorAll<HTMLButtonElement>('[data-gallery-sort]'),
];
const communityShareModal = $<HTMLDivElement>('#community-share-modal');
const communityShareImage = $<HTMLImageElement>('#community-share-image');
const communityShareImageNote = $<HTMLElement>('#community-share-image-note');
const communitySharePrompt = $<HTMLElement>('#community-share-prompt');
const communityShareSeed = $<HTMLElement>('#community-share-seed');
const communityShareName = $<HTMLElement>('#community-share-name');
const communityShareDate = $<HTMLElement>('#community-share-date');
const communityShareCancel = $<HTMLButtonElement>('#community-share-cancel');
const communityShareConfirm = $<HTMLButtonElement>('#community-share-confirm');
const communityShareError = $<HTMLParagraphElement>('#community-share-error');
const communityRemoveModal = $<HTMLDivElement>('#community-remove-modal');
const communityRemoveTitle = $<HTMLHeadingElement>('#community-remove-title');
const communityRemoveImage = $<HTMLImageElement>('#community-remove-image');
const communityRemoveCopy = $<HTMLParagraphElement>('#community-remove-copy');
const communityRemoveConsequences = $<HTMLParagraphElement>('#community-remove-consequences');
const communityRemoveCancel = $<HTMLButtonElement>('#community-remove-cancel');
const communityRemoveSafe = $<HTMLButtonElement>('#community-remove-safe');
const communityRemoveDestructive = $<HTMLButtonElement>('#community-remove-destructive');
const communityRemoveError = $<HTMLParagraphElement>('#community-remove-error');
const roomHeader = $<HTMLElement>('.room-header');
const roomTitle = $<HTMLHeadingElement>('#room-title');
const roomAvatar = $<HTMLDivElement>('#room-avatar');
const roomHash = $<HTMLSpanElement>('#room-hash');
const messagesScroll = $<HTMLDivElement>('#messages-scroll');
const messageList = $<HTMLDivElement>('#message-list');
const roomNotFound = $<HTMLDivElement>('#room-not-found');
const roomNotFoundPath = $<HTMLElement>('#room-not-found-path');
const headerActions = $<HTMLDivElement>('.header-actions');
const unreadBar = $<HTMLDivElement>('#unread-bar');
const unreadBarCount = $<HTMLSpanElement>('#unread-count');
const unreadBarJump = $<HTMLButtonElement>('#unread-jump');
const unreadBarMark = $<HTMLButtonElement>('#unread-mark');
const composerForm = $<HTMLFormElement>('#composer-form');
const composerInput = $<HTMLTextAreaElement>('#composer-input');
const composerCounter = $<HTMLSpanElement>('#composer-counter');
const typingIndicator = $<HTMLDivElement>('#typing-indicator');
const userMark = $<HTMLSpanElement>('#user-mark');
const userMenuButton = $<HTMLButtonElement>('#user-menu-button');
const userMenu = $<HTMLDivElement>('#user-menu');
const accountButton = $<HTMLButtonElement>('#account-button');
const logoutButton = $<HTMLButtonElement>('#logout-button');
const adminButton = $<HTMLButtonElement>('#admin-button');
const sessionsButton = $<HTMLButtonElement>('#sessions-button');
const accountModal = $<HTMLDivElement>('#account-modal');
const accountForm = $<HTMLFormElement>('#account-form');
const accountAvatar = $<HTMLDivElement>('#account-avatar');
const accountName = $<HTMLElement>('#account-name');
const accountHandle = $<HTMLElement>('#account-handle');
const accountRole = $<HTMLElement>('#account-role');
const accountDisplayName = $<HTMLInputElement>('#account-display-name');
const accountStatusText = $<HTMLInputElement>('#account-status-text');
const accountAvatarColor = $<HTMLInputElement>('#account-avatar-color');
const accountColorValue = $<HTMLSpanElement>('#account-color-value');
const accountAvatarUpload = $<HTMLButtonElement>('#account-avatar-upload');
const accountAvatarRemove = $<HTMLButtonElement>('#account-avatar-remove');
const accountAvatarFile = $<HTMLInputElement>('#account-avatar-file');
const accountStatus = $<HTMLParagraphElement>('#account-status');
const accountSave = $<HTMLButtonElement>('#account-save');
const accountPasswordForm = $<HTMLFormElement>('#account-password-form');
const accountCurrentPassword = $<HTMLInputElement>('#account-current-password');
const accountNewPassword = $<HTMLInputElement>('#account-new-password');
const accountConfirmPassword = $<HTMLInputElement>('#account-confirm-password');
const accountPasswordStatus = $<HTMLParagraphElement>('#account-password-status');
const accountPasswordSave = $<HTMLButtonElement>('#account-password-save');
const accountRecoveryStatus = $<HTMLParagraphElement>('#account-recovery-status');
const accountRecoveryActions = $<HTMLDivElement>('#account-recovery-actions');
const accountRecoveryPassword = $<HTMLInputElement>('#account-recovery-password');
const accountRecoveryGenerate = $<HTMLButtonElement>('#account-recovery-generate');
const accountRecoveryCodes = $<HTMLDivElement>('#account-recovery-codes');
const accountRecoveryList = $<HTMLUListElement>('#account-recovery-list');
const accountRecoveryCopy = $<HTMLButtonElement>('#account-recovery-copy');
const accountRecoveryDone = $<HTMLButtonElement>('#account-recovery-done');
const accountPasskeyStatus = $<HTMLParagraphElement>('#account-passkey-status');
const accountPasskeyList = $<HTMLUListElement>('#account-passkey-list');
const accountPasskeyName = $<HTMLInputElement>('#account-passkey-name');
const accountPasskeyPassword = $<HTMLInputElement>('#account-passkey-password');
const accountPasskeyAdd = $<HTMLButtonElement>('#account-passkey-add');
const accountPasskeyHelp = $<HTMLParagraphElement>('#account-passkey-help');
const accountTabs = [
  ...document.querySelectorAll<HTMLButtonElement>('[data-account-tab]'),
];
const accountProfileSection = $<HTMLDivElement>('#account-profile-section');
const accountSecuritySection = $<HTMLElement>('#account-security-section');
const accountDisplaySection = $<HTMLElement>('#account-display-section');
const layoutPreferenceInputs = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="layout-preference"]'),
];
const layoutReset = $<HTMLButtonElement>('#layout-reset');
const displayFontSizeValue = $<HTMLElement>('#display-font-size-value');
const displayFontSizeIncrease = $<HTMLButtonElement>('#display-font-size-increase');
const displayFontSizeReset = $<HTMLButtonElement>('#display-font-size-reset');
const accountStatusInputs = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="account-status"]'),
];
let accountAvatarPreviewUrl: string | undefined;
let accountAvatarBusy = false;
let accountPasskeyRequest = 0;
let accountPasskeyBusy = false;
let userEditAvatarPreviewUrl: string | undefined;
let userEditAvatarBusy = false;
const sessionsModal = $<HTMLDivElement>('#sessions-modal');
const sessionList = $<HTMLDivElement>('#session-list');
const notificationsButton = $<HTMLButtonElement>('#notifications-button');
const notificationsModal = $<HTMLDivElement>('#notifications-modal');
const notificationsBody = $<HTMLDivElement>('#notifications-body');
const notificationsSave = $<HTMLButtonElement>('#notifications-save');
const readByModal = $<HTMLDivElement>('#read-by-modal');
const readByList = $<HTMLDivElement>('#read-by-list');
const readByEmpty = $<HTMLParagraphElement>('#read-by-empty');
const forcePasswordModal = $<HTMLDivElement>('#force-password-modal');
const forcePasswordForm = $<HTMLFormElement>('#force-password-form');
const forceCurrentPassword = $<HTMLInputElement>('#force-current-password');
const forceNewPassword = $<HTMLInputElement>('#force-new-password');
const forceConfirmPassword = $<HTMLInputElement>('#force-confirm-password');
const forcePasswordStatus = $<HTMLParagraphElement>('#force-password-status');
const forcePasswordSave = $<HTMLButtonElement>('#force-password-save');
const forcePasswordLogout = $<HTMLButtonElement>('#force-password-logout');
const searchButton = $<HTMLButtonElement>('#search-button');
const headerSearchButton = $<HTMLButtonElement>('#header-search-button');
const fontSizeButton = $<HTMLButtonElement>('#font-size-button');
const searchModal = $<HTMLDivElement>('#search-modal');
const searchInput = $<HTMLInputElement>('#search-input');
const searchResults = $<HTMLDivElement>('#search-results');
const mobileNavButton = $<HTMLButtonElement>('#mobile-nav-button');
const mobileBackdrop = $<HTMLDivElement>('#mobile-backdrop');
const apertureNavButtons = [
  ...document.querySelectorAll<HTMLButtonElement>('[data-aperture-nav]'),
];
const apertureNotifications = $<HTMLButtonElement>('#aperture-notifications');
const apertureHeaderNotifications = $<HTMLButtonElement>('#aperture-header-notifications');
const apertureHeaderSearch = $<HTMLButtonElement>('#aperture-header-search');
const apertureRailAvatar = $<HTMLButtonElement>('#aperture-rail-avatar');
const apertureRailAvatarMark = $<HTMLSpanElement>('#aperture-rail-avatar-mark');
const apertureHeaderAvatar = $<HTMLButtonElement>('#aperture-header-avatar');
const apertureHeaderAvatarMark = $<HTMLSpanElement>('#aperture-header-avatar-mark');
const apertureNewDm = $<HTMLButtonElement>('#aperture-new-dm');
const apertureSearch = $<HTMLButtonElement>('#aperture-search');
const apertureFilters = [
  ...document.querySelectorAll<HTMLButtonElement>('[data-aperture-filter]'),
];
const apertureUnreadFilterCount = $<HTMLElement>('#aperture-unread-filter-count');
const apertureRoomListBackdrop = $<HTMLDivElement>('#aperture-room-list-backdrop');
const apertureBackButton = $<HTMLButtonElement>('#aperture-back-button');
const apertureRoomMenuButton = $<HTMLButtonElement>('#aperture-room-menu');
const apertureRoomSub = $<HTMLSpanElement>('#aperture-room-sub');
const apertureSettingsModal = $<HTMLDivElement>('#aperture-settings-modal');
const apertureSettingsAccount = $<HTMLButtonElement>('#aperture-settings-account');
const apertureSettingsSessions = $<HTMLButtonElement>('#aperture-settings-sessions');
const apertureSettingsNotifications = $<HTMLButtonElement>('#aperture-settings-notifications');
const apertureSettingsAdmin = $<HTMLButtonElement>('#aperture-settings-admin');
const apertureSettingsLogout = $<HTMLButtonElement>('#aperture-settings-logout');
const apertureRoomActionsModal = $<HTMLDivElement>('#aperture-room-actions-modal');
const apertureActionFavorite = $<HTMLButtonElement>('#aperture-action-favorite');
const apertureActionFiles = $<HTMLButtonElement>('#aperture-action-files');
const apertureActionInfo = $<HTMLButtonElement>('#aperture-action-info');
const apertureActionMembers = $<HTMLButtonElement>('#aperture-action-members');
const apertureActionNotifications = $<HTMLButtonElement>('#aperture-action-notifications');
const apertureActionPrune = $<HTMLButtonElement>('#aperture-action-prune');
const apertureActionLeave = $<HTMLButtonElement>('#aperture-action-leave');
const composer = $<HTMLElement>('#composer');
const composerAttach = $<HTMLButtonElement>('#composer-attach');
const composerFile = $<HTMLInputElement>('#composer-file');
const composerAttachment = $<HTMLDivElement>('#composer-attachment');
const mentionMenu = $<HTMLDivElement>('#mention-menu');
const composerEmoji = $<HTMLButtonElement>('#composer-emoji');
const emojiMenu = $<HTMLDivElement>('#emoji-menu');
const emojiPicker = $<HTMLDivElement>('#emoji-picker');
const emojiPickerSearch = $<HTMLInputElement>('#emoji-picker-search');
const emojiPickerCategories = $<HTMLDivElement>('#emoji-picker-categories');
const emojiPickerGrid = $<HTMLDivElement>('#emoji-picker-grid');
const emojiPickerHint = $<HTMLParagraphElement>('#emoji-picker-hint');
const emojiPickerClose = $<HTMLButtonElement>('#emoji-picker-close');
/** Mention candidates for the open room, fetched once per room. */
let mentionPeople: PublicUser[] = [];
let mentionPeopleRoom: string | undefined;
let mentionBotId: string | undefined;
let mentionMatches: PublicUser[] = [];
let mentionActive = -1;
let mentionBusy = false;
const uploadModal = $<HTMLDivElement>('#upload-modal');
const uploadChoices = $<HTMLDivElement>('#upload-choices');
const uploadDevice = $<HTMLButtonElement>('#upload-device');
const uploadCamera = $<HTMLButtonElement>('#upload-camera');
const uploadCameraView = $<HTMLDivElement>('#upload-camera-view');
const cameraVideo = $<HTMLVideoElement>('#camera-video');
const cameraPhoto = $<HTMLImageElement>('#camera-photo');
const cameraClip = $<HTMLVideoElement>('#camera-clip');
const cameraModes = $<HTMLDivElement>('#camera-modes');
const cameraModePhoto = $<HTMLInputElement>('#camera-mode-photo');
const cameraModeVideo = $<HTMLInputElement>('#camera-mode-video');
const cameraStatus = $<HTMLParagraphElement>('#camera-status');
const cameraRecordingTime = $<HTMLSpanElement>('#camera-recording-timer');
const cameraBack = $<HTMLButtonElement>('#camera-back');
const cameraCancel = $<HTMLButtonElement>('#camera-cancel');
const cameraSwitch = $<HTMLButtonElement>('#camera-switch');
const cameraShutter = $<HTMLButtonElement>('#camera-shutter');
const cameraRetake = $<HTMLButtonElement>('#camera-retake');
const cameraUse = $<HTMLButtonElement>('#camera-use');
let cameraStream: MediaStream | undefined;
let cameraBlob: Blob | undefined;
let cameraBlobUrl: string | undefined;
let cameraCaptureKind: 'photo' | 'video' | undefined;
let cameraMode: 'photo' | 'video' = 'photo';
let cameraFacing: 'environment' | 'user' = 'environment';
let cameraRecorder: MediaRecorder | undefined;
let cameraRecorderChunks: Blob[] = [];
let cameraRecording = false;
let cameraRecordingStartedAt = 0;
let cameraRecordingTimer: number | undefined;
/*
 * A camera stream without width/height constraints defaults to a small video mode
 * (commonly 640x480). Ask for the largest common still size and let the browser pick
 * the closest mode it supports. `ImageCapture.takePhoto()` can go beyond this when the
 * preview has to fall back to a video resolution.
 */
const CAMERA_IDEAL_WIDTH = 4096;
const CAMERA_IDEAL_HEIGHT = 3072;
const CAMERA_JPEG_QUALITY = 0.95;
const CAMERA_EXPOSURE_SAMPLE_SIZE = 32;
/*
 * How much darker than the live preview a full-resolution still may be before it is
 * thrown away. Small differences come from the still pipeline's own tone mapping;
 * an underexposed capture is several times darker and would be obvious to the user.
 */
const CAMERA_STILL_DARKER_RATIO = 0.6;
const CAMERA_RECORDING_TYPES = [
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];
const CAMERA_AUDIO_BITS_PER_SECOND = 128_000;
/** Invalidates an in-flight capture when the camera is stopped or switched. */
let cameraCaptureId = 0;

function cameraScreenState(): CameraScreenState {
  const landscape = window.innerWidth > window.innerHeight;
  const orientation = screen.orientation;
  const legacy = (window as Window & { orientation?: unknown }).orientation;
  return {
    landscape,
    angle: resolveCameraScreenAngle({
      landscape,
      modernAngle: orientation?.angle,
      legacyAngle: legacy,
      orientationType: orientation?.type,
    }),
  };
}

/** Turn the live preview when the browser left the stream in the device's natural orientation. */
function updateCameraVideoRotation(): void {
  const rotation = cameraPreviewRotation(
    { width: cameraVideo.videoWidth, height: cameraVideo.videoHeight },
    cameraScreenState(),
  );
  cameraVideo.style.setProperty('--camera-rotation', `${rotation}deg`);
  cameraVideo.classList.toggle('camera-rotated', rotation !== 0);
}

async function loadCameraPhoto(
  blob: Blob,
): Promise<
  | {
      source: CanvasImageSource;
      width: number;
      height: number;
      release: () => void;
    }
  | undefined
> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Fall through to an <img>, e.g. for a format the bitmap decoder refuses.
    }
  }
  return await new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        release: () => {},
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    image.src = url;
  });
}

/**
 * Bake the captured still into the same upright orientation as the preview and strip
 * its orientation metadata. Camera stills arrive either already turned or described
 * by EXIF depending on the browser, and a tablet held sideways is the case where the
 * two disagree; once the pixels are upright every viewer and the server see one shape.
 */
async function normalizeCameraPhoto(blob: Blob): Promise<Blob> {
  let decodeBlob = blob;
  let exifOrientation: number | undefined;
  let decodedOrientation = false;
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const orientation = readJpegExifOrientation(bytes);
    if (orientation !== undefined) {
      exifOrientation = orientation;
      if (orientation !== 1) {
        const stripped = stripJpegExif(bytes);
        if (stripped) {
          const body = stripped.buffer.slice(
            stripped.byteOffset,
            stripped.byteOffset + stripped.byteLength,
          ) as ArrayBuffer;
          decodeBlob = new Blob([body], { type: blob.type });
        } else {
          // The metadata could not be removed, so decoding the original applies it.
          decodedOrientation = true;
        }
      }
    }
  } catch {
    // A non-JPEG or unreadable header falls back to the decoder's own orientation.
  }
  const photo = await loadCameraPhoto(decodeBlob);
  if (!photo || !(photo.width > 0) || !(photo.height > 0)) {
    photo?.release();
    return blob;
  }
  const size = { width: photo.width, height: photo.height };
  const screen = cameraScreenState();
  let geometry: CameraPhotoGeometry;
  if (exifOrientation !== undefined) {
    const exifRotation = exifOrientationRotation(exifOrientation);
    geometry = decodedOrientation
      ? cameraRotationTransform(0, size)
      : exifOrientationTransform(exifOrientation, size);
    if (cameraScreenNaturalLandscape(screen)) {
      // Tablets such as the iPad have a landscape natural orientation, while the
      // camera EXIF orientation is still reported from a portrait convention. Turn
      // the pixels to the screen's real orientation instead of keeping that quarter
      // turn; otherwise a landscape capture lands on its side.
      const target = normalizeCameraAngle(screen.angle) ?? 0;
      const correction = normalizeCameraAngle(target - exifRotation) ?? 0;
      if (correction !== 0) {
        geometry = composeCameraGeometry(
          geometry,
          cameraRotationTransform(correction, geometry),
        );
      }
    }
  } else {
    geometry = cameraRotationTransform(
      cameraCaptureRotation(size, screen),
      size,
    );
  }
  const canvas = document.createElement('canvas');
  canvas.width = geometry.width;
  canvas.height = geometry.height;
  const context = canvas.getContext('2d');
  if (!context) {
    photo.release();
    return blob;
  }
  context.setTransform(...geometry.matrix);
  context.drawImage(photo.source, 0, 0, photo.width, photo.height);
  photo.release();
  return await new Promise((resolve) => {
    canvas.toBlob(
      (encoded) => resolve(encoded ?? blob),
      'image/jpeg',
      CAMERA_JPEG_QUALITY,
    );
  });
}

const starButton = $<HTMLButtonElement>('.star-button');
const leaveRoomButton = $<HTMLButtonElement>('#leave-room-button');
const toast = $<HTMLDivElement>('#toast');
const newDmButton = $<HTMLButtonElement>('#new-dm-button');
const newDmModal = $<HTMLDivElement>('#new-dm-modal');
const dmUserList = $<HTMLDivElement>('#dm-user-list');
const adminModal = $<HTMLDivElement>('#admin-modal');
const adminRoomsSection = $<HTMLElement>('#admin-rooms');
const adminUsersSection = $<HTMLElement>('#admin-users');
const adminPendingBadge = $<HTMLSpanElement>('#admin-pending-badge');
const adminUpdateBadge = $<HTMLSpanElement>('#admin-update-badge');
const adminUsersPending = $<HTMLSpanElement>('#admin-users-pending');
const adminRegistrationsEnabled = $<HTMLInputElement>('#admin-registrations-enabled');
const adminRegistrationsNote = $<HTMLParagraphElement>('#admin-registrations-note');
const adminRegistrationPending = $<HTMLDivElement>('#admin-registration-pending');
const adminRegistrationPendingCount = $<HTMLSpanElement>('#admin-registration-pending-count');
const adminRegistrationDeclinedDetails = $<HTMLDetailsElement>('#admin-registration-declined-details');
const adminRegistrationDeclinedCount = $<HTMLSpanElement>('#admin-registration-declined-count');
const adminRegistrationDeclined = $<HTMLDivElement>('#admin-registration-declined');
const adminAiSection = $<HTMLElement>('#admin-ai');
const adminAiSettings = $<HTMLDivElement>('#admin-ai-settings');
const adminAiSave = $<HTMLButtonElement>('#admin-ai-save');
const adminImagePlaygroundSection = $<HTMLElement>('#admin-image-playground');
const adminImageCapability = $<HTMLElement>('#admin-image-capability');
const adminImageEnabled = $<HTMLInputElement>('#admin-image-enabled');
const adminImageState = $<HTMLSpanElement>('#admin-image-state');
const adminImageUrl = $<HTMLInputElement>('#admin-image-url');
const adminImageUrlBadge = $<HTMLSpanElement>('#admin-image-url-badge');
const adminImageGalleryMax = $<HTMLInputElement>('#admin-image-gallery-max');
const adminImageCheckButton = $<HTMLButtonElement>('#admin-image-check');
const adminImageSave = $<HTMLButtonElement>('#admin-image-save');
const adminImageWorkflow = $<HTMLDListElement>('#admin-image-workflow');
const adminImageRefreshModels = $<HTMLButtonElement>('#admin-image-refresh');
const adminImageTestButton = $<HTMLButtonElement>('#admin-image-test');
const adminImageWorkflowSave = $<HTMLButtonElement>('#admin-image-workflow-save');
const adminImageWorkflowStatus = $<HTMLParagraphElement>('#admin-image-workflow-status');
const adminImageWorkflowIssues = $<HTMLDivElement>('#admin-image-workflow-issues');
const adminImageCheckpoint = $<HTMLInputElement>('#admin-image-checkpoint');
const adminImageCheckpointMenu = $<HTMLDivElement>('#admin-image-checkpoint-menu');
const adminImageCheckpointNote = $<HTMLParagraphElement>('#admin-image-checkpoint-note');
const adminImageShapeBadge = $<HTMLSpanElement>('#admin-image-shape-badge');
const adminImageRecommend = $<HTMLDivElement>('#admin-image-recommend');
const adminImageRecommendText = $<HTMLParagraphElement>('#admin-image-recommend-text');
const adminImageShapeReread = $<HTMLButtonElement>('#admin-image-shape-reread');
const adminImageRecommendApply = $<HTMLButtonElement>('#admin-image-recommend-apply');
const adminImageResolutions = $<HTMLDivElement>('#admin-image-resolutions');
const adminImageWidth = $<HTMLInputElement>('#admin-image-width');
const adminImageHeight = $<HTMLInputElement>('#admin-image-height');
const adminImageSizeNote = $<HTMLParagraphElement>('#admin-image-size-note');
const adminImageSteps = $<HTMLInputElement>('#admin-image-steps');
const adminImageStepsRange = $<HTMLInputElement>('#admin-image-steps-range');
const adminImageCfg = $<HTMLInputElement>('#admin-image-cfg');
const adminImageCfgRange = $<HTMLInputElement>('#admin-image-cfg-range');
const adminImageDenoise = $<HTMLInputElement>('#admin-image-denoise');
const adminImageDenoiseRange = $<HTMLInputElement>('#admin-image-denoise-range');
const adminImageSampler = $<HTMLSelectElement>('#admin-image-sampler');
const adminImageScheduler = $<HTMLSelectElement>('#admin-image-scheduler');
const adminImageVae = $<HTMLSelectElement>('#admin-image-vae');
const adminImageClipSkip = $<HTMLInputElement>('#admin-image-clipskip');
const adminImageClipSkipHelp = $<HTMLParagraphElement>('#admin-image-clipskip-field .ai-help');
const adminImageNegative = $<HTMLTextAreaElement>('#admin-image-negative');
const adminImageNegativeReset = $<HTMLButtonElement>('#admin-image-negative-reset');
const adminImageWorkflowName = $<HTMLInputElement>('#admin-image-workflow-name');
const adminImageTimeout = $<HTMLInputElement>('#admin-image-timeout');
const adminImageGraph = $<HTMLSelectElement>('#admin-image-graph');
const adminImageStatus = $<HTMLParagraphElement>('#admin-image-status');
const adminCommunityEnabled = $<HTMLInputElement>('#admin-community-enabled');
const adminCommunityMembers = $<HTMLInputElement>('#admin-community-members');
const adminCommunitySort = $<HTMLSelectElement>('#admin-community-sort');
const adminCommunityMax = $<HTMLInputElement>('#admin-community-max');
const adminCommunitySave = $<HTMLButtonElement>('#admin-community-save');
const adminCommunityStatus = $<HTMLParagraphElement>('#admin-community-status');
const adminCommunityBlocked = $<HTMLDivElement>('#admin-community-blocked');
const adminCommunityBlockedEmpty = $<HTMLParagraphElement>('#admin-community-blocked-empty');
const adminAiWizardState = $<HTMLElement>('#admin-ai-wizard-state');
const adminAiWizardHelp = $<HTMLElement>('#admin-ai-wizard-help');
const adminChatSection = $<HTMLElement>('#admin-chat');
const chatTimezone = $<HTMLSelectElement>('#chat-timezone');
const chatTimezoneSave = $<HTMLButtonElement>('#chat-timezone-save');
const chatTimezoneNote = $<HTMLParagraphElement>('#chat-timezone-note');
const adminServerSection = $<HTMLElement>('#admin-server');
const adminRestartButton = $<HTMLButtonElement>('#admin-restart');
const adminRestartNote = $<HTMLParagraphElement>('#admin-restart-note');
const adminVersion = $<HTMLParagraphElement>('#admin-version');
const adminInstance = $<HTMLElement>('#admin-instance');
const adminPid = $<HTMLElement>('#admin-pid');
const adminStarted = $<HTMLElement>('#admin-started');
const adminRestartMode = $<HTMLElement>('#admin-restart-mode');
const adminUpdateCheck = $<HTMLButtonElement>('#admin-update-check');
const adminUpdateAuto = $<HTMLInputElement>('#admin-update-auto');
const adminUpdateStatus = $<HTMLParagraphElement>('#admin-update-status');
const adminUpdateFeed = $<HTMLParagraphElement>('#admin-update-feed');
const adminUpdateInstall = $<HTMLParagraphElement>('#admin-update-install');
const adminUpdateJob = $<HTMLParagraphElement>('#admin-update-job');
const adminUpdateOpen = $<HTMLButtonElement>('#admin-update-open');
const adminUpdateRollback = $<HTMLButtonElement>('#admin-update-rollback');
const adminUpdateReinstate = $<HTMLButtonElement>('#admin-update-reinstate');
const adminUpdateHistory = $<HTMLButtonElement>('#admin-update-history');
const updateHistoryModal = $<HTMLDivElement>('#update-history-modal');
const updateHistoryClose = $<HTMLButtonElement>('#update-history-close');
const updateHistoryList = $<HTMLDivElement>('#update-history-list');
const updateHistoryEmpty = $<HTMLParagraphElement>('#update-history-empty');
const updateHistoryError = $<HTMLParagraphElement>('#update-history-error');
const rollbackModal = $<HTMLDivElement>('#rollback-modal');
const rollbackModalClose = $<HTMLButtonElement>('#rollback-modal-close');
const rollbackTitle = $<HTMLHeadingElement>('#rollback-title');
const updateHistoryTitle = $<HTMLHeadingElement>('#update-history-title');
const rollbackConfirm = $<HTMLDivElement>('#rollback-confirm');
const rollbackFrom = $<HTMLElement>('#rollback-from');
const rollbackTo = $<HTMLElement>('#rollback-to');
const rollbackWarningText = $<HTMLParagraphElement>('#rollback-warning-text');
const rollbackPassword = $<HTMLInputElement>('#rollback-password');
const rollbackError = $<HTMLParagraphElement>('#rollback-error');
const rollbackCancel = $<HTMLButtonElement>('#rollback-cancel');
const rollbackSubmit = $<HTMLButtonElement>('#rollback-submit');
const rollbackProgress = $<HTMLDivElement>('#rollback-progress');
const rollbackProgressLead = $<HTMLParagraphElement>('#rollback-progress-lead');
const rollbackProgressVersion = $<HTMLElement>('#rollback-progress-version');
const rollbackProgressJob = $<HTMLElement>('#rollback-progress-job');
const rollbackProgressBar = $<HTMLDivElement>('#rollback-progress-bar');
const rollbackProgressFill = $<HTMLDivElement>('#rollback-progress-fill');
const rollbackStatus = $<HTMLParagraphElement>('#rollback-status');
const rollbackHint = $<HTMLParagraphElement>('#rollback-hint');
const rollbackProgressError = $<HTMLParagraphElement>('#rollback-progress-error');
const rollbackCloseProgress = $<HTMLButtonElement>('#rollback-close-progress');
const rollbackReload = $<HTMLButtonElement>('#rollback-reload');
const imageViewer = $<HTMLDivElement>('#image-viewer');
const imageViewerTitle = $<HTMLHeadingElement>('#image-viewer-title');
const imageViewerOriginal = $<HTMLAnchorElement>('#image-viewer-original');
const imageViewerDownload = $<HTMLAnchorElement>('#image-viewer-download');
const imageViewerClose = $<HTMLButtonElement>('#image-viewer-close');
const imageViewerStage = $<HTMLDivElement>('#image-viewer-stage');
const imageViewerImage = $<HTMLImageElement>('#image-viewer-image');
const imageViewerStatus = $<HTMLParagraphElement>('#image-viewer-status');
const imageViewerZoomOut = $<HTMLButtonElement>('#image-viewer-zoom-out');
const imageViewerZoomIn = $<HTMLButtonElement>('#image-viewer-zoom-in');
const imageViewerFitButton = $<HTMLButtonElement>('#image-viewer-fit');
const imageViewerActual = $<HTMLButtonElement>('#image-viewer-actual');
const imageViewerLevel = $<HTMLOutputElement>('#image-viewer-level');
const imageViewerRotateLeft = $<HTMLButtonElement>('#image-viewer-rotate-left');
const imageViewerRotateRight = $<HTMLButtonElement>('#image-viewer-rotate-right');
const updateWizard = $<HTMLDivElement>('#update-wizard');
const updateWizardClose = $<HTMLButtonElement>('#update-wizard-close');
const updateWizardCrumb = $<HTMLSpanElement>('#update-wizard-crumb');
const updateWizardChoose = $<HTMLElement>('#update-wizard-choose');
const updateWizardUpload = $<HTMLElement>('#update-wizard-upload');
const updateWizardReview = $<HTMLElement>('#update-wizard-review');
const updateWizardStart = $<HTMLElement>('#update-wizard-start');
const updateChooseTitle = $<HTMLHeadingElement>('#update-choose-title');
const updateChooseEyebrow = $<HTMLParagraphElement>('#update-choose-eyebrow');
const updateChooseLead = $<HTMLParagraphElement>('#update-choose-lead');
const updateUploadTitle = $<HTMLHeadingElement>('#update-upload-title');
const updateUploadEyebrow = $<HTMLParagraphElement>('#update-upload-eyebrow');
const updateReviewTitle = $<HTMLHeadingElement>('#update-review-title');
const updateReviewEyebrow = $<HTMLParagraphElement>('#update-review-eyebrow');
const updateReviewLead = $<HTMLParagraphElement>('#update-review-lead');
const updateStartTitle = $<HTMLHeadingElement>('#update-start-title');
const updateStartEyebrow = $<HTMLParagraphElement>('#update-start-eyebrow');
const updateFile = $<HTMLInputElement>('#update-file');
const updateDropzone = $<HTMLLabelElement>('#update-dropzone');
const updateFileCard = $<HTMLDivElement>('#update-file-card');
const updateFileName = $<HTMLElement>('#update-file-name');
const updateFileSize = $<HTMLElement>('#update-file-size');
const updateFileRemove = $<HTMLButtonElement>('#update-file-remove');
const updateChooseError = $<HTMLParagraphElement>('#update-choose-error');
const updateChooseCancel = $<HTMLButtonElement>('#update-choose-cancel');
const updateChooseContinue = $<HTMLButtonElement>('#update-choose-continue');
const updateUploadName = $<HTMLElement>('#update-upload-name');
const updateUploadLead = $<HTMLParagraphElement>('#update-upload-lead');
const updateFeedHint = $<HTMLParagraphElement>('#update-feed-hint');
const updateFeedChoice = $<HTMLDivElement>('#update-feed-choice');
const updateFeedVersion = $<HTMLElement>('#update-feed-version');
const updateFeedMeta = $<HTMLElement>('#update-feed-meta');
const updateFeedDownload = $<HTMLButtonElement>('#update-feed-download');
const updateUploadDivider = $<HTMLDivElement>('#update-upload-divider');
const updateUploadBytes = $<HTMLElement>('#update-upload-bytes');
const updateUploadProgress = $<HTMLDivElement>('#update-upload-progress');
const updateUploadBar = $<HTMLDivElement>('#update-upload-bar');
const updateUploadStatus = $<HTMLParagraphElement>('#update-upload-status');
const updateUploadError = $<HTMLParagraphElement>('#update-upload-error');
const updateUploadCancel = $<HTMLButtonElement>('#update-upload-cancel');
const updateUploadRetry = $<HTMLButtonElement>('#update-upload-retry');
const updateUploadOther = $<HTMLButtonElement>('#update-upload-other');
const updateReviewFrom = $<HTMLElement>('#update-review-from');
const updateReviewFromLabel = $<HTMLElement>('#update-review-from-label');
const updateReviewTo = $<HTMLElement>('#update-review-to');
const updateReviewToLabel = $<HTMLElement>('#update-review-to-label');
const updateReviewChannel = $<HTMLElement>('#update-review-channel');
const updateReviewRelease = $<HTMLElement>('#update-review-release');
const updateReviewPublished = $<HTMLElement>('#update-review-published');
const updateReviewMigrations = $<HTMLElement>('#update-review-migrations');
const updateReviewDatabaseLabel = $<HTMLElement>('#update-review-database-label');
const updateReviewBridge = $<HTMLElement>('#update-review-bridge');
const updateReviewBridgeLabel = $<HTMLElement>('#update-review-bridge-label');
const updateReviewNotes = $<HTMLDivElement>('#update-review-notes');
const updateReviewNotesText = $<HTMLParagraphElement>('#update-review-notes-text');
const updateReviewWarnings = $<HTMLDivElement>('#update-review-warnings');
const updateReviewWarningsList = $<HTMLUListElement>('#update-review-warnings-list');
const updateReviewBlockers = $<HTMLDivElement>('#update-review-blockers');
const updateReviewBlockersList = $<HTMLUListElement>('#update-review-blockers-list');
const updateReviewConfirm = $<HTMLDivElement>('#update-review-confirm');
const updatePassword = $<HTMLInputElement>('#update-password');
const updateReviewError = $<HTMLParagraphElement>('#update-review-error');
const updateReviewBack = $<HTMLButtonElement>('#update-review-back');
const updateStartSubmit = $<HTMLButtonElement>('#update-start-submit');
const updateStartLead = $<HTMLParagraphElement>('#update-start-lead');
const updateStartVersion = $<HTMLElement>('#update-start-version');
const updateStartJob = $<HTMLElement>('#update-start-job');
const updateStartProgress = $<HTMLDivElement>('#update-start-progress');
const updateStartBar = $<HTMLDivElement>('#update-start-bar');
const updateStartStatus = $<HTMLParagraphElement>('#update-start-status');
const updateStartHint = $<HTMLParagraphElement>('#update-start-hint');
const updateStartError = $<HTMLParagraphElement>('#update-start-error');
const updateStartClose = $<HTMLButtonElement>('#update-start-close');
const updateStartReload = $<HTMLButtonElement>('#update-start-reload');
const adminEmojiSection = $<HTMLElement>('#admin-emoji');
const emojiSizeCurrent = $<HTMLSpanElement>('#emoji-size-current');
const customEmojiSizeCurrent = $<HTMLSpanElement>('#custom-emoji-size-current');
const emojiSizePresets = $<HTMLDivElement>('#emoji-size-presets');
const emojiSizeWidth = $<HTMLInputElement>('#emoji-size-width');
const emojiSizeHeight = $<HTMLInputElement>('#emoji-size-height');
const emojiSizeApply = $<HTMLButtonElement>('#emoji-size-apply');
const emojiSizeStatus = $<HTMLParagraphElement>('#emoji-size-status');
const customEmojiSizeWidth = $<HTMLInputElement>('#custom-emoji-size-width');
const customEmojiSizeHeight = $<HTMLInputElement>('#custom-emoji-size-height');
const customEmojiSizeApply = $<HTMLButtonElement>('#custom-emoji-size-apply');
const customEmojiSizeStatus = $<HTMLParagraphElement>('#custom-emoji-size-status');
const pickerCustomEmojiSizeCurrent = $<HTMLSpanElement>('#picker-custom-emoji-size-current');
const pickerCustomEmojiSizeWidth = $<HTMLInputElement>('#picker-custom-emoji-size-width');
const pickerCustomEmojiSizeHeight = $<HTMLInputElement>('#picker-custom-emoji-size-height');
const pickerCustomEmojiSizeApply = $<HTMLButtonElement>('#picker-custom-emoji-size-apply');
const pickerCustomEmojiSizeStatus = $<HTMLParagraphElement>('#picker-custom-emoji-size-status');
const adminEmojiAdd = $<HTMLButtonElement>('#admin-emoji-add');
const adminEmojiEditor = $<HTMLDivElement>('#admin-emoji-editor');
const adminEmojiPreview = $<HTMLDivElement>('#admin-emoji-preview');
const adminEmojiName = $<HTMLInputElement>('#admin-emoji-name');
const adminEmojiAliases = $<HTMLInputElement>('#admin-emoji-aliases');
const adminEmojiFile = $<HTMLInputElement>('#admin-emoji-file');
const adminEmojiStatus = $<HTMLParagraphElement>('#admin-emoji-status');
const adminEmojiSave = $<HTMLButtonElement>('#admin-emoji-save');
const adminEmojiCancel = $<HTMLButtonElement>('#admin-emoji-cancel');
const adminEmojiSearch = $<HTMLInputElement>('#admin-emoji-search');
const adminEmojiList = $<HTMLDivElement>('#admin-emoji-list');
const adminEmojiFoot = $<HTMLParagraphElement>('#admin-emoji-foot');
const chatAllowImages = $<HTMLInputElement>('#chat-allow-images');
const chatAllowVideo = $<HTMLInputElement>('#chat-allow-video');
const chatAllowText = $<HTMLInputElement>('#chat-allow-text');
const chatOptimizeImages = $<HTMLInputElement>('#chat-optimize-images');
const chatMaxUpload = $<HTMLInputElement>('#chat-max-upload');
const chatMaxEmbed = $<HTMLInputElement>('#chat-max-embed');
const chatMediaNote = $<HTMLParagraphElement>('#chat-media-note');
const chatMediaSave = $<HTMLButtonElement>('#chat-media-save');
const chatDetailedReadReceipts = $<HTMLInputElement>('#chat-detailed-read-receipts');
const chatReadReceiptsSave = $<HTMLButtonElement>('#chat-read-receipts-save');
const chatReadReceiptsNote = $<HTMLParagraphElement>('#chat-read-receipts-note');
const chatMarkdownEnabled = $<HTMLInputElement>('#chat-markdown-enabled');
const chatMarkdownSave = $<HTMLButtonElement>('#chat-markdown-save');
const chatMarkdownNote = $<HTMLParagraphElement>('#chat-markdown-note');
const AI_BADGE_FIELDS = new Set(['AI_Base_URL', 'AI_API_Key', 'AI_Model']);
const AI_BADGE_WORDS: Record<FieldCheck['verdict'], string> = {
  valid: 'Valid',
  invalid: 'Invalid',
  unknown: 'Unknown',
  empty: 'Empty',
};
const AI_BADGE_GLYPHS: Record<FieldCheck['verdict'], string> = {
  valid: '✓',
  invalid: '✕',
  unknown: '!',
  empty: '—',
};
const AI_BADGE_MEANING: Record<FieldCheck['verdict'], string> = {
  valid: 'Green: the value was accepted.',
  invalid: 'Red: the value was refused.',
  unknown: 'Amber: the check could not conclude.',
  empty: 'Grey: the field is empty.',
};
/**
 * The two switches that decide what the assistant can do. They are rendered as
 * capability cards above the advanced settings instead of as raw fields in Engine
 * and Web search. The definitions stay in SETTINGS so the API and the advanced
 * sections keep one source of truth.
 */
const AI_CAPABILITIES: ReadonlyArray<{
  id: string;
  title: string;
  note: string;
  help: string;
  paths: ReadonlyArray<string>;
}> = [
  {
    id: 'AI_Enabled',
    title: 'AI enabled',
    note: 'Master switch',
    help: 'The workspace assistant. Off means the app registers nothing user-visible.',
    paths: [
      'm12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z',
      'm18.5 15 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z',
    ],
  },
  {
    id: 'AI_Web_Search_Enabled',
    title: 'Web search',
    note: 'Agent tool',
    help: 'Let the assistant call web_search during a reply, and force a search with /ai search. Needs a search key.',
    paths: [
      'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
      'M3 12h18',
      'M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z',
    ],
  },
];
const roomAiSection = $<HTMLElement>('#room-ai-section');
const roomAiSummary = $<HTMLParagraphElement>('#room-ai-summary');
const roomAiState = $<HTMLSpanElement>('#room-ai-state');
const roomAiEnabledInputs = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="room-ai-enabled"]'),
];
const roomAiGatingInputs = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="room-ai-gating"]'),
];
const roomAiEnabledHelp = $<HTMLSpanElement>('#room-ai-enabled-help');
const roomAiGatingHelp = $<HTMLSpanElement>('#room-ai-gating-help');
const roomAiMentionHandle = $<HTMLElement>('#room-ai-mention-handle');
const roomAiMentionName = $<HTMLElement>('#room-ai-mention-name');
const roomAiAdvancedNote = $<HTMLSpanElement>('#room-ai-advanced-note');
const roomAiPeople = $<HTMLDivElement>('#room-ai-people');
const roomAiAllowedCount = $<HTMLSpanElement>('#room-ai-allowed-count');
const roomAiEffort = $<HTMLSelectElement>('#room-ai-effort');
const roomAiTemp = $<HTMLInputElement>('#room-ai-temp');
const roomAiPermission = $<HTMLParagraphElement>('#room-ai-permission');
const roomAiReset = $<HTMLButtonElement>('#room-ai-reset');
const roomInfoButton = $<HTMLButtonElement>('#room-info-button');
const roomInfoModal = $<HTMLDivElement>('#room-info-modal');
const roomInfoTitle = $<HTMLHeadingElement>('#room-info-title');
const roomInfoSubtitle = $<HTMLParagraphElement>('#room-info-subtitle');
const roomInfoGrid = $<HTMLDivElement>('#room-info-grid');
const roomInfoDm = $<HTMLDivElement>('#room-info-dm');
const roomInfoDmAvatar = $<HTMLDivElement>('#room-info-dm-avatar');
const roomInfoDmName = $<HTMLHeadingElement>('#room-info-dm-name');
const roomInfoDmUsername = $<HTMLParagraphElement>('#room-info-dm-username');
const roomIconStage = $<HTMLDivElement>('#room-icon-stage');
const roomIconPreview = $<HTMLDivElement>('#room-icon-preview');
const roomIconBadge = $<HTMLSpanElement>('#room-icon-badge');
const roomIconUpload = $<HTMLButtonElement>('#room-icon-upload');
const roomIconRemove = $<HTMLButtonElement>('#room-icon-remove');
const roomIconFile = $<HTMLInputElement>('#room-icon-file');
const roomIconHint = $<HTMLParagraphElement>('#room-icon-hint');
const roomInfoStatus = $<HTMLParagraphElement>('#room-info-status');
const roomInfoName = $<HTMLInputElement>('#room-info-name');
const roomInfoTopic = $<HTMLTextAreaElement>('#room-info-topic');
const roomInfoPrivate = $<HTMLInputElement>('#room-info-private');
const roomInfoPrivacyHelp = $<HTMLParagraphElement>('#room-info-privacy-help');
const roomInfoAllowlist = $<HTMLDivElement>('#room-info-allowlist');
const roomInfoPeople = $<HTMLDivElement>('#room-info-people');
const roomInfoCount = $<HTMLSpanElement>('#room-info-count');
const roomInfoDanger = $<HTMLDivElement>('#room-info-danger');
const roomInfoMembers = $<HTMLButtonElement>('#room-info-members');
const roomInfoDelete = $<HTMLButtonElement>('#room-info-delete');
const roomInfoCancel = $<HTMLButtonElement>('#room-info-cancel');
const roomInfoSave = $<HTMLButtonElement>('#room-info-save');
let roomInfoData: RoomInfoPayload | undefined;
let roomAiData: RoomAiPayload | undefined;
let allowlistDraft = new Set<string>();
let aiAllowedDraft = new Set<string>();
let roomInfoBusy = false;
let iconPreviewUrl: string | undefined;

const pruneButton = $<HTMLButtonElement>('#prune-button');
const pruneModal = $<HTMLDivElement>('#prune-modal');
const pruneNewerDate = $<HTMLInputElement>('#prune-newer-date');
const pruneNewerTime = $<HTMLInputElement>('#prune-newer-time');
const pruneOlderDate = $<HTMLInputElement>('#prune-older-date');
const pruneOlderTime = $<HTMLInputElement>('#prune-older-time');
const pruneUserBox = $<HTMLDivElement>('#prune-user-box');
const pruneUserChips = $<HTMLDivElement>('#prune-user-chips');
const pruneUserSearch = $<HTMLInputElement>('#prune-user-search');
const pruneUserMenu = $<HTMLDivElement>('#prune-user-menu');
const pruneInclusive = $<HTMLInputElement>('#prune-inclusive');
const pruneFilesOnly = $<HTMLInputElement>('#prune-files-only');
const pruneWarningText = $<HTMLSpanElement>('#prune-warning-text');
const pruneStatus = $<HTMLParagraphElement>('#prune-status');
const pruneSubmit = $<HTMLButtonElement>('#prune-submit');
const pruneConfirmModal = $<HTMLDivElement>('#prune-confirm-modal');
const pruneConfirmText = $<HTMLParagraphElement>('#prune-confirm-text');
const pruneConfirmSubmit = $<HTMLButtonElement>('#prune-confirm-submit');
const pruneConfirmCancel = $<HTMLButtonElement>('#prune-confirm-cancel');
const pruneClearMemory = $<HTMLButtonElement>('#prune-clear-memory');
const pruneClearConfirmModal = $<HTMLDivElement>('#prune-clear-confirm-modal');
const pruneClearConfirmText = $<HTMLSpanElement>('#prune-clear-confirm-text');
const pruneClearConfirmSubmit = $<HTMLButtonElement>('#prune-clear-confirm-submit');
const pruneClearConfirmCancel = $<HTMLButtonElement>('#prune-clear-confirm-cancel');

const filesButton = $<HTMLButtonElement>('#files-button');
const filesModal = $<HTMLDivElement>('#files-modal');
const filesSubtitle = $<HTMLParagraphElement>('#files-subtitle');
const filesSearch = $<HTMLInputElement>('#files-search');
const filesType = $<HTMLSelectElement>('#files-type');
const filesDisk = $<HTMLElement>('#files-disk');
const filesDiskBar = $<HTMLDivElement>('#files-disk-bar');
const filesDiskFree = $<HTMLSpanElement>('#files-disk-free');
const filesDiskChannel = $<HTMLSpanElement>('#files-disk-channel');
const filesDiskOther = $<HTMLSpanElement>('#files-disk-other');
const filesDiskChannelLabel = $<HTMLSpanElement>('#files-disk-channel-label');
const filesDiskOtherLabel = $<HTMLSpanElement>('#files-disk-other-label');
const filesDiskFreeLabel = $<HTMLSpanElement>('#files-disk-free-label');
const filesDiskLegend = filesDisk.querySelector<HTMLDivElement>('.files-disk-legend');
const filesDiskCaption = $<HTMLParagraphElement>('#files-disk-caption');
const filesDiskUnavailable = $<HTMLParagraphElement>('#files-disk-unavailable');
const filesSelectAll = $<HTMLInputElement>('#files-select-all');
const filesSelectionLabel = $<HTMLSpanElement>('#files-selection');
const filesDelete = $<HTMLButtonElement>('#files-delete');
const filesList = $<HTMLDivElement>('#files-list');
const filesStatus = $<HTMLParagraphElement>('#files-status');
const filesNote = $<HTMLParagraphElement>('#files-note');
const filesConfirmModal = $<HTMLDivElement>('#files-confirm-modal');
const filesConfirmText = $<HTMLParagraphElement>('#files-confirm-text');
const filesConfirmSubmit = $<HTMLButtonElement>('#files-confirm-submit');
const filesConfirmCancel = $<HTMLButtonElement>('#files-confirm-cancel');

interface PruneDraft {
  newest: string | null;
  oldest: string | null;
  inclusive: boolean;
  userIds: string[];
  filesOnly: boolean;
}

let pruneData: PruneSurface | undefined;
let pruneSelection = new Set<string>();
let prunePreview: PruneResult | undefined;
let prunePreviewTimer: number | undefined;
let prunePreviewSeq = 0;
let pruneActiveIndex = -1;
let pruneMatches: PruneAuthor[] = [];
let pruneBusy = false;
let prunePending: PruneDraft | undefined;
let pruneClearBusy = false;

type FilesKindFilter = 'all' | 'image' | 'video' | 'text' | 'other';
let filesData: ChannelFilesSurface | undefined;
let filesSelection = new Set<string>();
let filesQuery = '';
let filesKind: FilesKindFilter = 'all';
let filesBusy = false;
let filesPending: string[] = [];

const membersButton = $<HTMLButtonElement>('#members-button');
const membersModal = $<HTMLDivElement>('#members-modal');
const membersSubtitle = $<HTMLParagraphElement>('#members-subtitle');
const membersSearch = $<HTMLInputElement>('#members-search');
const membersFilter = $<HTMLSelectElement>('#members-filter');
const membersShowing = $<HTMLSpanElement>('#members-showing');
const membersTotal = $<HTMLSpanElement>('#members-total');
const membersList = $<HTMLDivElement>('#members-list');
const membersEmpty = $<HTMLParagraphElement>('#members-empty');
const membersInvitePanel = $<HTMLElement>('#members-invite');
const membersInviteText = $<HTMLParagraphElement>('#members-invite-text');
const membersInviteUrl = $<HTMLInputElement>('#members-invite-url');
const membersInviteCopy = $<HTMLButtonElement>('#members-invite-copy');
const membersStatus = $<HTMLParagraphElement>('#members-status');
const membersActions = $<HTMLDivElement>('#members-actions');
const membersInviteButton = $<HTMLButtonElement>('#members-invite-button');
const membersAddButton = $<HTMLButtonElement>('#members-add-button');
const addMembersModal = $<HTMLDivElement>('#add-members-modal');
const addMembersSubtitle = $<HTMLParagraphElement>('#add-members-subtitle');
const addMembersSearch = $<HTMLInputElement>('#add-members-search');
const addMembersList = $<HTMLDivElement>('#add-members-list');
const addMembersEmpty = $<HTMLParagraphElement>('#add-members-empty');
const addMembersStatus = $<HTMLParagraphElement>('#add-members-status');
const addMembersSave = $<HTMLButtonElement>('#add-members-save');
const inviteModal = $<HTMLDivElement>('#invite-modal');
const inviteRoom = $<HTMLDivElement>('#invite-room');
const inviteRoomAvatar = $<HTMLDivElement>('#invite-room-avatar');
const inviteRoomName = $<HTMLHeadingElement>('#invite-room-name');
const inviteRoomMeta = $<HTMLParagraphElement>('#invite-room-meta');
const inviteTopic = $<HTMLParagraphElement>('#invite-topic');
const inviteCopy = $<HTMLParagraphElement>('#invite-copy');
const inviteStatus = $<HTMLParagraphElement>('#invite-status');
const inviteActions = $<HTMLDivElement>('#invite-actions');
const inviteJoin = $<HTMLButtonElement>('#invite-join');

type MembersPresenceFilter = 'all' | PresenceStatus;
let membersData: RoomMembersSurface | undefined;
let membersQuery = '';
let membersPresenceFilter: MembersPresenceFilter = 'all';
let membersSeq = 0;
let membersInvitePath: string | undefined;
let membersInviteExpiresAt: string | undefined;
let membersInviteBusy = false;
let addMembersUsers: PublicUser[] = [];
let addMembersQuery = '';
let addMembersSelection = new Set<string>();
let addMembersBusy = false;
let addMembersSeq = 0;
let inviteContext: InviteContext | undefined;
let inviteToken: string | undefined;
let inviteBusy = false;
let inviteSeq = 0;

const adminRoomList = $<HTMLDivElement>('#admin-room-list');
const adminUserList = $<HTMLDivElement>('#admin-user-list');
const adminRoomMembers = $<HTMLDivElement>('#admin-room-members');
const adminCreateRoom = $<HTMLFormElement>('#admin-create-room');
const adminCreateUser = $<HTMLFormElement>('#admin-create-user');
const userEditModal = $<HTMLDivElement>('#user-edit-modal');
const userEditHandle = $<HTMLParagraphElement>('#user-edit-handle');
const userEditState = $<HTMLParagraphElement>('#user-edit-state');
const userEditForm = $<HTMLFormElement>('#user-edit-form');
const userEditDisplayName = $<HTMLInputElement>('#user-edit-display-name');
const userEditRole = $<HTMLSelectElement>('#user-edit-role');
const userEditPasswordSection = $<HTMLElement>('#user-edit-password-section');
const userEditPassword = $<HTMLInputElement>('#user-edit-password');
const userEditPasswordConfirm = $<HTMLInputElement>('#user-edit-password-confirm');
const userEditRequireChange = $<HTMLInputElement>('#user-edit-require-change');
const userEditSelfNote = $<HTMLParagraphElement>('#user-edit-self-note');
const userEditStatus = $<HTMLParagraphElement>('#user-edit-status');
const userEditSave = $<HTMLButtonElement>('#user-edit-save');
const userEditAvatar = $<HTMLDivElement>('#user-edit-avatar');
const userEditAvatarUpload = $<HTMLButtonElement>('#user-edit-avatar-upload');
const userEditAvatarRemove = $<HTMLButtonElement>('#user-edit-avatar-remove');
const userEditAvatarFile = $<HTMLInputElement>('#user-edit-avatar-file');

const ROOM_COLORS = ['#1d74f5', '#2de0a5', '#f38c39', '#f5455c', '#9b6ef3', '#2f343d'];

function colorFromString(value: string): string {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ROOM_COLORS[hash % ROOM_COLORS.length] ?? '#1d74f5';
}

function roomColor(room: Room): string {
  if (room.kind === 'dm' && room.otherUser) return room.otherUser.avatarColor;
  return colorFromString(room.name);
}

function roomAvatarText(room: Room): string {
  if (room.kind === 'dm' && room.otherUser) {
    return (room.otherUser.displayName || room.otherUser.username).slice(0, 1).toUpperCase();
  }
  return room.displayName.slice(0, 1).toUpperCase();
}

function roomIcon(room: Room): string {
  return room.kind === 'dm' ? '@' : '#';
}

function lockSvg(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const body = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  body.setAttribute('x', '5');
  body.setAttribute('y', '11');
  body.setAttribute('width', '14');
  body.setAttribute('height', '9');
  body.setAttribute('rx', '2');
  const shackle = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shackle.setAttribute('d', 'M8 11V8a4 4 0 0 1 8 0v3');
  svg.append(body, shackle);
  return svg;
}

/** Custom icon when one exists, otherwise the measured stock letter. */
function applyRoomAvatar(element: HTMLElement, room: Room, text: string): void {
  element.replaceChildren();
  const user = room.kind === 'dm' ? room.otherUser : null;
  const avatarUrl = safeRenderUrl(user ? user.avatarUrl ?? null : room.iconUrl);
  const hasImage = Boolean(avatarUrl);
  element.classList.toggle('has-icon', hasImage);
  element.style.backgroundColor = hasImage ? 'transparent' : roomColor(room);
  if (user) element.dataset.avatarUser = user.id;
  else delete element.dataset.avatarUser;
  if (avatarUrl) {
    const image = document.createElement('img');
    image.src = avatarUrl;
    image.alt = '';
    image.loading = 'lazy';
    element.append(image);
    if (room.isPrivate && room.kind === 'channel') {
      const lock = h('span', 'room-avatar-lock');
      lock.title = 'Private channel';
      lock.setAttribute('aria-label', 'Private channel');
      lock.append(lockSvg());
      element.append(lock);
    }
    return;
  }
  element.textContent = text;
}

/** The `#` / `@` slot; a private channel shows a lock there instead. */
function renderRoomGlyph(element: HTMLElement, room: Room): void {
  element.replaceChildren();
  element.classList.toggle('private', room.kind === 'channel' && room.isPrivate);
  element.hidden = Boolean(room.iconUrl);
  if (room.iconUrl) return;
  if (room.kind === 'dm') {
    element.textContent = '@';
    element.removeAttribute('title');
    return;
  }
  if (room.isPrivate) {
    element.title = 'Private channel';
    element.append(lockSvg());
  } else {
    element.textContent = '#';
    element.removeAttribute('title');
  }
}

function userColor(user: { avatarColor: string }): string {
  return user.avatarColor || '#1d74f5';
}

interface AvatarUser {
  id: string;
  username: string;
  displayName: string;
  avatarColor: string;
  avatarUrl?: string | null;
}

/** Draw a custom avatar image, or the measured initial tile when there is none. */
function renderAvatar(
  element: HTMLElement,
  avatarUrl: string | null | undefined,
  text: string,
  color: string,
): void {
  const safeUrl = safeRenderUrl(avatarUrl);
  const existingDots = [...element.querySelectorAll('.presence-dot')];
  element.replaceChildren();
  element.style.backgroundColor = color;
  element.classList.toggle('has-avatar-image', Boolean(safeUrl));
  element.classList.toggle('has-icon', Boolean(safeUrl));
  if (safeUrl) {
    const image = document.createElement('img');
    image.src = safeUrl;
    image.alt = '';
    image.loading = 'lazy';
    element.append(image);
  } else {
    element.textContent = text;
  }
  for (const dot of existingDots) element.append(dot);
}

/** Register the element so a presence frame can replace its photo in place. */
function renderUserAvatar(element: HTMLElement, user: AvatarUser, text?: string): void {
  element.dataset.avatarUser = user.id;
  renderAvatar(
    element,
    user.avatarUrl,
    (text ?? (user.displayName || user.username)).slice(0, 1).toUpperCase(),
    userColor(user),
  );
}

function refreshUserAvatars(): void {
  for (const element of document.querySelectorAll<HTMLElement>('[data-avatar-user]')) {
    const userId = element.dataset.avatarUser;
    const userState = userId ? state.userStates.get(userId) : undefined;
    if (!userState) continue;
    renderAvatar(
      element,
      userState.avatarUrl,
      (userState.displayName || userState.username).slice(0, 1).toUpperCase(),
      userState.avatarColor || '#1d74f5',
    );
  }
}

/**
 * Apply a deleted account: the server keeps its messages but clears the avatar and
 * resets the display name to the username. Every rendered thumbnail for that account
 * must therefore fall back to the username initial now, not after a reload.
 */
function forgetUser(userId: string, username: string): void {
  const previous = state.userStates.get(userId);
  state.userStates.delete(userId);
  const name = username || previous?.username || previous?.displayName || '';
  const initial = (name || '?').slice(0, 1).toUpperCase();
  const color = previous?.avatarColor || '#1D74F5';
  let messagesChanged = false;
  for (const message of state.messages) {
    if (message.author.id !== userId) continue;
    message.author.avatarUrl = null;
    message.author.displayName = name || message.author.username;
    messagesChanged = true;
  }
  if (state.room?.otherUser?.id === userId) {
    state.room.otherUser = {
      ...state.room.otherUser,
      displayName: name || state.room.otherUser.username,
      avatarUrl: null,
    };
    updateHeader(state.room);
  }
  for (const room of state.rooms) {
    if (room.otherUser?.id !== userId) continue;
    room.otherUser = {
      ...room.otherUser,
      displayName: name || room.otherUser.username,
      avatarUrl: null,
    };
    room.displayName = room.otherUser.displayName;
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-avatar-user]')) {
    if (element.dataset.avatarUser === userId) renderAvatar(element, null, initial, color);
  }
  refreshPresenceDots();
  renderRooms();
  if (messagesChanged) rerenderPreservingScroll();
  if (state.adminEditingUser?.id === userId) {
    state.adminEditingUser = undefined;
    closeModal(userEditModal);
  }
  if (!adminModal.hidden) {
    state.adminUsers = state.adminUsers.filter((entry) => entry.id !== userId);
    renderAdminUsers();
  }
  // A DM keeps its other party as a tombstone, so the room list's display name changed.
  void refreshRoomsFromServer();
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  let payload: unknown = undefined;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const payloadRecord =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
    const message = payloadRecord && 'error' in payloadRecord
      ? String(payloadRecord.error)
      : `request failed (${response.status})`;
    const code = payloadRecord && typeof payloadRecord.code === 'string'
      ? payloadRecord.code
      : undefined;
    throw new ApiError(response.status, message, code, payloadRecord);
  }
  return payload as T;
}

function handleApiError(error: unknown, fallback: string): void {
  if (error instanceof ApiError && error.status === 401) {
    showLogin();
    return;
  }
  if (error instanceof ApiError && error.code === 'password_change_required') {
    showForcedPasswordChange();
    return;
  }
  showToast(error instanceof Error ? error.message : fallback);
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.hidden = false;
  if (state.toastTimer !== undefined) window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 4000);
}

/* ------------------------------------------------------------ page font size */

function loadStoredFontSize(): FontSizePercent {
  try {
    const current = window.localStorage.getItem(FONT_SIZE_STORAGE_KEY);
    if (current !== null) return parseFontSize(current);
    return DEFAULT_FONT_SIZE;
  } catch {
    return DEFAULT_FONT_SIZE;
  }
}

function saveFontSize(percent: FontSizePercent): void {
  try {
    window.localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(percent));
  } catch {
    // A private window may refuse storage; the setting still applies to this page.
  }
}

function applyFontSize(percent: FontSizePercent): void {
  state.fontSize = percent;
  document.documentElement.style.setProperty('--font-scale', fontSizeScale(percent));
  document.documentElement.dataset.fontSize = String(percent);
  fontSizeButton.dataset.fontSize = String(percent);
  const next = nextFontSize(percent);
  const label =
    percent === FONT_SIZE_MAX
      ? `Reset font size to ${next}% (currently ${percent}%)`
      : `Increase font size to ${next}% (currently ${percent}%)`;
  fontSizeButton.title = label;
  fontSizeButton.setAttribute('aria-label', label);
  renderApertureDisplayControls();
}

function renderApertureDisplayControls(): void {
  const preference = apertureLayout?.getPreference() ?? 'auto';
  for (const input of layoutPreferenceInputs) input.checked = input.value === preference;
  layoutReset.disabled = preference === 'auto';
  displayFontSizeValue.textContent = `${state.fontSize}%`;
}

function chooseLayoutPreference(preference: LayoutPreference): void {
  if (!apertureLayout) return;
  apertureLayout.setPreference(preference);
  renderApertureDisplayControls();
  showToast(
    preference === 'auto'
      ? 'Layout follows this device again.'
      : `Layout set to ${preference} on this device.`,
  );
}

function formatTime(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

const PRESENCE_LABELS: Record<PresenceStatus, string> = {
  online: 'Online',
  away: 'Away',
  offline: 'Offline',
};

function presenceLabel(status: PresenceStatus): string {
  return PRESENCE_LABELS[status];
}

/**
 * A presence dot for an avatar tile, drawn in the user's current status immediately so
 * it never sits on the default grey until the next presence event arrives.
 */
function makePresenceDot(userId: string, status?: PresenceStatus): HTMLElement {
  const userState = state.userStates.get(userId);
  const presence = status ?? userState?.status ?? 'offline';
  const dot = h('span', 'presence-dot presence-dot-avatar');
  dot.dataset.presenceUser = userId;
  dot.dataset.presence = presence;
  dot.title = presenceLabel(presence);
  return dot;
}

function ownUserState(): UserState | undefined {
  return state.user ? state.userStates.get(state.user.id) : undefined;
}

function applyOwnPresence(userState: UserState | undefined): void {
  const status: PresenceStatus = userState?.status ?? 'offline';
  userMenuButton.dataset.presence = status;
  const who = state.user?.displayName ?? 'Account';
  userMenuButton.title = `${who} — ${presenceLabel(status)}`;
  userMenuButton.setAttribute('aria-label', `${who} account menu, ${presenceLabel(status)}`);
}

function refreshPresenceDots(): void {
  for (const dot of document.querySelectorAll<HTMLElement>('[data-presence-user]')) {
    const userId = dot.dataset.presenceUser;
    const userState = userId ? state.userStates.get(userId) : undefined;
    dot.dataset.presence = userState?.status ?? 'offline';
    dot.title = userState ? presenceLabel(userState.status) : 'Offline';
  }
  refreshMiniProfilePresence();
}

function mergeUserStates(states: UserState[]): void {
  const ownId = state.user?.id;
  const previousOwn = ownId ? state.userStates.get(ownId)?.status : undefined;
  for (const userState of states) {
    state.userStates.set(userState.userId, userState);
    if (state.user?.id === userState.userId) {
      state.user = {
        ...state.user,
        displayName: userState.displayName,
        role: userState.role,
        avatarColor: userState.avatarColor,
        avatarUrl: userState.avatarUrl,
      };
    }
  }
  if (state.user) updateUserPill(state.user);
  refreshPresenceDots();
  refreshUserAvatars();
  refreshMembersOnPresence();
  const nextOwn = ownId ? state.userStates.get(ownId)?.status : undefined;
  if (ownId && previousOwn !== 'online' && nextOwn === 'online' && state.room) {
    void markRoomRead(state.room.id);
  }
}

function applyUserState(userState: UserState): void {
  const own = state.user?.id === userState.userId;
  const previousStatus = own ? state.userStates.get(userState.userId)?.status : undefined;
  state.userStates.set(userState.userId, userState);
  if (own && state.user) {
    state.user = {
      ...state.user,
      displayName: userState.displayName,
      role: userState.role,
      avatarColor: userState.avatarColor,
      avatarUrl: userState.avatarUrl,
    };
    updateUserPill(state.user);
    if (previousStatus !== 'online' && userState.status === 'online' && state.room) {
      void markRoomRead(state.room.id);
    }
  }
  refreshPresenceDots();
  refreshUserAvatars();
  refreshMembersOnPresence();
}

let registrationLinkRequest = 0;
let versionRequest = 0;

/** The sign-in prompt only advertises registration while the server switch is on. */
async function refreshRegistrationLink(): Promise<void> {
  if (loginView.hidden) return;
  const request = ++registrationLinkRequest;
  try {
    const response = await api<{ enabled: boolean }>('/api/registration/status');
    if (request !== registrationLinkRequest) return;
    loginRegisterLink.hidden = response.enabled !== true;
  } catch {
    if (request === registrationLinkRequest) loginRegisterLink.hidden = true;
  }
}

/** Show the running Inumio version in the sidebar footer on every app page. */
async function refreshSidebarVersion(): Promise<void> {
  const request = ++versionRequest;
  try {
    const response = await api<{ version?: unknown }>('/api/health');
    if (request !== versionRequest) return;
    const version = typeof response.version === 'string' ? response.version.trim() : '';
    sidebarVersionText.textContent = version ? `Inumio v${version}` : '';
    sidebarVersion.hidden = version === '';
  } catch {
    if (request === versionRequest) sidebarVersion.hidden = true;
  }
}

function resolveConditionalArmed(): void {
  const resolve = conditionalPasskeyArmed;
  conditionalPasskeyArmed = undefined;
  resolve?.();
}

function stopConditionalPasskey(): void {
  conditionalPasskeyGeneration += 1;
  conditionalPasskeyActive = false;
  conditionalPasskeyController?.abort();
  conditionalPasskeyController = undefined;
  resolveConditionalArmed();
}

function armConditionalPasskey(): Promise<void> {
  if (conditionalPasskeyActive || loginView.hidden || state.user) return Promise.resolve();
  const armed = new Promise<void>((resolve) => {
    conditionalPasskeyArmed = resolve;
  });
  void startConditionalPasskey();
  return armed;
}

function ensureConditionalPasskey(): void {
  if (conditionalPasskeyActive || loginView.hidden || state.user) return;
  if (!recoverForm.hidden) return;
  void startConditionalPasskey();
}

async function completePasskeySignIn(
  flowId: string,
  credential: PasskeyAssertionResponseJSON,
): Promise<void> {
  const response = await api<
    {
      user: PublicUser;
      states?: UserState[];
      detailedReadReceipts?: boolean;
      markdownEnabled?: boolean;
      pendingRegistrations?: number;
    } & AccountSecurity
  >('/api/auth/passkey/login', {
    method: 'POST',
    body: JSON.stringify({ flowId, credential }),
  });
  await startApp(response.user, response.states ?? [], {
    mustChangePassword: response.mustChangePassword,
    recoveryCodesRemaining: response.recoveryCodesRemaining,
  }, {
    detailedReadReceipts: response.detailedReadReceipts ?? true,
    markdownEnabled: response.markdownEnabled ?? true,
  }, response.pendingRegistrations ?? 0);
  clearRegistrationResume();
}

/**
 * Empty the workspace the previous account rendered. Signing out hides the app but leaves
 * its room list, messages, and other account data in the document. A sign-in can reuse
 * that same document; the forced-password branch deliberately loads no new data, so
 * without this the old workspace would remain visible behind the password modal.
 */
function resetWorkspaceClient(): void {
  if (state.searchTimer !== undefined) {
    window.clearTimeout(state.searchTimer);
    state.searchTimer = undefined;
  }
  if (state.typingIdleTimer !== undefined) {
    window.clearTimeout(state.typingIdleTimer);
    state.typingIdleTimer = undefined;
  }
  liveMessageFrames.clear();
  state.room = undefined;
  state.rooms = [];
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  state.pendingMessageFocus = undefined;
  state.pendingUpload = undefined;
  discardUploadDraft();
  state.uploading = false;
  state.typingByRoom.clear();
  state.typingSentRoomId = undefined;
  state.typingLastSentAt = 0;
  state.directoryChannels = [];
  state.directoryHasNew = false;
  state.directoryOpen = false;
  state.directoryQuery = '';
  state.lastApertureRoomId = undefined;
  state.adminRooms = [];
  state.adminUsers = [];
  state.adminRoom = undefined;
  state.adminMembers = [];
  state.adminEditingUser = undefined;
  state.adminRegistrations = { enabled: false, pending: [], declined: [], pendingCount: 0 };
  state.pendingRegistrations = 0;
  state.adminUpdates = undefined;
  state.adminUpdateControl = undefined;
  state.availableUpdate = undefined;
  state.notificationSettings = {
    desktopEnabled: true,
    alertLevel: 'all',
    sound: DEFAULT_SOUND,
    volume: 80,
  };
  closeMessageMenu();
  closeMessageActions();
  closeMiniProfile();
  hideMentionMenu();
  closeEmojiPicker();
  roomList.replaceChildren();
  messageList.replaceChildren();
  directoryList.replaceChildren();
  directoryNudge.replaceChildren();
  notificationsBody.replaceChildren();
  searchResults.replaceChildren();
  typingIndicator.replaceChildren();
  typingIndicator.hidden = true;
  unreadBar.hidden = true;
  composerInput.value = '';
  updateMessageCounter(composerCounter, '');
  renderComposerAttachment();
  roomTitle.textContent = 'Inumio';
  roomAvatar.replaceChildren();
  roomAvatar.textContent = '#';
  roomAvatar.classList.remove('has-icon');
  roomAvatar.style.backgroundColor = '';
  delete roomAvatar.dataset.avatarUser;
  roomHash.replaceChildren();
  roomHash.classList.remove('private');
  roomHash.textContent = '#';
  roomHash.hidden = false;
  directoryPane.hidden = true;
  renderRooms();
  renderMessages();
  renderTypingIndicator();
  renderUnreadBar();
  updateDirectoryHint();
  updateUnreadTitle();
}

async function startConditionalPasskey(): Promise<void> {
  if (conditionalPasskeyActive || loginView.hidden || state.user) {
    resolveConditionalArmed();
    return;
  }
  const startGeneration = conditionalPasskeyGeneration;
  let available = false;
  try {
    available = await passkeyConditionalAvailable();
  } catch {
    available = false;
  }
  if (
    !available ||
    conditionalPasskeyActive ||
    loginView.hidden ||
    state.user ||
    startGeneration !== conditionalPasskeyGeneration
  ) {
    resolveConditionalArmed();
    return;
  }
  const generation = conditionalPasskeyGeneration + 1;
  conditionalPasskeyGeneration = generation;
  const controller = new AbortController();
  conditionalPasskeyController = controller;
  conditionalPasskeyActive = true;
  let flowId = '';
  let selected: PasskeyAssertionResponseJSON | undefined;
  try {
    const optionsResponse = await api<{ flowId: string; options: PasskeyRequestOptions }>(
      '/api/auth/passkey/options',
      {
        method: 'POST',
        body: JSON.stringify({ conditional: true }),
        signal: controller.signal,
      },
    );
    if (generation !== conditionalPasskeyGeneration) return;
    flowId = optionsResponse.flowId;
    const credential = getPasskeyCredential(optionsResponse.options, {
      mediation: 'conditional',
      signal: controller.signal,
    });
    // navigator.credentials.get is pending; focus the username field now so Safari
    // attaches its passkey suggestion to that focus.
    resolveConditionalArmed();
    selected = await credential;
  } catch {
    // Conditional autofill is passive. A cancelled, timed-out, unsupported or network-
    // failed request stays quiet; the password form and the explicit button remain.
    return;
  } finally {
    resolveConditionalArmed();
    if (generation === conditionalPasskeyGeneration) {
      conditionalPasskeyActive = false;
      if (conditionalPasskeyController === controller) conditionalPasskeyController = undefined;
    }
  }
  if (generation !== conditionalPasskeyGeneration || !selected) return;
  loginError.hidden = true;
  try {
    await completePasskeySignIn(flowId, selected);
  } catch (error) {
    loginError.textContent =
      error instanceof Error ? error.message : 'could not sign in with a passkey';
    loginError.hidden = false;
  }
}

function showLogin(message?: string): void {
  stopConditionalPasskey();
  closeMiniProfile();
  state.stopping = true;
  stopConnection();
  stopTyping();
  state.typingByRoom.clear();
  renderTypingIndicator();
  state.user = undefined;
  state.userStates.clear();
  state.mustChangePassword = false;
  state.recoveryCodesRemaining = 0;
  state.forcedPassword = false;
  applyOwnPresence(undefined);
  resetImagePlaygroundClient();
  state.room = undefined;
  state.rooms = [];
  liveMessageFrames.clear();
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  state.subscribedRooms.clear();
  state.adminRooms = [];
  state.adminUsers = [];
  state.adminMembers = [];
  state.adminRegistrations = { enabled: false, pending: [], declined: [], pendingCount: 0 };
  state.pendingRegistrations = 0;
  state.adminUpdates = undefined;
  state.adminUpdateControl = undefined;
  state.availableUpdate = undefined;
  adminUpdateChecking = false;
  adminUpdateRequestError = undefined;
  adminUpdateSettingsBusy = false;
  announcedUpdateReleaseId = undefined;
  renderRegistrationBadges();
  state.adminRoom = undefined;
  state.pendingUpload = undefined;
  discardUploadDraft();
  state.uploading = false;
  state.apertureRoomFilter = 'all';
  state.lastApertureRoomId = undefined;
  renderComposerAttachment();
  resetWorkspaceClient();
  closeAllModals();
  closeUserMenu();
  closeMobileNav();
  delete document.body.dataset.socket;
  delete document.body.dataset.subscribed;
  // The tab title carries the signed-in unread count. Clear it with the workspace so a
  // signed-out tab never keeps a previous account's notification count.
  updateUnreadTitle();
  appView.hidden = true;
  document.body.classList.remove('app-open');
  loginView.hidden = false;
  loginError.hidden = true;
  loginPassword.value = '';
  loginPasskey.disabled = false;
  loginPasskeyRow.hidden = !passkeysSupported();
  hideRecoveryForm();
  // An invalid session landing on an app route should not leave a stale room URL in the
  // address bar. Registration/setup have their own pages, and an invite link must keep
  // its token so it can resume after sign-in.
  const currentPath = location.pathname;
  if (
    currentPath !== '/login' &&
    currentPath !== '/register' &&
    currentPath !== '/setup' &&
    !currentPath.startsWith('/join/')
  ) {
    history.replaceState(null, '', '/login');
  }
  void refreshRegistrationLink();
  if (message) {
    loginError.textContent = message;
    loginError.hidden = false;
  }
  const armed = armConditionalPasskey();
  void Promise.race([
    armed,
    new Promise<void>((resolve) => window.setTimeout(resolve, 400)),
  ]).then(() => {
    if (loginView.hidden || state.user) return;
    window.setTimeout(() => {
      if (!loginView.hidden && !state.user && recoverForm.hidden) loginUsername.focus();
    }, 0);
  });
}

async function signOut(): Promise<void> {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // The cookie is cleared on the next 401 either way.
  }
  showLogin();
  // Do not leave the previous account's channel URL in the address bar. A new user who
  // signs in on this same browser must get the normal landing, not that channel. The
  // invite link is the one exception: it is resumed after signing in.
  if (!location.pathname.startsWith('/join/') && location.pathname !== '/login') {
    history.replaceState(null, '', '/login');
  }
}

function updateUserPill(user: PublicUser): void {  userMark.replaceChildren();
  const avatarUrl = safeRenderUrl(user.avatarUrl);
  const hasAvatar = Boolean(avatarUrl);
  userMenuButton.classList.toggle('has-avatar', hasAvatar);
  if (avatarUrl) {
    const image = document.createElement('img');
    image.src = avatarUrl;
    image.alt = '';
    userMark.append(image);
  } else {
    userMark.textContent = (user.displayName || user.username).slice(0, 1).toUpperCase();
  }
  adminButton.hidden = user.role !== 'admin';
  applyOwnPresence(state.userStates.get(user.id));
  renderApertureUserMark(apertureHeaderAvatarMark, user);
  renderApertureUserMark(apertureRailAvatarMark, user);
}

function renderApertureUserMark(element: HTMLElement, user: PublicUser): void {
  element.replaceChildren();
  const avatarUrl = safeRenderUrl(user.avatarUrl);
  if (avatarUrl) {
    const image = document.createElement('img');
    image.src = avatarUrl;
    image.alt = '';
    element.append(image);
    return;
  }
  element.textContent = (user.displayName || user.username).slice(0, 1).toUpperCase();
}

function isPhoneLayout(): boolean {
  return apertureLayout?.getMode() === 'phone';
}

function isTabletLayout(): boolean {
  return apertureLayout?.getMode() === 'tablet';
}

function isApertureLayout(): boolean {
  const mode = apertureLayout?.getMode();
  return mode === 'phone' || mode === 'tablet';
}

function roomPath(room: Room): string {
  return room.kind === 'dm'
    ? `/direct/${encodeURIComponent(room.id)}`
    : `/channel/${encodeURIComponent(room.name)}`;
}

function renderApertureNav(): void {
  for (const button of apertureNavButtons) {
    const target = button.dataset.apertureNav;
    const active =
      target === 'chats'
        ? state.apertureView === 'chats' ||
          state.apertureView === 'room' ||
          state.apertureRoomListOpen
        : target === 'directory'
          ? state.apertureView === 'directory'
          : target === 'gallery'
            ? state.apertureView === 'image-playground' ||
              state.apertureView === 'community-gallery'
            : false;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  updateApertureGalleryTab();
}

function updateApertureGalleryTab(): void {
  const button = apertureNavButtons.find(
    (entry) => entry.dataset.apertureNav === 'gallery',
  );
  if (!button) return;
  if (
    state.apertureView === 'image-playground' ||
    state.apertureView === 'community-gallery'
  ) {
    button.hidden = false;
    return;
  }
  const community = state.communityGalleryStatus?.available === true;
  const playground = state.imagePlayground;
  const privateAvailable =
    !playground || playground.generationAvailable || playground.galleryCount > 0;
  button.hidden = !community && !privateAvailable;
}

function setApertureView(view: ApertureView): void {
  state.apertureView = view;
  appView.dataset.apertureView = view;
  renderApertureNav();
}

/**
 * Return the phone shell to the Chats list. The room, its messages and the draft
 * stay in memory so re-entering the same room resumes where the reader was.
 */
function showApertureChatsList(options: { history?: 'push' | 'replace' | 'none' } = {}): void {
  closeImageViewer({ restoreFocus: false });
  clearRoomNotFound();
  hideDirectory();
  hideImagePlayground();
  hideCommunityGallery();
  closeMobileNav();
  stopTyping();
  setApertureView('chats');
  if (options.history === 'push') history.pushState({ apertureChats: true }, '', '/');
  else if (options.history === 'replace') history.replaceState({ apertureChats: true }, '', '/');
}

let apertureRoomListFocusBefore: HTMLElement | undefined;

function apertureRoomListFocusables(): HTMLElement[] {
  const sidebar = document.querySelector<HTMLElement>('.sidebar');
  if (!sidebar) return [];
  return [...sidebar.querySelectorAll<HTMLElement>(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  )].filter(
    (element) =>
      !element.hasAttribute('disabled') &&
      !element.hidden &&
      element.getClientRects().length > 0,
  );
}

function openApertureRoomList(): void {
  if (!isTabletLayout() || window.innerWidth >= 980 || state.apertureRoomListOpen) return;
  state.apertureRoomListOpen = true;
  apertureRoomListFocusBefore =
    document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  appView.classList.add('room-list-open');
  apertureRoomListBackdrop.hidden = false;
  mobileNavButton.setAttribute('aria-expanded', 'true');
  renderApertureNav();
  requestAnimationFrame(() => {
    const active = roomList.querySelector<HTMLElement>('.sidebar-item.active');
    const first = roomList.querySelector<HTMLElement>('.sidebar-item');
    (active ?? first ?? apertureSearch).focus({ preventScroll: true });
  });
}

function closeApertureRoomList(options: { restoreFocus?: boolean } = {}): void {
  if (!state.apertureRoomListOpen) return;
  state.apertureRoomListOpen = false;
  appView.classList.remove('room-list-open');
  apertureRoomListBackdrop.hidden = true;
  mobileNavButton.setAttribute('aria-expanded', 'false');
  renderApertureNav();
  const target = apertureRoomListFocusBefore;
  apertureRoomListFocusBefore = undefined;
  if (options.restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
}

function toggleApertureRoomList(): void {
  if (state.apertureRoomListOpen) closeApertureRoomList({ restoreFocus: true });
  else openApertureRoomList();
}

function apertureRoomListTrapTab(event: KeyboardEvent): void {
  if (!state.apertureRoomListOpen || event.key !== 'Tab') return;
  const elements = apertureRoomListFocusables();
  if (elements.length === 0) return;
  const first = elements[0]!;
  const last = elements[elements.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey) {
    if (!active || !(active instanceof Node) || !document.querySelector('.sidebar')?.contains(active) || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus();
  }
}

function backToApertureChats(): void {
  const fromChats =
    (history.state as { apertureFromChats?: boolean } | null)?.apertureFromChats === true;
  if (fromChats) {
    history.back();
    return;
  }
  showApertureChatsList({ history: 'replace' });
}

function openRoomFromList(room: Room): void {
  if (isPhoneLayout() && state.apertureView === 'chats' && state.room?.id === room.id) {
    setApertureView('room');
    history.pushState({ room: room.id, apertureFromChats: true }, '', roomPath(room));
    requestAnimationFrame(() => {
      if (state.room?.id === room.id) scrollToBottom();
    });
    return;
  }
  void selectRoom(room, true);
}

function syncApertureViewForLayout(): void {
  if (!apertureLayout || apertureLayout.getMode() === 'desktop') return;
  if (state.directoryOpen) {
    setApertureView('directory');
    return;
  }
  if (state.imagePlaygroundOpen) {
    setApertureView('image-playground');
    return;
  }
  if (state.communityGalleryOpen) {
    setApertureView('community-gallery');
    return;
  }
  if (location.pathname === '/directory') {
    setApertureView('directory');
    return;
  }
  if (location.pathname === '/image-playground') {
    setApertureView('image-playground');
    return;
  }
  if (location.pathname === '/community-gallery') {
    setApertureView('community-gallery');
    return;
  }
  if (location.pathname === '/') {
    setApertureView('chats');
    return;
  }
  if (isRoomRoute()) {
    setApertureView('room');
    return;
  }
  setApertureView(state.room ? 'room' : 'chats');
}

function applyApertureLayout(mode: LayoutMode): void {
  if (appView.hidden) return;
  if (mode === 'desktop') {
    closeApertureRoomList();
    // Leaving the phone Chats screen for the desktop workspace: restore the desktop
    // root behavior without reloading the app or dropping the open room.
    if (location.pathname === '/') {
      if (state.room) history.replaceState({ room: state.room.id }, '', roomPath(state.room));
      else if (
        !state.directoryOpen &&
        !state.imagePlaygroundOpen &&
        !state.communityGalleryOpen
      ) {
        const landing = landingRoom(state.rooms);
        if (landing) void selectRoom(landing, false);
      }
    }
    renderRooms();
    return;
  }
  closeMobileNav();
  syncApertureViewForLayout();
  if (mode === 'tablet' && location.pathname === '/') {
    if (state.room) {
      history.replaceState({ room: state.room.id }, '', roomPath(state.room));
      setApertureView('room');
    } else if (
      !state.directoryOpen &&
      !state.imagePlaygroundOpen &&
      !state.communityGalleryOpen
    ) {
      const landing = landingRoom(state.rooms);
      if (landing) void selectRoom(landing, false);
      else void openDirectory(false);
    }
  }
  renderRooms();
}

function updateUnreadTitle(): void {
  const unread = state.rooms.reduce((total, room) => total + room.unreadCount, 0);
  document.title = unread > 0 ? `(${unread}) Inumio` : 'Inumio';
}

function updateHeader(room: Room): void {
  roomTitle.textContent = room.displayName;
  applyRoomAvatar(roomAvatar, room, roomAvatarText(room));
  renderRoomGlyph(roomHash, room);
  starButton.setAttribute('aria-pressed', room.isFavorite ? 'true' : 'false');
  const favoriteLabel = room.isFavorite ? 'Remove from favorites' : 'Add to favorites';
  starButton.title = favoriteLabel;
  starButton.setAttribute('aria-label', favoriteLabel);
  // Prune is a channel-management action. Direct messages have no owner, and a plain
  // member never sees the trigger; the server enforces the same rule on every call.
  pruneButton.hidden =
    room.kind !== 'channel' ||
    !(state.user?.role === 'admin' || room.createdBy === state.user?.id);
  // The exit icon belongs to the room you are actually in. A public channel row the
  // viewer has not joined has no membership to leave; clicking the row joins it first.
  leaveRoomButton.hidden = !isJoined(room);
  const leaveLabel = room.kind === 'dm' ? 'Leave direct message' : 'Leave channel';
  leaveRoomButton.title = leaveLabel;
  leaveRoomButton.setAttribute('aria-label', leaveLabel);
  apertureRoomSub.textContent =
    room.kind === 'dm' ? 'Direct message' : room.isPrivate ? 'Private channel' : 'Channel';
}

function openApertureSettingsHub(): void {
  closeUserMenu();
  apertureSettingsAdmin.hidden = state.user?.role !== 'admin';
  openModal(apertureSettingsModal);
}

function openApertureRoomActions(): void {
  const room = state.room;
  if (!room) return;
  apertureActionFavorite.textContent = room.isFavorite
    ? 'Remove from favorites'
    : 'Add to favorites';
  apertureActionPrune.hidden =
    room.kind !== 'channel' ||
    !(state.user?.role === 'admin' || room.createdBy === state.user?.id);
  apertureActionLeave.hidden = !isJoined(room);
  apertureActionLeave.textContent =
    room.kind === 'dm' ? 'Leave direct message' : 'Leave channel';
  openModal(apertureRoomActionsModal);
}

let favoritePending = false;

function applyFavorite(roomId: string, favorite: boolean): void {
  const room = state.rooms.find((entry) => entry.id === roomId);
  if (room) room.isFavorite = favorite;
  if (state.room?.id === roomId) {
    state.room.isFavorite = favorite;
    updateHeader(state.room);
  }
  renderRooms();
}

async function toggleFavorite(): Promise<void> {
  const room = state.room;
  if (!room || favoritePending || !isJoined(room)) return;
  const next = !room.isFavorite;
  favoritePending = true;
  starButton.disabled = true;
  applyFavorite(room.id, next);
  try {
    const response = await api<{ room: Room }>(
      `/api/rooms/${encodeURIComponent(room.id)}/favorite`,
      { method: 'POST', body: JSON.stringify({ favorite: next }) },
    );
    applyFavorite(room.id, response.room.isFavorite);
  } catch (error) {
    applyFavorite(room.id, !next);
    handleApiError(error, 'could not update this favorite');
  } finally {
    favoritePending = false;
    starButton.disabled = false;
  }
}

let leaveRoomBusy = false;

function leaveRoomLabel(room: Room): string {
  return room.kind === 'dm' ? `the direct message with ${room.displayName}` : `#${room.displayName}`;
}

function leaveRoomPrompt(room: Room): string {
  const label = leaveRoomLabel(room);
  // A private channel is rejoinable from the Directory only when the viewer is an admin;
  // a member's private channel disappears from their Directory when they leave it.
  const rejoinable =
    room.kind === 'channel' && (!room.isPrivate || state.user?.role === 'admin');
  const rejoin = rejoinable ? ' You can join it again from the Directory.' : '';
  return `Leave ${label}? The message history stays.${rejoin} You will stop receiving notifications for it.`;
}

/**
 * Remove the signed-in person from a room. The header exit icon and the Directory row's
 * Leave button share this: only the membership goes, and the sidebar and Directory are
 * refreshed from the server before the caller decides where the page should go.
 */
async function leaveRoomMembership(room: Room): Promise<boolean> {
  if (leaveRoomBusy || !isJoined(room)) return false;
  if (!window.confirm(leaveRoomPrompt(room))) return false;
  leaveRoomBusy = true;
  try {
    await api(`/api/rooms/${encodeURIComponent(room.id)}/leave`, { method: 'POST' });
    if (state.room?.id === room.id) {
      stopTyping();
      state.room = undefined;
      state.messages = [];
      state.hasMore = false;
      state.loadingOlder = false;
      reportViewing();
    }
    state.subscribedRooms.delete(room.id);
    state.typingByRoom.delete(room.id);
    document.body.dataset.subscribed = [...state.subscribedRooms].join(',');
    forgetDirectoryAdded(room.id);
    await loadRooms();
    await loadDirectory();
    return true;
  } catch (error) {
    handleApiError(error, 'could not leave this room');
    return false;
  } finally {
    leaveRoomBusy = false;
  }
}

/**
 * Leave the room open in the chat canvas through the header exit icon. The server keeps
 * every message; the client moves to another joined room, or to the Directory when none is
 * left. A public channel then shows Join again; a private channel also returns to Join for
 * an admin, while it and DMs leave a member's list entirely.
 */
async function leaveCurrentRoom(): Promise<void> {
  const room = state.room;
  if (!room || leaveRoomBusy || !isJoined(room)) return;
  leaveRoomButton.disabled = true;
  try {
    if (!(await leaveRoomMembership(room))) return;
    const label = leaveRoomLabel(room);
    const next = state.rooms.find((entry) => isJoined(entry));
    if (next) {
      await selectRoom(next, true);
    } else {
      // The sidebar is now empty; the channel is waiting with Join in the Directory.
      await openDirectory(false);
      showToast(`You left ${label}.`);
      return;
    }
    showToast(`You left ${label}.`);
  } catch (error) {
    handleApiError(error, 'could not leave this room');
  } finally {
    leaveRoomButton.disabled = false;
  }
}

function formatRoomListTime(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(date);
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function roomPreviewLabel(room: Room): string {
  const preview = room.lastMessagePreview?.trim();
  if (!preview) return '';
  const author =
    room.kind === 'channel' && room.lastMessageAuthor ? `${room.lastMessageAuthor}: ` : '';
  return `${author}${preview}`;
}

function messagePreviewText(message: Message): string {
  const body = message.body.replace(/\s+/g, ' ').trim();
  const first = message.attachments[0];
  if (first && body === first.filename.trim()) {
    return first.mime.toLowerCase().startsWith('image/')
      ? 'Photo'
      : first.mime.toLowerCase().startsWith('video/')
        ? 'Video'
        : 'File';
  }
  if (!body) return first ? 'File' : '';
  return body.length <= 120 ? body : `${body.slice(0, 119).trimEnd()}…`;
}

function makeRoomButton(room: Room): HTMLButtonElement {
  const button = h('button', 'sidebar-item');
  button.type = 'button';
  button.dataset.roomId = room.id;
  button.title = `${roomIcon(room)}${room.displayName}`;
  if (state.room?.id === room.id) {
    button.classList.add('active');
    button.setAttribute('aria-current', 'page');
  }

  const avatar = h('span', 'room-avatar');
  applyRoomAvatar(avatar, room, roomAvatarText(room));
  avatar.setAttribute('aria-hidden', 'true');
  button.append(avatar);

  if (!room.iconUrl) {
    const glyph = h('span', 'room-hash');
    glyph.setAttribute('aria-hidden', 'true');
    renderRoomGlyph(glyph, room);
    button.append(glyph);
  }

  const name = h('span', 'room-name', room.displayName);
  button.append(name);
  button.addEventListener('click', () => {
    openRoomFromList(room);
  });

  if (!isJoined(room)) {
    button.title = `Join ${roomIcon(room)}${room.displayName}`;
    button.append(h('span', 'room-join-mark', 'Join'));
    return button;
  }

  if (room.kind === 'dm' && room.otherUser) {
    const presence = makePresenceDot(room.otherUser.id);
    presence.classList.add('room-presence');
    avatar.append(presence);
  }

  if (room.lastMessageAt) {
    const time = document.createElement('time');
    time.className = 'room-time';
    time.dateTime = room.lastMessageAt;
    time.textContent = formatRoomListTime(room.lastMessageAt);
    button.append(time);
  }
  const preview = h('span', 'room-preview', roomPreviewLabel(room));
  button.append(preview);

  const badges = h('span', 'room-badges');
  if (room.mentionCount > 0) {
    badges.append(
      h('span', 'room-badge mention-badge', `@${room.mentionCount > 99 ? '99+' : room.mentionCount}`),
    );
  }
  if (room.unreadCount > 0) {
    badges.append(h('span', 'room-badge', room.unreadCount > 99 ? '99+' : String(room.unreadCount)));
  }
  if (badges.childElementCount > 0) button.append(badges);
  return button;
}

function appendRoomSection(title: string, rooms: Room[]): void {
  if (rooms.length === 0) return;
  roomList.append(h('div', 'sidebar-section-title', title));
  for (const room of rooms) roomList.append(makeRoomButton(room));
}

function renderRooms(): void {
  roomList.replaceChildren();
  // The sidebar is the person's membership, not the workspace catalogue. Public
  // channels the viewer has not joined live in the Directory behind the globe icon.
  const joined = state.rooms.filter((room) => isJoined(room));
  const unreadTotal = joined.reduce(
    (total, room) => total + (room.unreadCount > 0 || room.mentionCount > 0 ? 1 : 0),
    0,
  );
  apertureUnreadFilterCount.textContent = String(unreadTotal);
  apertureUnreadFilterCount.hidden = unreadTotal === 0;
  const activeFilter = isApertureLayout() ? state.apertureRoomFilter : 'all';
  for (const button of apertureFilters) {
    const active = button.dataset.apertureFilter === activeFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const visible = joined.filter((room) => {
    if (activeFilter === 'unread') {
      return room.unreadCount > 0 || room.mentionCount > 0;
    }
    if (activeFilter === 'channels') return room.kind === 'channel';
    if (activeFilter === 'direct') return room.kind === 'dm';
    return true;
  });
  const favorites = visible.filter((room) => room.isFavorite);
  const channels = visible.filter((room) => !room.isFavorite && room.kind === 'channel');
  const dms = visible.filter((room) => !room.isFavorite && room.kind === 'dm');
  appendRoomSection('Favorites', favorites);
  appendRoomSection('Channels', channels);
  appendRoomSection('Direct Messages', dms);
  if (favorites.length === 0 && channels.length === 0 && dms.length === 0) {
    const empty = h('div', 'empty-room');
    const emptyTitle =
      activeFilter === 'unread'
        ? 'No unread conversations.'
        : activeFilter === 'direct'
          ? 'No direct messages yet.'
          : activeFilter === 'channels'
            ? 'No rooms yet.'
            : 'No channels yet.';
    empty.append(h('p', 'empty-room-title', emptyTitle));
    if (activeFilter === 'all' || activeFilter === 'channels') {
      const browse = h('button', 'directory-link', 'Browse channels');
      browse.type = 'button';
      browse.addEventListener('click', () => void openDirectory(true));
      empty.append(browse);
    }
    roomList.append(empty);
  }
  updateUnreadTitle();
  renderUnreadBar();
}

/** Show the globe's look and accessible name for the "new channels" hint. */
function updateDirectoryHint(): void {
  const hasNew = state.directoryHasNew;
  directoryButton.classList.toggle('has-new', hasNew);
  directoryButton.setAttribute('aria-label', hasNew ? 'Directory, new channels' : 'Directory');
  directoryButton.title = hasNew ? 'Directory — new channels' : 'Directory';
}

/** How long the Directory shows its added! confirmation before the button becomes Leave. */
const DIRECTORY_ADDED_PAUSE_MS = 3_000;
const directoryAddedTimers = new Map<string, number>();

function rememberDirectoryAdded(roomId: string): void {
  const existing = directoryAddedTimers.get(roomId);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    directoryAddedTimers.delete(roomId);
    renderDirectory();
  }, DIRECTORY_ADDED_PAUSE_MS);
  directoryAddedTimers.set(roomId, timer);
}

function forgetDirectoryAdded(roomId: string): void {
  const timer = directoryAddedTimers.get(roomId);
  if (timer !== undefined) window.clearTimeout(timer);
  directoryAddedTimers.delete(roomId);
}

function directoryMatches(room: DirectoryChannel): boolean {
  const query = state.directoryQuery.trim().toLowerCase();
  if (!query) return true;
  return (
    room.displayName.toLowerCase().includes(query) ||
    room.name.toLowerCase().includes(query) ||
    (room.topic ?? '').toLowerCase().includes(query)
  );
}

function makeDirectoryRow(room: DirectoryChannel): HTMLElement {
  const row = h('div', 'directory-row');
  row.dataset.roomId = room.id;

  const avatar = h('span', 'room-avatar directory-avatar');
  applyRoomAvatar(avatar, room, roomAvatarText(room));
  avatar.setAttribute('aria-hidden', 'true');
  row.append(avatar);

  const main = h('div', 'directory-channel-main');
  const nameButton = h('button', 'directory-channel-name');
  nameButton.type = 'button';
  nameButton.title = `Open #${room.displayName}`;
  nameButton.append(h('span', 'directory-channel-hash', '#'));
  nameButton.append(h('span', 'directory-channel-title', room.displayName));
  nameButton.addEventListener('click', () => void openDirectoryChannel(room));
  main.append(nameButton);
  if (room.topic) main.append(h('p', 'directory-channel-topic', room.topic));
  row.append(main);

  const members = h(
    'span',
    'directory-meta directory-members',
    `${room.memberCount} ${room.memberCount === 1 ? 'member' : 'members'}`,
  );
  row.append(members);
  const created = h('time', 'directory-meta directory-created', formatDate(room.createdAt));
  created.dateTime = room.createdAt;
  row.append(created);

  const joined = isJoined(room);
  // A fresh join shows added! for three seconds, then the same button settles on Leave.
  // A row that is already joined when the Directory appears opens directly on Leave.
  const justAdded = joined && directoryAddedTimers.has(room.id);
  const join = h(
    'button',
    `directory-join${joined && !justAdded ? ' is-leave' : ''}${justAdded ? ' is-added' : ''}`,
    justAdded ? 'added!' : joined ? 'Leave' : 'Join',
  );
  join.type = 'button';
  join.dataset.joinRoom = room.id;
  join.disabled = justAdded;
  join.title = justAdded
    ? `You have added #${room.displayName}`
    : joined
      ? `Leave #${room.displayName}`
      : `Join #${room.displayName}`;
  join.setAttribute(
    'aria-label',
    justAdded
      ? `#${room.displayName}, added`
      : joined
        ? `Leave #${room.displayName}`
        : `Join #${room.displayName}`,
  );
  if (joined) {
    if (!justAdded) join.addEventListener('click', () => void leaveDirectoryChannel(room));
  } else {
    join.addEventListener('click', () => void joinDirectoryChannel(room, false));
  }
  row.append(join);
  return row;
}

function renderDirectory(): void {
  if (!state.directoryOpen) return;
  const visible = state.directoryChannels
    .filter(directoryMatches)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
  directoryCount.textContent = `${state.directoryChannels.length} ${
    state.directoryChannels.length === 1 ? 'channel' : 'channels'
  }`;

  directoryNudge.replaceChildren();
  directoryNudge.hidden = true;
  const joinedChannels = state.directoryChannels.filter((room) => isJoined(room));
  const unjoined = state.directoryChannels.filter((room) => !isJoined(room));
  // A General channel is the preferred first stop. A workspace that renamed or removed
  // it still gets a nudge: the oldest available channel stands in rather than leaving a
  // brand-new account without a way forward.
  const general = unjoined.find(
    (room) =>
      room.name.toLowerCase() === 'general' || room.displayName.toLowerCase() === 'general',
  );
  const suggested =
    general ??
    [...unjoined].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (joinedChannels.length === 0 && suggested) {
    directoryNudge.replaceChildren(
      h('div', 'directory-nudge-copy', 'Not sure where to start?'),
      h(
        'span',
        'directory-nudge-hint',
        `Join #${suggested.displayName} to see how the workspace talks.`,
      ),
    );
    const suggestion = h(
      'button',
      'directory-join directory-nudge-join',
      `Join #${suggested.displayName}`,
    );
    suggestion.type = 'button';
    suggestion.addEventListener('click', () => void joinDirectoryChannel(suggested, true));
    directoryNudge.append(suggestion);
    directoryNudge.hidden = false;
  }

  directoryList.replaceChildren();
  if (state.directoryChannels.length === 0) {
    directoryList.append(
      h('div', 'empty-room', 'No channels are available yet. When someone creates one it will appear here.'),
    );
    return;
  }
  if (visible.length === 0) {
    directoryList.append(h('div', 'empty-room', 'No channels match your search.'));
    return;
  }
  for (const room of visible) directoryList.append(makeDirectoryRow(room));
}

let directoryJoinBusy = false;

/** Join a channel from the Directory, keeping the page open unless the caller opens it. */
async function joinDirectoryChannel(room: DirectoryChannel, openAfter: boolean): Promise<void> {
  if (directoryJoinBusy) return;
  directoryJoinBusy = true;
  try {
    if (!isJoined(room)) {
      await api(`/api/rooms/${encodeURIComponent(room.id)}/join`, { method: 'POST' });
      rememberDirectoryAdded(room.id);
      showToast(`You joined #${room.displayName}.`);
    }
    await loadRooms();
    await loadDirectory();
    if (openAfter) {
      const updated = state.rooms.find((entry) => entry.id === room.id);
      if (updated) await selectRoom(updated, true);
    }
  } catch (error) {
    handleApiError(error, 'could not join this channel');
  } finally {
    directoryJoinBusy = false;
  }
}

/** Leave a channel from its Directory row and stay on the Directory page. */
async function leaveDirectoryChannel(room: DirectoryChannel): Promise<void> {
  if (!(await leaveRoomMembership(room))) return;
  showToast(`You left ${leaveRoomLabel(room)}.`);
}

/** Open a row's channel; an unjoined row joins first, exactly like its Join button. */
async function openDirectoryChannel(room: DirectoryChannel): Promise<void> {
  if (!isJoined(room)) {
    await joinDirectoryChannel(room, true);
    return;
  }
  await selectRoom(room, true);
}

async function loadDirectory(): Promise<void> {
  const snapshot = await api<DirectorySnapshot>('/api/directory');
  state.directoryChannels = snapshot.channels;
  state.directoryHasNew = snapshot.hasNew;
  updateDirectoryHint();
  renderDirectory();
  // A new row that lands while the page is already on screen has been seen.
  if (state.directoryOpen && state.directoryHasNew) await markDirectorySeen();
}

let directorySeenPending: Promise<void> | undefined;

async function markDirectorySeen(): Promise<void> {
  state.directoryHasNew = false;
  updateDirectoryHint();
  if (directorySeenPending) return directorySeenPending;
  directorySeenPending = (async () => {
    try {
      await api('/api/directory/seen', { method: 'POST' });
    } catch {
      // The hint is advisory; the next Directory refresh repairs it.
    } finally {
      directorySeenPending = undefined;
    }
  })();
  return directorySeenPending;
}

function hideDirectory(): void {
  if (!state.directoryOpen) return;
  state.directoryOpen = false;
  directoryPane.hidden = true;
  roomHeader.hidden = false;
}

/**
 * The Directory page replaces the room canvas and clears the global hint. With no joined
 * channels it is also the default landing surface, so a new account never sees an empty
 * chat and cannot accidentally auto-join the first public channel.
 */
async function openDirectory(push: boolean): Promise<void> {
  closeImageViewer({ restoreFocus: false });
  clearRoomNotFound();
  hideImagePlayground();
  hideDirectory();
  hideCommunityGallery();
  closeMobileNav();
  stopTyping();
  state.directoryOpen = true;
  state.room = undefined;
  setApertureView('directory');
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  state.directoryQuery = '';
  directorySearch.value = '';
  reportViewing();
  roomHeader.hidden = true;
  messagesScroll.hidden = true;
  composer.hidden = true;
  unreadBar.hidden = true;
  directoryPane.hidden = false;
  if (push) history.pushState({ directory: true }, '', '/directory');
  else if (location.pathname !== '/directory') history.replaceState({ directory: true }, '', '/directory');
  renderRooms();
  renderDirectory();
  try {
    await loadDirectory();
  } catch (error) {
    handleApiError(error, 'could not load the Directory');
  }
  await markDirectorySeen();
}


/* ---------------------------------------------------------------- image playground */

const IMAGE_PLAYGROUND_PROMPT_MAX = 2000;

let imagePlaygroundPrunePlan: ImagePlaygroundSavePlan | undefined;
let imagePlaygroundPruneTargetId: string | undefined;
let imagePlaygroundPruneBusy = false;
let imagePlaygroundPruneFinished = false;

function updateImagePlaygroundCounter(): void {
  imagePlaygroundCounter.textContent =
    `${imagePlaygroundPrompt.value.length.toLocaleString()} / ${IMAGE_PLAYGROUND_PROMPT_MAX.toLocaleString()}`;
}

function setImagePlaygroundStatus(message: string, error = false): void {
  imagePlaygroundStatus.textContent = message;
  imagePlaygroundStatus.hidden = message.length === 0;
  imagePlaygroundStatus.classList.toggle('error', error);
}

function setImagePlaygroundView(full: boolean): void {
  state.imagePlaygroundFullOpen = full;
  imagePlaygroundHome.hidden = full;
  imagePlaygroundFull.hidden = !full;
}

function updateImagePlaygroundChrome(): void {
  const open = state.imagePlaygroundOpen;
  imagePlaygroundButton.classList.toggle('is-active', open);
  if (open) imagePlaygroundButton.setAttribute('aria-current', 'page');
  else imagePlaygroundButton.removeAttribute('aria-current');
  imagePlaygroundPane.hidden = !open;
}

/* ------------------------------------------------- image workflow knobs */

/** Names for what a checkpoint turned out to be, kept in step with the server's own words. */
const WORKFLOW_FAMILY_LABELS: Record<ModelFamily, string> = {
  sdxl: 'SDXL',
  sd15: 'SD 1.5',
  sd2: 'SD 2.x',
  flux: 'Flux',
  sd3: 'SD3',
  unknown: 'Unknown',
};

const WORKFLOW_VAE_DEFAULT = "Built-in (the checkpoint's own VAE)";

/** Give a number box the bounds the server computed, so the browser helps before the server refuses. */
function setNumberBounds(input: HTMLInputElement, min: number, max: number, step: number): void {
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
}

/** Keep a slider and the number box beside it showing the same value. */
function syncNumberSlider(number: HTMLInputElement, slider: HTMLInputElement): void {
  slider.min = number.min;
  slider.max = number.max;
  slider.step = number.step;
  if (number.value !== '') slider.value = number.value;
}

/** Wire a slider to its number box in both directions, reporting every change. */
function bindNumberSlider(
  number: HTMLInputElement,
  slider: HTMLInputElement,
  onChange: () => void,
): void {
  slider.addEventListener('input', () => {
    number.value = slider.value;
    onChange();
  });
  number.addEventListener('input', () => {
    if (number.value !== '') slider.value = number.value;
    onChange();
  });
}

/**
 * Fill a select from the server's own list. A saved value the list no longer offers stays
 * visible and marked: an empty dropdown would silently drop a working configuration.
 */
function fillWorkflowSelect(
  select: HTMLSelectElement,
  values: string[],
  current: string,
  extra?: { value: string; label: string },
): void {
  select.replaceChildren();
  if (extra) {
    const option = document.createElement('option');
    option.value = extra.value;
    option.textContent = extra.label;
    select.append(option);
  }
  if (current) {
    const option = document.createElement('option');
    option.value = current;
    option.textContent = values.includes(current)
      ? current
      : `${current} — saved, not offered by this ComfyUI`;
    select.append(option);
  }
  for (const value of values) {
    if (value === current) continue;
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
  select.value = current;
}

/** Ratio chips that set a width/height pair, marked active while the pair matches one. */
function renderResolutionChips(
  container: HTMLDivElement,
  presets: ImageResolutionPreset[],
  width: HTMLInputElement,
  height: HTMLInputElement,
  onPick: () => void,
): void {
  container.replaceChildren();
  for (const preset of presets) {
    const active = Number(width.value) === preset.width && Number(height.value) === preset.height;
    const chip = h('button', 'wf-chip');
    chip.type = 'button';
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) chip.classList.add('is-active');
    chip.append(h('span', 'wf-chip-size', `${preset.width} × ${preset.height}`));
    if (preset.label) chip.append(h('span', 'wf-chip-ratio', preset.label));
    chip.title = `${preset.label || 'Preset'} — ${preset.width} × ${preset.height}`;
    chip.addEventListener('click', () => {
      width.value = String(preset.width);
      height.value = String(preset.height);
      onPick();
    });
    container.append(chip);
  }
}

const IMAGE_PLAYGROUND_OVERRIDES_KEY = 'inumio.imagePlayground.overrides';

/** What the advanced panel shows: the admin's settings with this browser's kept choices on top. */
interface ImageAdvancedValues {
  width: number;
  height: number;
  steps: number;
  cfg: number;
  denoise: number;
  samplerName: string;
  scheduler: string;
  negativePrompt: string;
}

/** The settings the last generation actually ran with, kept so the result can say so. */
let imagePlaygroundResultSettings: { id: string; settings: ImageWorkflowSettings } | null = null;

function readStoredImageOverrides(): ImageWorkflowOverrides | null {
  try {
    const raw = window.localStorage.getItem(IMAGE_PLAYGROUND_OVERRIDES_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as ImageWorkflowOverrides;
  } catch {
    return null;
  }
}

function storeImageOverrides(overrides: ImageWorkflowOverrides | null): void {
  try {
    if (!overrides || Object.keys(overrides).length === 0) {
      window.localStorage.removeItem(IMAGE_PLAYGROUND_OVERRIDES_KEY);
    } else {
      window.localStorage.setItem(IMAGE_PLAYGROUND_OVERRIDES_KEY, JSON.stringify(overrides));
    }
  } catch {
    // Storage can be full or blocked; only the memory of these choices is then lost.
  }
}

function imagePlaygroundAdvancedValues(): ImageAdvancedValues {
  const payload = state.imagePlayground;
  const workflow = payload?.workflow;
  const values: ImageAdvancedValues = {
    width: workflow?.width ?? 0,
    height: workflow?.height ?? 0,
    steps: workflow?.steps ?? 0,
    cfg: workflow?.cfg ?? 0,
    denoise: workflow?.denoise ?? 1,
    samplerName: workflow?.samplerName ?? '',
    scheduler: workflow?.scheduler ?? '',
    negativePrompt: workflow?.negativePrompt ?? '',
  };
  const options = payload?.options;
  const stored = readStoredImageOverrides();
  if (!options || !stored) return values;
  const limits = options.limits;
  const fits = (value: unknown, bounds: { min: number; max: number }): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= bounds.min && value <= bounds.max;
  const width = stored.width;
  const height = stored.height;
  if (fits(width, limits.width) && width % 8 === 0) values.width = width;
  if (fits(height, limits.height) && height % 8 === 0) values.height = height;
  if (fits(stored.steps, limits.steps)) values.steps = stored.steps;
  if (fits(stored.cfg, limits.cfg)) values.cfg = stored.cfg;
  if (fits(stored.denoise, limits.denoise)) values.denoise = stored.denoise;
  if (typeof stored.samplerName === 'string' && options.samplers.includes(stored.samplerName)) {
    values.samplerName = stored.samplerName;
  }
  if (typeof stored.scheduler === 'string' && options.schedulers.includes(stored.scheduler)) {
    values.scheduler = stored.scheduler;
  }
  if (
    typeof stored.negativePrompt === 'string' &&
    stored.negativePrompt.length <= limits.negativePromptMax
  ) {
    values.negativePrompt = stored.negativePrompt;
  }
  return values;
}

function renderImagePlaygroundChips(): void {
  const options = state.imagePlayground?.options;
  if (!options) return;
  renderResolutionChips(
    imagePlaygroundResolutions,
    options.resolutions,
    imagePlaygroundWidth,
    imagePlaygroundHeight,
    () => {
      persistImagePlaygroundAdvanced();
      renderImagePlaygroundChips();
    },
  );
}

function renderImagePlaygroundAdvanced(): void {
  const payload = state.imagePlayground;
  if (!payload) {
    imagePlaygroundAdvanced.hidden = true;
    return;
  }
  const options = payload.options;
  const limits = options.limits;
  imagePlaygroundAdvanced.hidden = false;
  imagePlaygroundAdvancedNote.textContent = options.listAvailable
    ? `The bounds come from your ComfyUI and the ${WORKFLOW_FAMILY_LABELS[options.family]} model your admin saved.`
    : `The sampler and scheduler lists could not be read${
        options.listDetail ? ` — ${options.listDetail}` : ''
      }, so the saved values are offered instead. Generation still works.`;
  setNumberBounds(imagePlaygroundWidth, limits.width.min, limits.width.max, 8);
  setNumberBounds(imagePlaygroundHeight, limits.height.min, limits.height.max, 8);
  setNumberBounds(imagePlaygroundSteps, limits.steps.min, limits.steps.max, 1);
  setNumberBounds(imagePlaygroundCfg, limits.cfg.min, limits.cfg.max, 0.1);
  setNumberBounds(imagePlaygroundDenoise, limits.denoise.min, limits.denoise.max, 0.01);
  imagePlaygroundNegative.maxLength = limits.negativePromptMax;
  const values = imagePlaygroundAdvancedValues();
  fillWorkflowSelect(imagePlaygroundSampler, options.samplers, values.samplerName);
  fillWorkflowSelect(imagePlaygroundScheduler, options.schedulers, values.scheduler);
  imagePlaygroundWidth.value = String(values.width);
  imagePlaygroundHeight.value = String(values.height);
  imagePlaygroundSteps.value = String(values.steps);
  imagePlaygroundCfg.value = String(values.cfg);
  imagePlaygroundDenoise.value = String(values.denoise);
  imagePlaygroundNegative.value = values.negativePrompt;
  syncNumberSlider(imagePlaygroundSteps, imagePlaygroundStepsRange);
  syncNumberSlider(imagePlaygroundCfg, imagePlaygroundCfgRange);
  syncNumberSlider(imagePlaygroundDenoise, imagePlaygroundDenoiseRange);
  renderImagePlaygroundChips();
  updateImagePlaygroundAdvancedState();
}

/** Per-request changes this panel adds to the admin's configuration, or null when it adds none. */
function collectImageOverrides(): ImageWorkflowOverrides | null {
  const workflow = state.imagePlayground?.workflow;
  if (!workflow) return null;
  const overrides: ImageWorkflowOverrides = {};
  const width = Number(imagePlaygroundWidth.value);
  const height = Number(imagePlaygroundHeight.value);
  const steps = Number(imagePlaygroundSteps.value);
  const cfg = Number(imagePlaygroundCfg.value);
  const denoise = Number(imagePlaygroundDenoise.value);
  if (Number.isFinite(width) && width !== workflow.width) overrides.width = width;
  if (Number.isFinite(height) && height !== workflow.height) overrides.height = height;
  if (Number.isFinite(steps) && steps !== workflow.steps) overrides.steps = steps;
  if (Number.isFinite(cfg) && cfg !== workflow.cfg) overrides.cfg = cfg;
  if (Number.isFinite(denoise) && denoise !== workflow.denoise) overrides.denoise = denoise;
  if (imagePlaygroundSampler.value !== workflow.samplerName) {
    overrides.samplerName = imagePlaygroundSampler.value;
  }
  if (imagePlaygroundScheduler.value !== workflow.scheduler) {
    overrides.scheduler = imagePlaygroundScheduler.value;
  }
  if (imagePlaygroundNegative.value !== workflow.negativePrompt) {
    overrides.negativePrompt = imagePlaygroundNegative.value;
  }
  return Object.keys(overrides).length > 0 ? overrides : null;
}

function updateImagePlaygroundAdvancedState(): void {
  const custom = collectImageOverrides() !== null;
  imagePlaygroundAdvancedState.textContent = custom ? 'Custom for this browser' : 'Admin defaults';
  imagePlaygroundAdvancedState.classList.toggle('is-custom', custom);
}

function persistImagePlaygroundAdvanced(): void {
  storeImageOverrides(collectImageOverrides());
  updateImagePlaygroundAdvancedState();
}

/** The panel's own values, checked against the bounds the server published for them. */
function imagePlaygroundAdvancedErrors(): string[] {
  const payload = state.imagePlayground;
  if (!payload) return [];
  const limits = payload.options.limits;
  const errors: string[] = [];
  const whole = (
    input: HTMLInputElement,
    field: string,
    bounds: { min: number; max: number },
    multiple = 1,
  ): void => {
    const raw = input.value.trim();
    if (raw === '' || !Number.isInteger(Number(raw))) {
      errors.push(`${field} must be a whole number`);
      return;
    }
    const value = Number(raw);
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      return;
    }
    if (multiple > 1 && value % multiple !== 0) {
      errors.push(`${field} must be a multiple of ${multiple}`);
    }
  };
  const decimal = (
    input: HTMLInputElement,
    field: string,
    bounds: { min: number; max: number },
  ): void => {
    const raw = input.value.trim();
    if (raw === '' || !Number.isFinite(Number(raw))) {
      errors.push(`${field} must be a number`);
      return;
    }
    const value = Number(raw);
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
    }
  };
  whole(imagePlaygroundWidth, 'width', limits.width, 8);
  whole(imagePlaygroundHeight, 'height', limits.height, 8);
  const width = Number(imagePlaygroundWidth.value);
  const height = Number(imagePlaygroundHeight.value);
  if (Number.isInteger(width) && Number.isInteger(height) && width * height > limits.maxPixels) {
    errors.push(
      `${width} × ${height} is more pixels than this model can take (${limits.maxPixels.toLocaleString()} at most)`,
    );
  }
  whole(imagePlaygroundSteps, 'steps', limits.steps);
  decimal(imagePlaygroundCfg, 'cfg', limits.cfg);
  decimal(imagePlaygroundDenoise, 'denoise', limits.denoise);
  if (imagePlaygroundNegative.value.length > limits.negativePromptMax) {
    errors.push(`negativePrompt must be ${limits.negativePromptMax} characters or fewer`);
  }
  return errors;
}

function resetImagePlaygroundAdvanced(): void {
  storeImageOverrides(null);
  renderImagePlaygroundAdvanced();
  setImagePlaygroundStatus('Advanced settings reset to the admin defaults.');
}

function updateImagePlaygroundControls(): void {
  const available = state.imagePlayground?.generationAvailable === true;
  imagePlaygroundGenerate.disabled =
    !available ||
    state.imagePlaygroundGenerating ||
    state.imagePlaygroundSaving ||
    !state.imagePlayground;
  imagePlaygroundGenerate.textContent = state.imagePlaygroundGenerating
    ? 'Generating…'
    : 'Generate';
  imagePlaygroundPrompt.disabled = state.imagePlaygroundGenerating;
  imagePlaygroundSeed.disabled = state.imagePlaygroundGenerating;
  /* The advanced knobs are part of the request being sent, so they wait with the rest. */
  const busy = state.imagePlaygroundGenerating;
  for (const input of [
    imagePlaygroundWidth,
    imagePlaygroundHeight,
    imagePlaygroundSteps,
    imagePlaygroundCfg,
    imagePlaygroundDenoise,
    imagePlaygroundNegative,
  ] as const) {
    input.disabled = busy;
  }
  for (const select of [imagePlaygroundSampler, imagePlaygroundScheduler] as const) {
    select.disabled = busy;
  }
  for (const slider of [
    imagePlaygroundStepsRange,
    imagePlaygroundCfgRange,
    imagePlaygroundDenoiseRange,
  ] as const) {
    slider.disabled = busy;
  }
  imagePlaygroundAdvancedReset.disabled = busy;
  imagePlaygroundResolutions.toggleAttribute('inert', busy);
  const count = state.imagePlayground?.galleryCount ?? 0;
  imagePlaygroundShuffle.disabled = count < 2;
  imagePlaygroundOpenGallery.disabled = count === 0;
}

const PROMPT_COPY_ICON = [
  'M9 9h10v11H9z',
  'M5 15V5h10',
];

async function copyPromptText(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('Prompt copied.');
  } catch {
    showToast('Copy failed. Select the prompt text and copy it manually.');
  }
}

function makePromptToggle(prompt: HTMLElement): HTMLButtonElement {
  const toggle = h('button', 'prompt-toggle', 'Show more');
  toggle.type = 'button';
  toggle.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.addEventListener('click', () => {
    const expanded = prompt.classList.toggle('is-expanded');
    toggle.textContent = expanded ? 'Show less' : 'Show more';
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (!expanded) refreshPromptDisclosures();
  });
  return toggle;
}

function refreshPromptDisclosures(): void {
  for (const prompt of document.querySelectorAll<HTMLElement>('.prompt-disclosure-text')) {
    const toggle = prompt.nextElementSibling;
    if (!(toggle instanceof HTMLButtonElement) || !toggle.classList.contains('prompt-toggle')) {
      continue;
    }
    if (prompt.classList.contains('is-expanded')) {
      toggle.hidden = false;
      toggle.textContent = 'Show less';
      toggle.setAttribute('aria-expanded', 'true');
      continue;
    }
    const overflows = prompt.scrollHeight > prompt.clientHeight + 1;
    toggle.hidden = !overflows;
    toggle.textContent = 'Show more';
    toggle.setAttribute('aria-expanded', 'false');
  }
}

function updateImagePlaygroundResultPromptDisclosure(): void {
  const image = state.imagePlaygroundResult;
  if (!image) {
    imagePlaygroundPromptToggle.hidden = true;
    imagePlaygroundPromptToggle.setAttribute('aria-expanded', 'false');
    imagePlaygroundResultPrompt.classList.remove('is-clamped', 'is-expanded');
    return;
  }
  const expanded = state.imagePlaygroundPromptExpanded;
  imagePlaygroundResultPrompt.classList.toggle('is-clamped', !expanded);
  imagePlaygroundResultPrompt.classList.toggle('is-expanded', expanded);
  imagePlaygroundPromptToggle.textContent = expanded ? 'Show less' : 'Show more';
  imagePlaygroundPromptToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  if (expanded) {
    imagePlaygroundPromptToggle.hidden = false;
    return;
  }
  imagePlaygroundPromptToggle.hidden =
    imagePlaygroundResultPrompt.scrollHeight <= imagePlaygroundResultPrompt.clientHeight + 1;
}

function makePromptCopyButton(
  className: string,
  label: string,
  text: string,
  withText = false,
): HTMLButtonElement {
  const button = h('button', className);
  button.type = 'button';
  button.title = 'Copy prompt';
  button.setAttribute('aria-label', label);
  button.append(aiCapabilityIcon(PROMPT_COPY_ICON));
  if (withText) button.append(document.createTextNode('Copy prompt'));
  button.addEventListener('click', () => void copyPromptText(text));
  return button;
}

function imagePlaygroundAvailabilityText(
  reason: 'disabled' | 'not-configured' | null | undefined,
): string {
  if (reason === 'disabled') {
    return 'Image generation is turned off by an administrator. Your saved gallery is still available.';
  }
  if (reason === 'not-configured') {
    return 'Image generation is not configured yet. An administrator can set up ComfyUI under Admin → Image Playground.';
  }
  return '';
}

function renderImagePlaygroundAvailability(): void {
  const reason = state.imagePlayground?.unavailableReason;
  const message = imagePlaygroundAvailabilityText(reason);
  imagePlaygroundUnavailable.textContent = message;
  imagePlaygroundUnavailable.hidden = message.length === 0;
}

function renderImagePlaygroundResult(): void {
  const image = state.imagePlaygroundResult;
  if (!image) {
    imagePlaygroundResult.hidden = true;
    delete imagePlaygroundResult.dataset.imageId;
    imagePlaygroundResultImage.onload = null;
    imagePlaygroundResultImage.onerror = null;
    imagePlaygroundResultImage.removeAttribute('src');
    imagePlaygroundResultImage.alt = '';
    imagePlaygroundResultPrompt.textContent = '';
    imagePlaygroundResultMeta.textContent = '';
    imagePlaygroundResultSettings = null;
    updateImagePlaygroundResultPromptDisclosure();
    return;
  }
  imagePlaygroundResult.hidden = false;
  if (imagePlaygroundResult.dataset.imageId !== image.id) {
    imagePlaygroundResult.dataset.imageId = image.id;
    state.imagePlaygroundPromptExpanded = false;
    imagePlaygroundResultImage.onerror = () => {
      setImagePlaygroundStatus('The generated image could not be loaded.', true);
    };
    imagePlaygroundResultImage.onload = () => {
      imagePlaygroundResultImage.onerror = null;
    };
    imagePlaygroundResultImage.src = safeRenderUrl(image.imageUrl) ?? '';
    imagePlaygroundResultImage.alt = `Generated image: ${image.prompt.slice(0, 180)}`;
  }
  imagePlaygroundResultPrompt.textContent = image.prompt;
  imagePlaygroundResultPrompt.title = image.prompt;
  updateImagePlaygroundResultPromptDisclosure();
  const effective =
    imagePlaygroundResultSettings?.id === image.id ? imagePlaygroundResultSettings.settings : null;
  const meta = [`Seed ${image.seed}`, image.workflowLabel, `${image.width} × ${image.height}`];
  if (effective) {
    meta.push(`${effective.steps} steps`, `CFG ${effective.cfg}`, effective.samplerName);
  }
  imagePlaygroundResultMeta.textContent = meta.join(' · ');
  const saved = Boolean(image.savedAt);
  imagePlaygroundSave.disabled =
    saved || state.imagePlaygroundSaving || state.imagePlaygroundGenerating;
  imagePlaygroundSave.textContent = saved
    ? 'Saved to gallery'
    : state.imagePlaygroundSaving
      ? 'Saving…'
      : 'Save to gallery';
}

const IMAGE_VOTE_UP_ICON = [
  'M7 10v12',
  'M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z',
];

const IMAGE_VOTE_DOWN_ICON = [
  'M17 14V2',
  'M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z',
];

function imageVoteChoiceLabel(choice: CommunityGalleryVote, count: number): string {
  return `${choice === 'up' ? 'Thumbs up' : 'Thumbs down'}: ${count}`;
}

/** Keep a rendered stats row in step with fresh counts and the viewer's own vote. */
function syncVoteRow(row: HTMLElement, votes: CommunityGalleryVoteSummary): void {
  row.dataset.upvotes = String(votes.up);
  row.dataset.downvotes = String(votes.down);
  row.dataset.viewerVote = votes.mine ?? '';
  for (const control of row.querySelectorAll<HTMLElement>('[data-vote]')) {
    const choice: CommunityGalleryVote =
      control.dataset.vote === 'down' ? 'down' : 'up';
    const count = choice === 'up' ? votes.up : votes.down;
    const active = votes.mine === choice;
    const countElement = control.querySelector<HTMLElement>('.image-vote-count');
    if (countElement) countElement.textContent = String(count);
    control.classList.toggle('is-active', active);
    if (control instanceof HTMLButtonElement) {
      control.setAttribute('aria-pressed', active ? 'true' : 'false');
      control.setAttribute(
        'aria-label',
        `${imageVoteChoiceLabel(choice, count)}${active ? ', your vote' : ', vote'}`,
      );
      control.title = active
        ? `Remove your ${choice === 'up' ? 'thumbs up' : 'thumbs down'}`
        : `Vote ${choice === 'up' ? 'up' : 'down'}`;
    } else {
      control.setAttribute('aria-label', imageVoteChoiceLabel(choice, count));
      control.title = imageVoteChoiceLabel(choice, count);
    }
  }
}

/**
 * The durable statistics row an image card owns. The Community Gallery makes it a pair
 * of voting buttons; a private card shows the same icons and counts as statistics so they
 * remain visible after the image is unshared.
 */
function makeImageVoteRow(
  votes: CommunityGalleryVoteSummary,
  onVote?: (choice: CommunityGalleryVote) => void,
): HTMLElement {
  const row = h('div', 'image-vote-row');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Votes');
  const addChoice = (choice: CommunityGalleryVote): void => {
    const count = choice === 'up' ? votes.up : votes.down;
    const content: Node[] = [
      aiCapabilityIcon(choice === 'up' ? IMAGE_VOTE_UP_ICON : IMAGE_VOTE_DOWN_ICON),
      h('span', 'image-vote-count', String(count)),
    ];
    if (onVote) {
      const button = h('button', `image-vote-button image-vote-${choice}`);
      button.type = 'button';
      button.dataset.vote = choice;
      button.append(...content);
      button.addEventListener('click', () => onVote(choice));
      row.append(button);
    } else {
      const stat = h('span', `image-vote-stat image-vote-${choice}`);
      stat.dataset.vote = choice;
      stat.append(...content);
      row.append(stat);
    }
  };
  addChoice('up');
  addChoice('down');
  syncVoteRow(row, votes);
  return row;
}

function makeImagePlaygroundCard(
  image: ImagePlaygroundImage,
  options: { remove?: boolean } = {},
): HTMLElement {
  const card = h('article', 'image-playground-card');
  const open = h('button', 'image-playground-card-open');
  open.type = 'button';
  open.title = `Open ${image.filename}`;
  open.setAttribute('aria-label', `Open image with seed ${image.seed}`);
  open.setAttribute('aria-haspopup', 'dialog');
  const img = document.createElement('img');
  img.src = safeRenderUrl(image.imageUrl) ?? '';
  img.alt = `Generated image: ${image.prompt.slice(0, 180)}`;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.draggable = false;
  open.append(img);
  open.addEventListener('click', () => {
    openImageViewer({ url: image.imageUrl, filename: image.filename }, open);
  });

  const footer = h('div', 'image-playground-card-footer');
  const copy = h('div', 'image-playground-card-copy');
  const prompt = h('p', 'image-playground-card-prompt prompt-disclosure-text', image.prompt);
  prompt.title = image.prompt;
  const promptToggle = makePromptToggle(prompt);
  promptToggle.classList.add('image-playground-card-prompt-toggle');
  const meta = h(
    'p',
    'image-playground-card-meta',
    image.savedAt
      ? `Seed ${image.seed} · ${formatDate(image.savedAt)}`
      : `Seed ${image.seed} · Not saved`,
  );
  copy.append(prompt, promptToggle, meta);
  footer.append(copy);
  footer.append(
    makePromptCopyButton(
      'image-playground-card-copy-prompt',
      `Copy prompt for image with seed ${image.seed}`,
      image.prompt,
    ),
  );
  const download = document.createElement('a');
  download.className = 'image-playground-card-download';
  const downloadUrl = safeRenderUrl(image.imageUrl);
  if (downloadUrl) download.href = `${downloadUrl}?download=1`;
  download.download = image.filename;
  download.title = `Download ${image.filename}`;
  download.setAttribute('aria-label', `Download image with seed ${image.seed}`);
  download.append(
    aiCapabilityIcon([
      'M12 3v12',
      'm7 10 5 5 5-5',
      'M5 21h14',
    ]),
  );
  footer.append(download);
  if (options.remove) {
    const remove = h('button', 'admin-action danger image-playground-card-remove', 'Remove');
    remove.type = 'button';
    remove.title = `Remove image with seed ${image.seed} from your gallery`;
    remove.setAttribute('aria-label', `Remove image with seed ${image.seed} from your gallery`);
    remove.addEventListener('click', () => void removeImageFromGallery(image, remove));
    footer.append(remove);
  }
  const voteRow = makeImageVoteRow(image.votes);
  voteRow.classList.add('image-playground-card-votes');
  card.append(open, voteRow, footer);
  const shareRow = makeImagePlaygroundShareRow(image);
  if (shareRow) card.append(shareRow);
  return card;
}

function renderImagePlaygroundRecent(): void {
  const payload = state.imagePlayground;
  if (!payload) return;
  imagePlaygroundRecentCount.textContent =
    `${payload.galleryCount} of ${payload.galleryMax} saved`;
  imagePlaygroundRecentGrid.replaceChildren(
    ...payload.recent.map((image) => makeImagePlaygroundCard(image)),
  );
  imagePlaygroundRecentEmpty.hidden = payload.recent.length > 0;
  refreshPromptDisclosures();
}

function renderImagePlaygroundBootstrap(): void {
  const payload = state.imagePlayground;
  if (!payload) {
    updateImagePlaygroundControls();
    return;
  }
  renderImagePlaygroundAvailability();
  renderImagePlaygroundRecent();
  updateImagePlaygroundControls();
  renderImagePlaygroundAdvanced();
  updateApertureGalleryTab();
}

function renderImagePlaygroundFull(): void {
  const gallery = state.imagePlaygroundGallery;
  if (!gallery) return;
  imagePlaygroundFullCount.textContent =
    `${gallery.galleryCount} of ${gallery.galleryMax} saved`;
  imagePlaygroundFullGrid.replaceChildren(
    ...gallery.images.map((image) => makeImagePlaygroundCard(image, { remove: true })),
  );
  imagePlaygroundFullEmpty.hidden = gallery.images.length > 0;
  refreshPromptDisclosures();
}

async function loadImagePlaygroundHome(): Promise<void> {
  const epoch = state.imagePlaygroundEpoch;
  try {
    const payload = await api<ImagePlaygroundBootstrap>('/api/image-playground');
    if (epoch !== state.imagePlaygroundEpoch) return;
    state.imagePlayground = payload;
    state.imagePlaygroundLoaded = true;
    renderImagePlaygroundBootstrap();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    setImagePlaygroundStatus(
      error instanceof Error ? error.message : 'could not load the Image Playground',
      true,
    );
    handleApiError(error, 'could not load the Image Playground');
  }
}

async function loadImagePlaygroundGallery(): Promise<void> {
  const epoch = state.imagePlaygroundEpoch;
  imagePlaygroundFullEmpty.textContent = 'Loading your gallery…';
  imagePlaygroundFullEmpty.hidden = false;
  imagePlaygroundFullGrid.replaceChildren();
  try {
    const gallery = await api<ImagePlaygroundGallery>('/api/image-playground/gallery');
    if (epoch !== state.imagePlaygroundEpoch) return;
    state.imagePlaygroundGallery = gallery;
    renderImagePlaygroundFull();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    imagePlaygroundFullEmpty.textContent = 'Could not load your gallery.';
    imagePlaygroundFullEmpty.hidden = false;
    handleApiError(error, 'could not load your gallery');
  }
}

function hideImagePlayground(): void {
  if (!state.imagePlaygroundOpen) return;
  state.imagePlaygroundOpen = false;
  state.imagePlaygroundFullOpen = false;
  setImagePlaygroundView(false);
  updateImagePlaygroundChrome();
}

async function openImagePlayground(push: boolean): Promise<void> {
  if (state.imagePlaygroundOpen) {
    setImagePlaygroundView(false);
    void loadImagePlaygroundHome();
    imagePlaygroundPrompt.focus();
    return;
  }
  closeImageViewer({ restoreFocus: false });
  clearRoomNotFound();
  hideDirectory();
  hideCommunityGallery();
  closeMobileNav();
  stopTyping();
  state.imagePlaygroundOpen = true;
  state.room = undefined;
  setApertureView('image-playground');
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  state.directoryOpen = false;
  directoryPane.hidden = true;
  reportViewing();
  roomHeader.hidden = true;
  messagesScroll.hidden = true;
  composer.hidden = true;
  unreadBar.hidden = true;
  setImagePlaygroundView(false);
  updateImagePlaygroundChrome();
  renderRooms();
  if (push) history.pushState({ imagePlayground: true }, '', '/image-playground');
  else if (location.pathname !== '/image-playground') {
    history.replaceState({ imagePlayground: true }, '', '/image-playground');
  }
  updateImagePlaygroundCounter();
  if (!state.imagePlaygroundGenerating && !state.imagePlaygroundSaving) {
    setImagePlaygroundStatus('');
  }
  renderImagePlaygroundBootstrap();
  updateImagePlaygroundControls();
  imagePlaygroundPrompt.focus();
  await loadImagePlaygroundHome();
  updateImagePlaygroundResultPromptDisclosure();
  refreshPromptDisclosures();
}

function resetImagePlaygroundClient(): void {
  state.imagePlaygroundEpoch += 1;
  state.imagePlaygroundOpen = false;
  state.imagePlaygroundFullOpen = false;
  state.imagePlaygroundLoaded = false;
  state.imagePlaygroundGenerating = false;
  state.imagePlaygroundSaving = false;
  state.imagePlayground = undefined;
  state.imagePlaygroundGallery = undefined;
  state.imagePlaygroundResult = undefined;
  imagePlaygroundResultSettings = null;
  state.imagePlaygroundPromptExpanded = false;
  imagePlaygroundAdvanced.hidden = true;
  state.adminImagePlayground = undefined;
  state.adminImageCheck = undefined;
  if (!imagePlaygroundPruneModal.hidden) closeModal(imagePlaygroundPruneModal);
  imagePlaygroundPrunePlan = undefined;
  imagePlaygroundPruneTargetId = undefined;
  imagePlaygroundPruneBusy = false;
  imagePlaygroundPruneFinished = false;
  imagePlaygroundForm.reset();
  imagePlaygroundPrompt.disabled = false;
  imagePlaygroundSeed.disabled = false;
  updateImagePlaygroundCounter();
  setImagePlaygroundStatus('');
  renderImagePlaygroundResult();
  imagePlaygroundRecentGrid.replaceChildren();
  imagePlaygroundFullGrid.replaceChildren();
  imagePlaygroundRecentCount.textContent = 'No saved images';
  imagePlaygroundFullCount.textContent = 'No saved images';
  imagePlaygroundRecentEmpty.textContent =
    'Save an image and a small, recent selection will appear here.';
  imagePlaygroundFullEmpty.textContent = 'No saved images yet.';
  imagePlaygroundRecentEmpty.hidden = false;
  imagePlaygroundFullEmpty.hidden = false;
  setImagePlaygroundView(false);
  updateImagePlaygroundChrome();
  updateImagePlaygroundControls();
  adminImageEnabled.checked = false;
  adminImageUrl.value = '';
  adminImageGalleryMax.value = '';
  resetAdminImageWorkflowEditor();
  adminImageStatus.textContent = '';
  updateAdminImageCapabilityState();
  updateAdminImageBadge();
}

async function submitImagePlaygroundPrompt(): Promise<void> {
  if (state.imagePlaygroundGenerating || state.imagePlaygroundSaving) return;
  if (imagePlaygroundPrompt.value.trim().length === 0) {
    setImagePlaygroundStatus('Enter a prompt before generating.', true);
    imagePlaygroundPrompt.focus();
    return;
  }
  if (imagePlaygroundPrompt.value.length > IMAGE_PLAYGROUND_PROMPT_MAX) {
    setImagePlaygroundStatus(
      `A prompt can be at most ${IMAGE_PLAYGROUND_PROMPT_MAX.toLocaleString()} characters.`,
      true,
    );
    return;
  }
  if (imagePlaygroundSeed.validity.badInput) {
    setImagePlaygroundStatus('Seed must be a whole number from 0 to 2,147,483,647.', true);
    imagePlaygroundSeed.focus();
    return;
  }
  const rawSeed = imagePlaygroundSeed.value.trim();
  let seed: number | undefined;
  if (rawSeed) {
    if (!/^\d{1,10}$/.test(rawSeed)) {
      setImagePlaygroundStatus('Seed must be a whole number from 0 to 2,147,483,647.', true);
      imagePlaygroundSeed.focus();
      return;
    }
    seed = Number(rawSeed);
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647) {
      setImagePlaygroundStatus('Seed must be a whole number from 0 to 2,147,483,647.', true);
      imagePlaygroundSeed.focus();
      return;
    }
  }

  const advancedErrors = imagePlaygroundAdvancedErrors();
  if (advancedErrors.length > 0) {
    setImagePlaygroundStatus(advancedErrors.join('; '), true);
    return;
  }

  const epoch = state.imagePlaygroundEpoch;
  state.imagePlaygroundGenerating = true;
  setImagePlaygroundStatus('Generating an image…');
  updateImagePlaygroundControls();
  renderImagePlaygroundResult();
  const overrides = collectImageOverrides();
  const body: { prompt: string; seed?: number; overrides?: ImageWorkflowOverrides } = {
    prompt: imagePlaygroundPrompt.value.trim(),
  };
  if (seed !== undefined) body.seed = seed;
  if (overrides) body.overrides = overrides;
  try {
    const response = await api<{
      image: ImagePlaygroundImage;
      settings?: ImageWorkflowSettings;
    }>('/api/image-playground/generate', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (epoch !== state.imagePlaygroundEpoch) return;
    state.imagePlaygroundResult = response.image;
    if (response.settings) {
      imagePlaygroundResultSettings = { id: response.image.id, settings: response.settings };
    }
    renderImagePlaygroundResult();
    setImagePlaygroundStatus(`Image generated with seed ${response.image.seed}. Save it to your gallery to keep it.`);
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    setImagePlaygroundStatus(
      error instanceof Error ? error.message : 'the image could not be generated',
      true,
    );
    handleApiError(error, 'image generation failed');
  } finally {
    if (epoch === state.imagePlaygroundEpoch) {
      state.imagePlaygroundGenerating = false;
      updateImagePlaygroundControls();
      renderImagePlaygroundResult();
    }
  }
}

function imagePlaygroundSavePlan(
  payload: Record<string, unknown> | undefined,
): ImagePlaygroundSavePlan | undefined {
  if (!payload) return undefined;
  const { galleryMax, galleryCount, pruneCount, oldest } = payload;
  if (
    typeof galleryMax !== 'number' ||
    !Number.isInteger(galleryMax) ||
    galleryMax < 1 ||
    typeof galleryCount !== 'number' ||
    !Number.isInteger(galleryCount) ||
    galleryCount < 1 ||
    typeof pruneCount !== 'number' ||
    !Number.isInteger(pruneCount) ||
    pruneCount < 1
  ) {
    return undefined;
  }
  if (
    oldest !== null &&
    oldest !== undefined &&
    (typeof oldest !== 'object' || Array.isArray(oldest))
  ) {
    return undefined;
  }
  return {
    galleryMax,
    galleryCount,
    pruneCount,
    oldest: (oldest as ImagePlaygroundImage | null | undefined) ?? null,
  };
}

function openImagePlaygroundPruneDialog(
  plan: ImagePlaygroundSavePlan,
  targetId: string,
): void {
  imagePlaygroundPrunePlan = plan;
  imagePlaygroundPruneTargetId = targetId;
  imagePlaygroundPruneBusy = false;
  imagePlaygroundPruneFinished = false;
  setCommunityModalError(imagePlaygroundPruneError, '');
  imagePlaygroundPruneConfirm.disabled = false;
  imagePlaygroundPruneCancel.disabled = false;
  const plural = plan.pruneCount !== 1;
  imagePlaygroundPruneTitle.textContent = plural
    ? 'Save and remove oldest images?'
    : 'Save and remove oldest image?';
  imagePlaygroundPruneConfirm.textContent = plural
    ? `Remove ${plan.pruneCount} oldest and save`
    : 'Remove oldest and save';
  const countLine =
    plan.galleryCount > plan.galleryMax
      ? `Your gallery is over its limit (${plan.galleryCount} saved, limit ${plan.galleryMax}).`
      : `Your gallery is full (${plan.galleryCount} of ${plan.galleryMax}).`;
  imagePlaygroundPruneCopy.textContent = plural
    ? `${countLine} To save this image, your ${plan.pruneCount} oldest saved images will be removed permanently.`
    : `${countLine} To save this image, your oldest saved image will be removed permanently.`;
  const oldest = plan.oldest;
  if (oldest) {
    imagePlaygroundPrunePreview.hidden = false;
    imagePlaygroundPruneImage.hidden = true;
    imagePlaygroundPruneImage.onerror = () => {
      imagePlaygroundPruneImage.hidden = true;
      imagePlaygroundPrunePreview.hidden = true;
    };
    imagePlaygroundPruneImage.onload = () => {
      imagePlaygroundPruneImage.hidden = false;
    };
    imagePlaygroundPruneImage.src = safeRenderUrl(oldest.imageUrl) ?? '';
    imagePlaygroundPruneImage.alt = `Oldest saved image: ${oldest.prompt.slice(0, 160)}`;
    const prefix = plural ? `Oldest of the ${plan.pruneCount}` : 'Oldest saved image';
    imagePlaygroundPruneOldest.textContent = `${prefix}: ${oldest.prompt} · saved ${formatDate(oldest.savedAt ?? oldest.createdAt)}`;
    imagePlaygroundPruneOldest.title = oldest.prompt;
    imagePlaygroundPruneOldest.hidden = false;
    if (!plural) {
      if (oldest.community?.state === 'published') {
        imagePlaygroundPruneWarning.textContent =
          'This image is in the Community Gallery and will be removed from there too.';
        imagePlaygroundPruneWarning.hidden = false;
      } else if (oldest.community) {
        imagePlaygroundPruneWarning.textContent =
          'Its Community Gallery entry will be removed too.';
        imagePlaygroundPruneWarning.hidden = false;
      } else {
        imagePlaygroundPruneWarning.textContent = '';
        imagePlaygroundPruneWarning.hidden = true;
      }
    } else {
      imagePlaygroundPruneWarning.textContent =
        'Any of these images that are in the Community Gallery will be removed from there too.';
      imagePlaygroundPruneWarning.hidden = false;
    }
  } else {
    imagePlaygroundPrunePreview.hidden = true;
    imagePlaygroundPruneImage.onerror = null;
    imagePlaygroundPruneImage.onload = null;
    imagePlaygroundPruneImage.removeAttribute('src');
    imagePlaygroundPruneImage.hidden = true;
    imagePlaygroundPruneOldest.textContent = '';
    imagePlaygroundPruneOldest.title = '';
    imagePlaygroundPruneOldest.hidden = true;
    imagePlaygroundPruneWarning.textContent = '';
    imagePlaygroundPruneWarning.hidden = true;
  }
  openModal(imagePlaygroundPruneModal);
  imagePlaygroundPruneCancel.focus();
}

function cancelImagePlaygroundPrune(): void {
  closeModal(imagePlaygroundPruneModal);
  imagePlaygroundSave.focus();
}

async function confirmImagePlaygroundPrune(): Promise<void> {
  const plan = imagePlaygroundPrunePlan;
  const targetId = imagePlaygroundPruneTargetId;
  if (!plan || !targetId || imagePlaygroundPruneBusy) return;
  imagePlaygroundPruneBusy = true;
  imagePlaygroundPruneConfirm.disabled = true;
  imagePlaygroundPruneCancel.disabled = true;
  imagePlaygroundPruneConfirm.textContent = 'Removing…';
  const epoch = state.imagePlaygroundEpoch;
  try {
    const query = new URLSearchParams({
      pruneOldest: '1',
      pruneCount: String(plan.pruneCount),
    });
    if (plan.oldest) query.set('oldestId', plan.oldest.id);
    const response = await api<ImagePlaygroundSaveResponse>(
      `/api/image-playground/images/${encodeURIComponent(targetId)}/save?${query}`,
      { method: 'POST' },
    );
    if (epoch !== state.imagePlaygroundEpoch) return;
    imagePlaygroundPruneFinished = true;
    state.imagePlaygroundResult = response.image;
    closeModal(imagePlaygroundPruneModal);
    renderImagePlaygroundResult();
    setImagePlaygroundStatus(
      response.prunedCount === 0
        ? 'Saved to your private gallery.'
        : response.prunedCount === 1
          ? 'Saved. Your oldest image was removed to make room.'
          : `Saved. ${response.prunedCount} old images were removed to make room.`,
    );
    if (response.prunedCount > 0) void refreshCommunityGalleryStatus();
    await loadImagePlaygroundHome();
    if (state.imagePlaygroundFullOpen) await loadImagePlaygroundGallery();
    else refreshPromptDisclosures();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    if (error instanceof ApiError && error.code === 'gallery_full') {
      const nextPlan = imagePlaygroundSavePlan(error.payload);
      if (nextPlan) {
        openImagePlaygroundPruneDialog(nextPlan, targetId);
        return;
      }
    }
    imagePlaygroundPruneFinished = true;
    closeModal(imagePlaygroundPruneModal);
    if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
      state.imagePlaygroundResult = undefined;
      renderImagePlaygroundResult();
    }
    const message = error instanceof Error ? error.message : 'the image could not be saved';
    setImagePlaygroundStatus(message, true);
    handleApiError(error, 'could not save the image');
    if (error instanceof ApiError && error.status === 409) void loadImagePlaygroundHome();
  } finally {
    if (epoch === state.imagePlaygroundEpoch) {
      imagePlaygroundPruneBusy = false;
    }
  }
}

async function saveImagePlaygroundPreview(): Promise<void> {
  const image = state.imagePlaygroundResult;
  if (!image || image.savedAt || state.imagePlaygroundSaving || state.imagePlaygroundGenerating) return;
  const epoch = state.imagePlaygroundEpoch;
  state.imagePlaygroundSaving = true;
  renderImagePlaygroundResult();
  setImagePlaygroundStatus('Saving to your private gallery…');
  try {
    const response = await api<ImagePlaygroundSaveResponse>(
      `/api/image-playground/images/${encodeURIComponent(image.id)}/save`,
      { method: 'POST' },
    );
    if (epoch !== state.imagePlaygroundEpoch) return;
    state.imagePlaygroundResult = response.image;
    renderImagePlaygroundResult();
    setImagePlaygroundStatus('Saved to your private gallery.');
    await loadImagePlaygroundHome();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    if (error instanceof ApiError && error.code === 'gallery_full') {
      const plan = imagePlaygroundSavePlan(error.payload);
      if (plan) {
        setImagePlaygroundStatus('');
        openImagePlaygroundPruneDialog(plan, image.id);
        return;
      }
    }
    const message = error instanceof Error ? error.message : 'the image could not be saved';
    if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
      state.imagePlaygroundResult = undefined;
    }
    setImagePlaygroundStatus(message, true);
    handleApiError(error, 'could not save the image');
    if (error instanceof ApiError && error.status === 409) void loadImagePlaygroundHome();
  } finally {
    if (epoch === state.imagePlaygroundEpoch) {
      state.imagePlaygroundSaving = false;
      renderImagePlaygroundResult();
      updateImagePlaygroundControls();
    }
  }
}

async function removeImageFromGallery(
  image: ImagePlaygroundImage,
  trigger?: HTMLButtonElement,
): Promise<void> {
  const confirmed = window.confirm(
    image.community?.state === 'published'
      ? 'Delete this image permanently? It will disappear from your private gallery and the Community Gallery, and the file cannot be recovered.'
      : 'Remove this image from your private gallery? This cannot be undone.',
  );
  if (!confirmed) return;
  const epoch = state.imagePlaygroundEpoch;
  if (trigger) trigger.disabled = true;
  try {
    await api(`/api/image-playground/images/${encodeURIComponent(image.id)}`, {
      method: 'DELETE',
    });
    if (epoch !== state.imagePlaygroundEpoch) return;
    if (state.imagePlaygroundResult?.id === image.id) {
      state.imagePlaygroundResult = undefined;
      renderImagePlaygroundResult();
    }
    setImagePlaygroundStatus('Image removed from your gallery.');
    await loadImagePlaygroundHome();
    if (state.imagePlaygroundFullOpen) await loadImagePlaygroundGallery();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    setImagePlaygroundStatus(
      error instanceof Error ? error.message : 'the image could not be removed',
      true,
    );
    handleApiError(error, 'could not remove the image');
    if (trigger) trigger.disabled = false;
  }
}

async function openImagePlaygroundFull(): Promise<void> {
  setImagePlaygroundView(true);
  imagePlaygroundFullEmpty.textContent = 'Loading your gallery…';
  imagePlaygroundFullEmpty.hidden = false;
  imagePlaygroundFullGrid.replaceChildren();
  imagePlaygroundFullCount.textContent = '';
  await loadImagePlaygroundGallery();
  refreshPromptDisclosures();
}

/** The Community Gallery links to the same private gallery the playground renders. */
async function openPrivateGalleryFromCommunity(): Promise<void> {
  await openImagePlayground(true);
  await openImagePlaygroundFull();
}

function shuffleImagePlaygroundHome(): void {
  void loadImagePlaygroundHome();
}

/* ------------------------------------------------------------- community gallery */

let communityGalleryListingSeq = 0;
let communityGallerySeenPendingMarker: number | undefined;
let communityShareTarget: ImagePlaygroundImage | undefined;
let communityShareTrigger: HTMLButtonElement | undefined;
let communityRemoveTarget: CommunityGalleryCard | undefined;
let communityRemoveTrigger: HTMLButtonElement | undefined;
let communityRemoveBusy = false;

function setCommunityGalleryStatusLine(message: string, error = false): void {
  communityGalleryStatusLine.textContent = message;
  communityGalleryStatusLine.hidden = message.length === 0;
  communityGalleryStatusLine.classList.toggle('error', error);
}

function setCommunityModalError(element: HTMLParagraphElement, message: string, error = true): void {
  element.textContent = message;
  element.hidden = message.length === 0;
  element.classList.toggle('is-error', error);
}

function updateCommunityGalleryHint(): void {
  const status = state.communityGalleryStatus;
  const available = status?.available === true;
  communityGalleryButton.hidden = !available;
  const hasNew = available && status?.hasNew === true;
  communityGalleryButton.classList.toggle('has-new', hasNew);
  communityGalleryButton.setAttribute(
    'aria-label',
    hasNew ? 'Community Gallery, new images' : 'Community Gallery',
  );
  communityGalleryButton.title = hasNew
    ? 'Community Gallery — new images'
    : 'Community Gallery';
  imagePlaygroundCommunityLink.hidden = !available;
  imagePlaygroundOpenCommunity.hidden = !available;
}

/** Private gallery cards show the current share state, so a status change re-renders them. */
function refreshPrivateGalleryShareControls(): void {
  if (!state.imagePlaygroundOpen) return;
  if (state.imagePlayground) renderImagePlaygroundRecent();
  if (state.imagePlaygroundFullOpen && state.imagePlaygroundGallery) renderImagePlaygroundFull();
}

async function refreshCommunityGalleryStatus(): Promise<CommunityGalleryStatus | undefined> {
  try {
    const status = await api<CommunityGalleryStatus>('/api/community-gallery/status');
    state.communityGalleryStatus = status;
    updateCommunityGalleryHint();
    refreshPrivateGalleryShareControls();
    updateApertureGalleryTab();
    return status;
  } catch {
    updateCommunityGalleryHint();
    updateApertureGalleryTab();
    return undefined;
  }
}

function communityGalleryIsViewed(): boolean {
  return (
    state.communityGalleryOpen &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}

/**
 * Post the marker from the listing the page actually rendered, only once the page is
 * visible and focused. A failed load never calls this, and the server never lets the
 * marker move backwards or past the current published snapshot.
 */
async function maybeMarkCommunityGallerySeen(): Promise<void> {
  if (!state.communityGalleryLoaded || !communityGalleryIsViewed()) return;
  const status = state.communityGalleryStatus;
  if (!status?.available || !status.hasNew) return;
  const marker = state.communityGalleryMarker;
  if (communityGallerySeenPendingMarker === marker) return;
  const epoch = state.communityGalleryEpoch;
  communityGallerySeenPendingMarker = marker;
  try {
    const response = await api<{ marker: number; hasNew: boolean }>(
      '/api/community-gallery/seen',
      {
        method: 'POST',
        body: JSON.stringify({ marker }),
      },
    );
    if (epoch !== state.communityGalleryEpoch) return;
    if (state.communityGalleryStatus) {
      state.communityGalleryStatus = {
        ...state.communityGalleryStatus,
        hasNew: response.hasNew,
      };
    }
    updateCommunityGalleryHint();
  } catch {
    if (communityGallerySeenPendingMarker === marker) {
      communityGallerySeenPendingMarker = undefined;
    }
  }
}

function communityGallerySortFrom(
  value: string | undefined,
): CommunityGallerySort | undefined {
  return value !== undefined &&
    (COMMUNITY_GALLERY_SORTS as readonly string[]).includes(value)
    ? (value as CommunityGallerySort)
    : undefined;
}

function syncCommunityGallerySortUi(sort: CommunityGallerySort | undefined): void {
  for (const button of communityGallerySortButtons) {
    const active = button.dataset.gallerySort === sort;
    button.setAttribute('aria-checked', active ? 'true' : 'false');
    button.classList.toggle('is-active', active);
  }
  communityGalleryReshuffle.hidden = sort !== 'shuffle';
}

function makeCommunityGalleryCard(card: CommunityGalleryCard): HTMLElement {
  const article = h('article', 'community-gallery-card');
  article.dataset.contributionId = card.id;

  const open = h('button', 'community-gallery-card-open');
  open.type = 'button';
  open.title = `Open image by ${card.contributor.displayName}`;
  open.setAttribute(
    'aria-label',
    `Open image by ${card.contributor.displayName} with seed ${card.seed}`,
  );
  open.setAttribute('aria-haspopup', 'dialog');
  const media = h('div', 'community-gallery-card-media');
  const img = document.createElement('img');
  img.src = safeRenderUrl(card.imageUrl) ?? '';
  img.alt = `Shared image by ${card.contributor.displayName}: ${card.prompt.slice(0, 180)}`;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.draggable = false;
  const missing = h('span', 'community-gallery-card-missing', 'Image unavailable');
  missing.hidden = true;
  img.addEventListener('error', () => {
    img.hidden = true;
    missing.hidden = false;
    open.disabled = true;
    open.title = 'This image file is unavailable';
    open.setAttribute(
      'aria-label',
      `Image by ${card.contributor.displayName} is unavailable`,
    );
  });
  media.append(img, missing);
  open.append(media);
  open.addEventListener('click', () => {
    if (img.hidden) return;
    openImageViewer(
      {
        url: card.imageUrl,
        filename: `Community Gallery image by ${card.contributor.displayName}`,
        downloadUrl: card.downloadUrl,
      },
      open,
    );
  });
  const voteRow = makeImageVoteRow(card.votes, (choice) =>
    void voteOnCommunityGalleryCard(card, choice),
  );
  voteRow.classList.add('community-gallery-card-votes');
  article.append(open, voteRow);

  const body = h('div', 'community-gallery-card-body');
  const byline = h('div', 'community-gallery-card-byline');
  const avatar = h('span', 'community-gallery-card-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  renderUserAvatar(avatar, card.contributor);
  const name = h('span', 'community-gallery-card-name', card.contributor.displayName);
  name.title = `@${card.contributor.username}`;
  byline.append(avatar, name);
  body.append(byline);

  const prompt = h('p', 'community-gallery-card-prompt prompt-disclosure-text', card.prompt);
  prompt.title = card.prompt;
  const promptToggle = makePromptToggle(prompt);
  promptToggle.classList.add('community-gallery-card-prompt-toggle');
  body.append(prompt, promptToggle);

  const meta = h('p', 'community-gallery-card-meta');
  meta.append(`Seed ${card.seed} · Added `);
  const added = document.createElement('time');
  added.dateTime = card.addedAt;
  added.textContent = formatDate(card.addedAt);
  meta.append(added);
  body.append(meta);

  const actions = h('div', 'community-gallery-card-actions');
  const copyPrompt = makePromptCopyButton(
    'community-gallery-card-copy',
    `Copy prompt for image by ${card.contributor.displayName}`,
    card.prompt,
    true,
  );
  const download = document.createElement('a');
  download.className = 'community-gallery-card-download';
  const downloadUrl = safeRenderUrl(card.downloadUrl);
  if (downloadUrl) download.href = downloadUrl;
  download.download = '';
  download.title = `Download image by ${card.contributor.displayName}`;
  download.setAttribute(
    'aria-label',
    `Download image by ${card.contributor.displayName}`,
  );
  download.append(
    aiCapabilityIcon(['M12 3v12', 'm7 10 5 5 5-5', 'M5 21h14']),
    document.createTextNode('Download'),
  );
  actions.append(copyPrompt, download);
  if (card.viewer.canRemove) {
    const remove = h('button', 'admin-action danger community-gallery-card-remove', 'Remove');
    remove.type = 'button';
    remove.title = `Remove image by ${card.contributor.displayName} from the Community Gallery`;
    remove.setAttribute(
      'aria-label',
      `Remove image by ${card.contributor.displayName} from the Community Gallery`,
    );
    remove.addEventListener('click', () =>
      openCommunityGalleryRemoveDialog(card, remove),
    );
    actions.append(remove);
  }
  body.append(actions);
  article.append(body);
  return article;
}

function renderCommunityGallery(): void {
  if (!state.communityGalleryOpen) return;
  const status = state.communityGalleryStatus;
  const sort = state.communityGallerySort;
  syncCommunityGallerySortUi(sort);
  const items = state.communityGalleryItems;
  const unavailable = status !== undefined && !status.available;
  communityGalleryCount.textContent = unavailable
    ? 'Unavailable'
    : state.communityGalleryLoading && !state.communityGalleryLoaded
      ? 'Loading…'
      : `${items.length} ${items.length === 1 ? 'image' : 'images'}`;
  communityGalleryGrid.replaceChildren(...items.map(makeCommunityGalleryCard));
  communityGalleryGrid.setAttribute('aria-busy', state.communityGalleryLoading ? 'true' : 'false');
  refreshPromptDisclosures();

  communityGalleryState.hidden = true;
  communityGalleryStateText.textContent = '';
  communityGalleryRetry.hidden = true;
  communityGalleryOwn.hidden = true;
  if (unavailable) {
    communityGalleryState.hidden = false;
    communityGalleryStateText.textContent =
      'The Community Gallery is unavailable. An administrator has turned it off.';
  } else if (state.communityGalleryLoading && !state.communityGalleryLoaded) {
    communityGalleryState.hidden = false;
    communityGalleryStateText.textContent = 'Loading the Community Gallery…';
  } else if (state.communityGalleryError) {
    communityGalleryState.hidden = false;
    communityGalleryStateText.textContent = 'Could not load the Community Gallery.';
    communityGalleryRetry.hidden = false;
  } else if (state.communityGalleryLoaded && items.length === 0) {
    communityGalleryState.hidden = false;
    communityGalleryStateText.textContent = status?.canShare
      ? 'Nobody has shared an image yet. Share one from your private gallery when you are ready.'
      : 'Nobody has shared an image yet.';
    communityGalleryOwn.hidden = status?.canShare !== true;
  }

  for (const button of communityGallerySortButtons) button.disabled = unavailable;
  communityGalleryReshuffle.disabled = unavailable || state.communityGalleryLoading;
}

const communityGalleryVoteBusy = new Set<string>();

function communityGalleryCardElement(cardId: string): HTMLElement | undefined {
  for (const child of communityGalleryGrid.children) {
    const element = child as HTMLElement;
    if (element.dataset.contributionId === cardId) return element;
  }
  return undefined;
}

function setVoteRowBusy(row: HTMLElement, busy: boolean): void {
  row.setAttribute('aria-busy', busy ? 'true' : 'false');
  for (const button of row.querySelectorAll<HTMLButtonElement>('button')) {
    button.disabled = busy;
  }
}

function applyCommunityGalleryVotes(
  cardId: string,
  votes: CommunityGalleryVoteSummary,
): void {
  const item = state.communityGalleryItems.find((entry) => entry.id === cardId);
  if (item) {
    item.votes = votes;
    item.upvotes = votes.up;
    item.downvotes = votes.down;
    item.myVote = votes.mine;
  }
  const row = communityGalleryCardElement(cardId)?.querySelector<HTMLElement>(
    '.image-vote-row',
  );
  if (row) syncVoteRow(row, votes);
}

/**
 * Clicking the active thumb clears the vote; clicking the other thumb switches it. The
 * server keeps one row per account and image, so a double click can never add two votes.
 */
async function voteOnCommunityGalleryCard(
  card: CommunityGalleryCard,
  choice: CommunityGalleryVote,
): Promise<void> {
  if (communityGalleryVoteBusy.has(card.id)) return;
  const current =
    state.communityGalleryItems.find((entry) => entry.id === card.id) ?? card;
  const value = current.votes.mine === choice ? null : choice;
  const epoch = state.communityGalleryEpoch;
  communityGalleryVoteBusy.add(card.id);
  const row = communityGalleryCardElement(card.id)?.querySelector<HTMLElement>(
    '.image-vote-row',
  );
  if (row) setVoteRowBusy(row, true);
  try {
    const response = await api<{ votes: CommunityGalleryVoteSummary }>(
      `/api/community-gallery/items/${encodeURIComponent(card.id)}/vote`,
      { method: 'POST', body: JSON.stringify({ value }) },
    );
    if (epoch !== state.communityGalleryEpoch) return;
    applyCommunityGalleryVotes(card.id, response.votes);
  } catch (error) {
    if (epoch !== state.communityGalleryEpoch) return;
    setCommunityGalleryStatusLine(
      error instanceof Error ? error.message : 'the vote could not be saved',
      true,
    );
    handleApiError(error, 'could not save the vote');
  } finally {
    communityGalleryVoteBusy.delete(card.id);
    if (epoch === state.communityGalleryEpoch) {
      const currentRow = communityGalleryCardElement(card.id)?.querySelector<HTMLElement>(
        '.image-vote-row',
      );
      if (currentRow) setVoteRowBusy(currentRow, false);
    }
  }
}

function mergeCommunityGalleryShuffle(
  current: CommunityGalleryCard[],
  fetched: CommunityGalleryCard[],
): CommunityGalleryCard[] {
  const fetchedById = new Map(fetched.map((card) => [card.id, card]));
  const currentIds = new Set(current.map((card) => card.id));
  const existing = current
    .filter((card) => fetchedById.has(card.id))
    .map((card) => fetchedById.get(card.id) ?? card);
  const fresh = fetched.filter((card) => !currentIds.has(card.id));
  return [...fresh, ...existing];
}

async function loadCommunityGalleryListing(options: {
  merge?: boolean;
  sort?: CommunityGallerySort;
  silent?: boolean;
} = {}): Promise<void> {
  const seq = ++communityGalleryListingSeq;
  const epoch = state.communityGalleryEpoch;
  state.communityGalleryLoading = true;
  state.communityGalleryError = undefined;
  if (!options.silent) {
    state.communityGalleryItems = [];
    state.communityGalleryMarker = 0;
    state.communityGalleryLoaded = false;
    state.communityGallerySort = undefined;
    communityGallerySeenPendingMarker = undefined;
    setCommunityGalleryStatusLine('');
  }
  renderCommunityGallery();
  try {
    const query = options.sort ? `?sort=${encodeURIComponent(options.sort)}` : '';
    const listing = await api<CommunityGalleryListing>(
      `/api/community-gallery${query}`,
    );
    if (
      seq !== communityGalleryListingSeq ||
      epoch !== state.communityGalleryEpoch
    ) {
      return;
    }
    state.communityGalleryStatus = listing.status;
    state.communityGalleryMarker = listing.marker;
    const sort = options.sort ?? listing.status.sort;
    state.communityGallerySort = sort;
    state.communityGalleryItems =
      options.merge && sort === 'shuffle'
        ? mergeCommunityGalleryShuffle(state.communityGalleryItems, listing.items)
        : listing.items;
    state.communityGalleryLoaded = true;
    state.communityGalleryLoading = false;
    state.communityGalleryError = undefined;
    updateCommunityGalleryHint();
    refreshPrivateGalleryShareControls();
    renderCommunityGallery();
    void maybeMarkCommunityGallerySeen();
  } catch (error) {
    if (
      seq !== communityGalleryListingSeq ||
      epoch !== state.communityGalleryEpoch
    ) {
      return;
    }
    state.communityGalleryLoading = false;
    if (error instanceof ApiError && error.status === 403) {
      const status = await refreshCommunityGalleryStatus();
      if (status && !status.available) {
        state.communityGalleryError = undefined;
        renderCommunityGallery();
        return;
      }
    }
    state.communityGalleryError =
      error instanceof Error ? error.message : 'could not load the Community Gallery';
    renderCommunityGallery();
  }
}

async function retryCommunityGallery(): Promise<void> {
  setCommunityGalleryStatusLine('');
  state.communityGalleryError = undefined;
  const status = state.communityGalleryStatus ?? (await refreshCommunityGalleryStatus());
  if (status && !status.available) {
    state.communityGalleryLoading = false;
    renderCommunityGallery();
    return;
  }
  await loadCommunityGalleryListing({ silent: false });
}

async function chooseCommunityGallerySort(sort: CommunityGallerySort): Promise<void> {
  if (!state.communityGalleryOpen) return;
  const previous = state.communityGallerySort;
  state.communityGallerySort = sort;
  syncCommunityGallerySortUi(sort);
  setCommunityGalleryStatusLine('');
  try {
    const response = await api<{ status: CommunityGalleryStatus }>(
      '/api/community-gallery/preference',
      { method: 'POST', body: JSON.stringify({ sort }) },
    );
    state.communityGalleryStatus = response.status;
    updateCommunityGalleryHint();
    if (previous === sort) {
      renderCommunityGallery();
      return;
    }
    await loadCommunityGalleryListing({ sort, silent: true });
  } catch (error) {
    state.communityGallerySort = previous;
    syncCommunityGallerySortUi(previous);
    setCommunityGalleryStatusLine(
      error instanceof Error ? error.message : 'could not save the gallery sort',
      true,
    );
    handleApiError(error, 'could not save the gallery sort');
  }
}

function hideCommunityGallery(): void {
  if (!state.communityGalleryOpen) return;
  state.communityGalleryOpen = false;
  communityGalleryPane.hidden = true;
  communityGalleryListingSeq += 1;
  state.communityGalleryLoading = false;
  state.communityGalleryError = undefined;
  roomHeader.hidden = false;
}

/**
 * The page replaces the room canvas and never asks a browser to remember a shuffle order.
 * The server stores the chosen mode; a fresh open of Shuffle asks for a new random order.
 */
async function openCommunityGallery(push: boolean): Promise<void> {
  if (state.communityGalleryOpen) {
    await loadCommunityGalleryListing({
      sort: state.communityGallerySort,
      merge: true,
      silent: true,
    });
    return;
  }
  closeImageViewer({ restoreFocus: false });
  clearRoomNotFound();
  hideImagePlayground();
  hideDirectory();
  hideCommunityGallery();
  closeMobileNav();
  stopTyping();
  state.communityGalleryOpen = true;
  state.room = undefined;
  setApertureView('community-gallery');
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  state.directoryOpen = false;
  directoryPane.hidden = true;
  state.imagePlaygroundOpen = false;
  state.imagePlaygroundFullOpen = false;
  imagePlaygroundPane.hidden = true;
  reportViewing();
  roomHeader.hidden = true;
  messagesScroll.hidden = true;
  composer.hidden = true;
  unreadBar.hidden = true;
  communityGalleryPane.hidden = false;
  if (push) history.pushState({ communityGallery: true }, '', '/community-gallery');
  else if (location.pathname !== '/community-gallery') {
    history.replaceState({ communityGallery: true }, '', '/community-gallery');
  }
  renderRooms();
  state.communityGalleryItems = [];
  state.communityGalleryMarker = 0;
  state.communityGallerySort = undefined;
  state.communityGalleryLoaded = false;
  state.communityGalleryLoading = true;
  state.communityGalleryError = undefined;
  communityGallerySeenPendingMarker = undefined;
  setCommunityGalleryStatusLine('');
  renderCommunityGallery();
  const status = state.communityGalleryStatus ?? (await refreshCommunityGalleryStatus());
  if (status && !status.available) {
    state.communityGalleryLoading = false;
    state.communityGalleryError = undefined;
    renderCommunityGallery();
    return;
  }
  await loadCommunityGalleryListing({ silent: true });
  refreshPromptDisclosures();
}

async function leaveUnavailableCommunityGallery(): Promise<void> {
  hideCommunityGallery();
  state.communityGalleryItems = [];
  state.communityGalleryMarker = 0;
  state.communityGallerySort = undefined;
  state.communityGalleryLoaded = false;
  state.communityGalleryError = undefined;
  showToast('The Community Gallery is no longer available.');
  const landing = landingRoom(state.rooms);
  if (landing) await selectRoom(landing, false);
  else await openDirectory(false);
}

async function leaveUnavailableCommunityGallerySoon(): Promise<void> {
  if (!state.communityGalleryOpen) return;
  await leaveUnavailableCommunityGallery();
}

async function refreshCommunityGalleryAfterItemChange(): Promise<void> {
  if (!state.communityGalleryOpen) return;
  await loadCommunityGalleryListing({
    sort: state.communityGallerySort,
    merge: true,
    silent: true,
  });
}

async function refreshImagePlaygroundAfterCommunityChange(): Promise<void> {
  if (!state.imagePlaygroundOpen) return;
  await loadImagePlaygroundHome();
  if (state.imagePlaygroundFullOpen) await loadImagePlaygroundGallery();
}

/* ---- private card Share controls ---- */

function makeImagePlaygroundShareRow(image: ImagePlaygroundImage): HTMLElement | null {
  if (!image.savedAt) return null;
  const status = state.communityGalleryStatus;
  const community = image.community ?? null;
  if (community?.state === 'blocked') {
    const row = h('div', 'image-playground-card-share-row');
    row.append(
      h('span', 'image-playground-card-share-state is-blocked', 'Hidden by an administrator'),
    );
    return row;
  }
  if (community?.state === 'published') {
    const row = h('div', 'image-playground-card-share-row');
    row.append(h('span', 'image-playground-card-share-state is-shared', 'Shared'));
    if (status?.available) {
      const open = h('button', 'admin-action image-playground-card-share-action', 'Open gallery');
      open.type = 'button';
      open.title = 'Open the Community Gallery';
      open.addEventListener('click', () => void openCommunityGallery(true));
      row.append(open);
    }
    const remove = h(
      'button',
      'admin-action image-playground-card-share-action',
      'Remove from gallery',
    );
    remove.type = 'button';
    remove.title = 'Remove this image from the Community Gallery; your private copy stays';
    remove.setAttribute(
      'aria-label',
      `Remove image with seed ${image.seed} from the Community Gallery; your private copy stays`,
    );
    remove.addEventListener('click', () => void removeImageFromCommunityShare(image, remove));
    row.append(remove);
    return row;
  }
  if ((community?.state === 'unpublished' || !community) && status?.available && status.canShare) {
    const row = h('div', 'image-playground-card-share-row');
    const share = h('button', 'admin-action image-playground-card-share-action', 'Share');
    share.type = 'button';
    share.title = 'Share this image to the Community Gallery';
    share.setAttribute(
      'aria-label',
      `Share image with seed ${image.seed} to the Community Gallery`,
    );
    share.addEventListener('click', () => void openCommunityShareFlow(image, share));
    row.append(share);
    return row;
  }
  return null;
}

function openCommunityShareFlow(image: ImagePlaygroundImage, trigger: HTMLButtonElement): void {
  if (image.community) {
    void publishPlaygroundImageToCommunity(image, trigger);
    return;
  }
  communityShareTarget = image;
  communityShareTrigger = trigger;
  setCommunityModalError(communityShareError, '');
  communityShareConfirm.disabled = false;
  communityShareConfirm.textContent = 'Share to Community Gallery';
  communityShareImage.hidden = false;
  communityShareImage.onerror = () => {
    communityShareImage.hidden = true;
  };
  communityShareImage.onload = () => {
    communityShareImage.hidden = false;
  };
  communityShareImage.src = safeRenderUrl(image.imageUrl) ?? '';
  communityShareImage.alt = `Image to share: ${image.prompt.slice(0, 180)}`;
  communityShareImageNote.textContent = `${image.width} × ${image.height} image`;
  communitySharePrompt.textContent = image.prompt;
  communityShareSeed.textContent = String(image.seed);
  communityShareName.textContent = state.user?.displayName ?? 'You';
  communityShareDate.textContent = formatDateTime(new Date().toISOString());
  openModal(communityShareModal);
  communityShareCancel.focus();
}

async function publishPlaygroundImageToCommunity(
  image: ImagePlaygroundImage,
  trigger?: HTMLButtonElement,
): Promise<void> {
  const epoch = state.imagePlaygroundEpoch;
  if (trigger) trigger.disabled = true;
  try {
    await api('/api/community-gallery/share', {
      method: 'POST',
      body: JSON.stringify({ imageId: image.id }),
    });
    if (epoch !== state.imagePlaygroundEpoch) return;
    if (!communityShareModal.hidden) closeModal(communityShareModal);
    setImagePlaygroundStatus('Shared to the Community Gallery.');
    showToast('Shared to the Community Gallery.');
    await refreshCommunityGalleryStatus();
    await loadImagePlaygroundHome();
    if (state.imagePlaygroundFullOpen) await loadImagePlaygroundGallery();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    const message = error instanceof Error ? error.message : 'the image could not be shared';
    if (!communityShareModal.hidden) setCommunityModalError(communityShareError, message);
    else {
      setImagePlaygroundStatus(message, true);
      handleApiError(error, 'could not share the image');
    }
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

async function confirmCommunityShare(): Promise<void> {
  const image = communityShareTarget;
  if (!image) return;
  communityShareConfirm.disabled = true;
  communityShareConfirm.textContent = 'Sharing…';
  await publishPlaygroundImageToCommunity(image);
  communityShareConfirm.disabled = false;
  communityShareConfirm.textContent = 'Share to Community Gallery';
}

async function removeImageFromCommunityShare(
  image: ImagePlaygroundImage,
  trigger: HTMLButtonElement,
): Promise<void> {
  const contributionId = image.community?.contributionId;
  if (!contributionId) return;
  const epoch = state.imagePlaygroundEpoch;
  trigger.disabled = true;
  try {
    await api(`/api/community-gallery/items/${encodeURIComponent(contributionId)}`, {
      method: 'DELETE',
    });
    if (epoch !== state.imagePlaygroundEpoch) return;
    setImagePlaygroundStatus('Removed from the Community Gallery. Your private image stays.');
    showToast('Removed from the Community Gallery.');
    await refreshCommunityGalleryStatus();
    await loadImagePlaygroundHome();
    if (state.imagePlaygroundFullOpen) await loadImagePlaygroundGallery();
  } catch (error) {
    if (epoch !== state.imagePlaygroundEpoch) return;
    setImagePlaygroundStatus(
      error instanceof Error ? error.message : 'the image could not be removed from the gallery',
      true,
    );
    handleApiError(error, 'could not remove the image from the Community Gallery');
    trigger.disabled = false;
  }
}

/* ---- removal and moderation dialog ---- */

function openCommunityGalleryRemoveDialog(
  card: CommunityGalleryCard,
  trigger: HTMLButtonElement,
): void {
  communityRemoveTarget = card;
  communityRemoveTrigger = trigger;
  communityRemoveBusy = false;
  setCommunityModalError(communityRemoveError, '');
  communityRemoveSafe.disabled = false;
  communityRemoveDestructive.disabled = false;
  communityRemoveImage.hidden = false;
  communityRemoveImage.onerror = () => {
    communityRemoveImage.hidden = true;
  };
  communityRemoveImage.onload = () => {
    communityRemoveImage.hidden = false;
  };
  communityRemoveImage.src = safeRenderUrl(card.imageUrl) ?? '';
  communityRemoveImage.alt = `Image by ${card.contributor.displayName}`;
  if (card.viewer.isOwner) {
    communityRemoveTitle.textContent = 'Remove from Community Gallery?';
    communityRemoveCopy.textContent =
      'This image is in the Community Gallery. Remove only the public card, or delete the image permanently.';
    communityRemoveConsequences.textContent =
      'Remove from Community Gallery keeps your private copy and file. Delete permanently removes your private image, the public contribution, and the file; it cannot be recovered.';
    communityRemoveSafe.textContent = 'Remove from Community Gallery';
    communityRemoveDestructive.hidden = false;
    communityRemoveDestructive.textContent = 'Delete permanently';
  } else {
    communityRemoveTitle.textContent = 'Remove and block this image?';
    communityRemoveCopy.textContent = `Remove ${card.contributor.displayName}’s image from the Community Gallery. Their private copy and file stay unchanged.`;
    communityRemoveConsequences.textContent =
      'The owner cannot share this image again until an administrator allows it. Allowing sharing later does not publish it again; the owner must choose to share it anew.';
    communityRemoveSafe.textContent = 'Remove and block re-sharing';
    communityRemoveDestructive.hidden = true;
  }
  openModal(communityRemoveModal);
  communityRemoveCancel.focus();
}

async function executeCommunityGalleryRemoval(destructive: boolean): Promise<void> {
  const card = communityRemoveTarget;
  if (!card || communityRemoveBusy) return;
  communityRemoveBusy = true;
  communityRemoveSafe.disabled = true;
  communityRemoveDestructive.disabled = true;
  const epoch = state.communityGalleryEpoch;
  try {
    if (card.viewer.isOwner) {
      const base = `/api/community-gallery/items/${encodeURIComponent(card.id)}`;
      await api(destructive ? `${base}/permanent` : base, { method: 'DELETE' });
    } else {
      await api(`/api/admin/community-gallery/items/${encodeURIComponent(card.id)}/block`, {
        method: 'POST',
      });
    }
    if (epoch !== state.communityGalleryEpoch) return;
    closeModal(communityRemoveModal);
    showToast(
      destructive
        ? 'Image deleted permanently.'
        : card.viewer.isOwner
          ? 'Removed from the Community Gallery.'
          : 'Removed and re-sharing blocked.',
    );
    await refreshCommunityGalleryStatus();
    await refreshCommunityGalleryAfterItemChange();
    if (state.imagePlaygroundOpen) await refreshImagePlaygroundAfterCommunityChange();
    if (!adminModal.hidden && state.user?.role === 'admin') await loadAdminCommunityGallery();
  } catch (error) {
    if (epoch !== state.communityGalleryEpoch) return;
    if (error instanceof ApiError && error.status === 404) {
      closeModal(communityRemoveModal);
      showToast('This image was already removed.');
      await refreshCommunityGalleryStatus();
      await refreshCommunityGalleryAfterItemChange();
      return;
    }
    setCommunityModalError(
      communityRemoveError,
      error instanceof Error ? error.message : 'the image could not be removed',
    );
    handleApiError(error, 'could not remove the image');
  } finally {
    communityRemoveBusy = false;
    communityRemoveSafe.disabled = false;
    communityRemoveDestructive.disabled = false;
  }
}

/* ---- socket changes ---- */

async function handleCommunityGalleryChanged(
  event: CommunityGalleryEvent | undefined,
): Promise<void> {
  const reason = event?.reason ?? 'items';
  const status = await refreshCommunityGalleryStatus();
  const available = status?.available ?? state.communityGalleryStatus?.available ?? false;

  if (state.communityGalleryOpen && !available && state.communityGalleryLoaded) {
    await leaveUnavailableCommunityGallerySoon();
    return;
  }

  if (reason === 'settings') {
    if (state.communityGalleryOpen) {
      if (available && !state.communityGalleryLoaded) {
        await loadCommunityGalleryListing({ silent: false });
      } else {
        renderCommunityGallery();
      }
    }
    if (!adminModal.hidden && !adminImagePlaygroundSection.hidden) {
      void loadAdminCommunityGallery();
    }
    return;
  }

  if (reason === 'preference') {
    const preferred = status?.sort;
    if (
      state.communityGalleryOpen &&
      status?.available &&
      preferred &&
      preferred !== state.communityGallerySort
    ) {
      state.communityGallerySort = preferred;
      syncCommunityGallerySortUi(preferred);
      await loadCommunityGalleryListing({ sort: preferred, silent: true });
    }
    return;
  }

  if (reason === 'seen') {
    if (state.communityGalleryOpen) renderCommunityGallery();
    return;
  }

  if (state.communityGalleryOpen && available) {
    await refreshCommunityGalleryAfterItemChange();
  }
  if (state.imagePlaygroundOpen) await refreshImagePlaygroundAfterCommunityChange();
  if (!adminModal.hidden && !adminImagePlaygroundSection.hidden) {
    void loadAdminCommunityGallery();
  }
}

/* ---- administrator controls and moderation list ---- */

function setAdminCommunityStatus(message: string, error = false): void {
  adminCommunityStatus.textContent = message;
  adminCommunityStatus.classList.toggle('error', error);
}

function makeAdminBlockedRow(item: CommunityGalleryAdminItem): HTMLElement {
  const row = h('div', 'community-admin-blocked-row');
  row.setAttribute('role', 'listitem');
  const img = document.createElement('img');
  img.className = 'community-admin-blocked-image';
  img.src = safeRenderUrl(item.imageUrl) ?? '';
  img.alt = `Blocked image: ${item.prompt.slice(0, 120)}`;
  img.loading = 'lazy';
  img.decoding = 'async';
  const imageWrap = h('div', 'community-admin-blocked-image-wrap');
  const missing = h('span', 'community-admin-blocked-missing', 'Missing');
  missing.hidden = true;
  img.addEventListener('error', () => {
    img.hidden = true;
    missing.hidden = false;
  });
  imageWrap.append(img, missing);
  row.append(imageWrap);

  const copy = h('div', 'community-admin-blocked-copy');
  const contributor = h('div', 'community-admin-blocked-contributor');
  const avatar = h('span', 'community-admin-blocked-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  renderUserAvatar(avatar, item.contributor);
  contributor.append(
    avatar,
    h('span', 'community-admin-blocked-name', item.contributor.displayName),
  );
  copy.append(contributor);
  const prompt = h('p', 'community-admin-blocked-prompt', item.prompt);
  prompt.title = item.prompt;
  copy.append(prompt);
  const removedBy = item.blockedBy
    ? `${item.blockedBy.displayName} (@${item.blockedBy.username})`
    : 'an administrator';
  const meta = h(
    'p',
    'community-admin-blocked-meta',
    `Shared ${formatDate(item.addedAt)} · Removed by ${removedBy}${item.blockedAt ? ` on ${formatDate(item.blockedAt)}` : ''} · Seed ${item.seed}`,
  );
  copy.append(meta);
  row.append(copy);

  const allow = h('button', 'admin-action secondary', 'Allow sharing again');
  allow.type = 'button';
  allow.title = 'Release the block without publishing the image';
  allow.setAttribute('aria-label', `Allow sharing again for image by ${item.contributor.displayName}`);
  allow.addEventListener('click', () => void releaseCommunityGalleryItem(item, allow));
  row.append(allow);
  return row;
}

function renderAdminCommunityGallery(): void {
  const payload = state.adminCommunityGallery;
  if (!payload) return;
  adminCommunityEnabled.checked = payload.settings.enabled;
  adminCommunityMembers.checked = payload.settings.membersCanShare;
  adminCommunitySort.value = payload.settings.defaultSort;
  adminCommunityMax.min = String(payload.maxImagesMin);
  adminCommunityMax.max = String(payload.maxImagesLimit);
  adminCommunityMax.value = String(payload.settings.maxImages);
  adminCommunityBlocked.replaceChildren(
    ...payload.blocked.map((item) => makeAdminBlockedRow(item)),
  );
  adminCommunityBlockedEmpty.hidden = payload.blocked.length > 0;
}

async function loadAdminCommunityGallery(): Promise<void> {
  try {
    const payload = await api<CommunityGalleryAdminPayload>(
      '/api/admin/community-gallery',
    );
    state.adminCommunityGallery = payload;
    renderAdminCommunityGallery();
  } catch (error) {
    setAdminCommunityStatus(
      error instanceof Error
        ? error.message
        : 'could not load the Community Gallery settings',
      true,
    );
    handleApiError(error, 'could not load the Community Gallery settings');
  }
}

async function saveAdminCommunityGallery(): Promise<void> {
  const payload = state.adminCommunityGallery;
  if (!payload) return;
  const rawMax = adminCommunityMax.value.trim();
  if (rawMax === '' || !/^\d+$/.test(rawMax)) {
    setAdminCommunityStatus(
      `Maximum published images must be a whole number from ${payload.maxImagesMin} to ${payload.maxImagesLimit}.`,
      true,
    );
    adminCommunityMax.focus();
    return;
  }
  const max = Number(rawMax);
  if (!Number.isSafeInteger(max) || max < payload.maxImagesMin || max > payload.maxImagesLimit) {
    setAdminCommunityStatus(
      `Maximum published images must be a whole number from ${payload.maxImagesMin} to ${payload.maxImagesLimit}.`,
      true,
    );
    adminCommunityMax.focus();
    return;
  }
  adminCommunitySave.disabled = true;
  setAdminCommunityStatus('Saving Community Gallery settings…');
  try {
    const response = await api<CommunityGalleryAdminPayload>(
      '/api/admin/community-gallery',
      {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: adminCommunityEnabled.checked,
          membersCanShare: adminCommunityMembers.checked,
          defaultSort: adminCommunitySort.value,
          maxImages: max,
        }),
      },
    );
    state.adminCommunityGallery = response;
    renderAdminCommunityGallery();
    setAdminCommunityStatus('Community Gallery settings saved.');
    showToast('Community Gallery settings saved.');
  } catch (error) {
    setAdminCommunityStatus(
      error instanceof Error
        ? error.message
        : 'could not save the Community Gallery settings',
      true,
    );
    handleApiError(error, 'could not save the Community Gallery settings');
  } finally {
    adminCommunitySave.disabled = false;
  }
}

async function releaseCommunityGalleryItem(
  item: CommunityGalleryAdminItem,
  trigger: HTMLButtonElement,
): Promise<void> {
  trigger.disabled = true;
  try {
    const response = await api<CommunityGalleryAdminPayload>(
      `/api/admin/community-gallery/items/${encodeURIComponent(item.id)}/release`,
      { method: 'POST' },
    );
    state.adminCommunityGallery = response;
    renderAdminCommunityGallery();
    setAdminCommunityStatus('Sharing allowed again. The image is still unpublished.');
    showToast('Sharing allowed again; the owner must share it anew.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      showToast('That contribution was already removed.');
      await loadAdminCommunityGallery();
      return;
    }
    setAdminCommunityStatus(
      error instanceof Error ? error.message : 'could not allow sharing again',
      true,
    );
    handleApiError(error, 'could not allow sharing again');
    trigger.disabled = false;
  }
}

function resetAdminCommunityClient(): void {
  state.adminCommunityGallery = undefined;
  if (adminCommunityEnabled) adminCommunityEnabled.checked = true;
  if (adminCommunityMembers) adminCommunityMembers.checked = true;
  if (adminCommunitySort) adminCommunitySort.value = 'newest';
  if (adminCommunityMax) adminCommunityMax.value = '';
  if (adminCommunityBlocked) adminCommunityBlocked.replaceChildren();
  if (adminCommunityBlockedEmpty) adminCommunityBlockedEmpty.hidden = true;
  if (adminCommunityStatus) {
    adminCommunityStatus.textContent = '';
    adminCommunityStatus.classList.remove('error');
  }
}

function resetCommunityGalleryClient(): void {
  state.communityGalleryEpoch += 1;
  communityGalleryListingSeq += 1;
  state.communityGalleryStatus = undefined;
  state.communityGalleryItems = [];
  state.communityGalleryMarker = 0;
  state.communityGallerySort = undefined;
  state.communityGalleryLoaded = false;
  state.communityGalleryLoading = false;
  state.communityGalleryError = undefined;
  state.communityGalleryOpen = false;
  communityGalleryPane.hidden = true;
  communityGalleryGrid.replaceChildren();
  communityGalleryCount.textContent = 'Loading…';
  communityGalleryState.hidden = true;
  communityGalleryStateText.textContent = '';
  communityGalleryRetry.hidden = true;
  communityGalleryOwn.hidden = true;
  setCommunityGalleryStatusLine('');
  syncCommunityGallerySortUi(undefined);
  communityGallerySeenPendingMarker = undefined;
  communityShareTarget = undefined;
  communityShareTrigger = undefined;
  communityRemoveTarget = undefined;
  communityRemoveTrigger = undefined;
  communityRemoveBusy = false;
  closeModal(communityShareModal);
  closeModal(communityRemoveModal);
  resetAdminCommunityClient();
  updateCommunityGalleryHint();
}

async function refreshCommunityGalleryFromVisibility(): Promise<void> {
  if (!state.communityGalleryOpen) return;
  await maybeMarkCommunityGallerySeen();
}

function renderUnreadBar(): void {
  const count = state.room?.unreadCount ?? 0;
  unreadBar.hidden = count <= 0;
  if (count <= 0) return;
  unreadBarCount.textContent = `${count} new message${count === 1 ? '' : 's'}`;
}

/** Native fallback for a sprite we could not place (e.g. the catalog failed to load). */
function emojiCodePointsText(code: string): string {
  return code
    .split('-')
    .map((part) => {
      const value = Number.parseInt(part, 16);
      return Number.isFinite(value) ? String.fromCodePoint(value) : '';
    })
    .join('');
}

function applyStandardEmoji(element: HTMLElement, entry: EmojiEntry): void {
  if (entry.kind !== 'standard') return;
  const sheet = state.emojiCatalog?.sheets[entry.standard.sheet];
  if (!sheet) {
    element.textContent = emojiCodePointsText(entry.standard.code);
    return;
  }
  const revision = encodeURIComponent(state.emojiCatalog?.version ?? '');
  element.style.backgroundImage = `url(/emoji/sheets/${sheet.file}?v=${revision})`;
  element.style.backgroundSize = `${sheet.cols * 100}% ${sheet.rows * 100}%`;
  const x = sheet.cols <= 1 ? 0 : (entry.standard.x / (sheet.cols - 1)) * 100;
  const y = sheet.rows <= 1 ? 0 : (entry.standard.y / (sheet.rows - 1)) * 100;
  element.style.backgroundPosition = `${x}% ${y}%`;
}

/** One rendered emoji: a positioned sprite for the standard set, an image for custom. */
function makeEmojiElement(entry: EmojiEntry): HTMLElement {
  if (entry.kind === 'custom') {
    const image = document.createElement('img');
    image.className = 'emoji emoji-custom';
    image.src = safeRenderUrl(entry.custom.url) ?? '';
    image.alt = `:${entry.shortcode}:`;
    image.title = `:${entry.shortcode}:`;
    image.loading = 'lazy';
    image.draggable = false;
    return image;
  }
  const span = h('span', 'emoji emoji-sprite');
  span.setAttribute('role', 'img');
  const label = `:${entry.shortcode}:`;
  span.setAttribute('aria-label', label);
  span.title = label;
  applyStandardEmoji(span, entry);
  return span;
}

/** Text runs inside a message: emoji shortcodes first, then the established mention path. */
function appendEmojiText(target: HTMLElement, text: string, mentions: Set<string>): void {
  for (const token of tokenizeEmoji(text, state.emojiIndex)) {
    if (token.type === 'text') appendMentionedText(target, token.text, mentions);
    else target.append(makeEmojiElement(token.entry));
  }
}

function appendMentionedText(target: HTMLElement, text: string, mentions: Set<string>): void {
  const pattern = /@([a-z0-9][a-z0-9._-]*)/gi;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) target.append(text.slice(last, match.index));
    const raw = match[1] ?? '';
    let username = raw;
    while (username.length > 0 && !mentions.has(username.toLowerCase())) {
      username = username.slice(0, -1);
    }
    if (username) {
      target.append(h('span', 'mention', `@${username}`));
      if (raw.length > username.length) target.append(raw.slice(username.length));
    } else {
      target.append(`@${raw}`);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) target.append(text.slice(last));
}

/**
 * One anchor for one parsed link. `parseRichText` already refused unsafe
 * schemes; `isSafeHref` is the second lock, so a parser regression cannot turn
 * text into an executable URL. `noreferrer` also keeps the reader's location
 * off the destination, matching the server's `Referrer-Policy`.
 */
function makeMessageLink(token: Extract<RichToken, { type: 'link' }>): Node {
  if (!isSafeHref(token.href)) return document.createTextNode(token.text);
  const link = document.createElement('a');
  link.className = 'message-link';
  link.href = token.href;
  link.rel = 'noopener noreferrer';
  if (!token.href.toLowerCase().startsWith('mailto:')) link.target = '_blank';
  link.textContent = token.text;
  return link;
}

/** Render parsed tokens: emoji and mentions in text, real elements for formatting and links. */
function appendRichTokens(target: HTMLElement, tokens: RichToken[], mentions: Set<string>): void {
  for (const token of tokens) {
    if (token.type === 'text') appendEmojiText(target, token.text, mentions);
    else if (token.type === 'strong') {
      const strong = h('strong');
      appendRichTokens(strong, token.children, mentions);
      target.append(strong);
    } else if (token.type === 'emphasis') {
      const emphasis = h('em');
      appendRichTokens(emphasis, token.children, mentions);
      target.append(emphasis);
    } else if (token.type === 'strike') {
      const strike = h('del');
      appendRichTokens(strike, token.children, mentions);
      target.append(strike);
    } else if (token.type === 'code') {
      target.append(h('code', 'message-code', token.text));
    } else target.append(makeMessageLink(token));
  }
}

function appendMarkdownBlocks(
  target: HTMLElement,
  blocks: MarkdownBlock[],
  mentions: Set<string>,
): void {
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      const paragraph = h('div', 'markdown-paragraph');
      if (block.lines.length === 0) paragraph.append(h('div', 'message-line'));
      for (const line of block.lines) {
        const lineElement = h('div', 'message-line');
        appendRichTokens(lineElement, line, mentions);
        paragraph.append(lineElement);
      }
      target.append(paragraph);
    } else if (block.type === 'heading') {
      const heading = document.createElement(`h${block.level}`);
      heading.className = 'markdown-heading';
      appendRichTokens(heading, block.inlines, mentions);
      target.append(heading);
    } else if (block.type === 'code') {
      const pre = h('pre', 'markdown-code');
      if (block.language) pre.dataset.language = block.language;
      const code = h('code');
      code.textContent = block.text;
      pre.append(code);
      target.append(pre);
    } else if (block.type === 'quote') {
      const quote = h('blockquote', 'markdown-quote');
      appendMarkdownBlocks(quote, block.blocks, mentions);
      target.append(quote);
    } else if (block.type === 'list') {
      const list = document.createElement(block.ordered ? 'ol' : 'ul');
      list.className = 'markdown-list';
      if (block.ordered && block.start !== 1) list.setAttribute('start', String(block.start));
      for (const item of block.items) {
        const itemElement = document.createElement('li');
        if (item.checked !== undefined) {
          itemElement.className = 'markdown-task-item';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = item.checked;
          checkbox.disabled = true;
          checkbox.className = 'markdown-task-checkbox';
          checkbox.setAttribute('aria-label', item.checked ? 'Completed task' : 'Open task');
          itemElement.append(checkbox);
        }
        appendMarkdownBlocks(itemElement, item.blocks, mentions);
        list.append(itemElement);
      }
      target.append(list);
    } else if (block.type === 'table') {
      const wrap = h('div', 'markdown-table-wrap');
      const table = h('table', 'markdown-table');
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      block.header.forEach((cell, column) => {
        const cellElement = document.createElement('th');
        cellElement.scope = 'col';
        const align = block.align[column] ?? null;
        if (align) cellElement.style.textAlign = align;
        appendRichTokens(cellElement, cell, mentions);
        headRow.append(cellElement);
      });
      thead.append(headRow);
      table.append(thead);
      if (block.rows.length > 0) {
        const tbody = document.createElement('tbody');
        for (const row of block.rows) {
          const rowElement = document.createElement('tr');
          row.forEach((cell, column) => {
            const cellElement = document.createElement('td');
            const align = block.align[column] ?? null;
            if (align) cellElement.style.textAlign = align;
            appendRichTokens(cellElement, cell, mentions);
            rowElement.append(cellElement);
          });
          tbody.append(rowElement);
        }
        table.append(tbody);
      }
      wrap.append(table);
      target.append(wrap);
    } else if (block.type === 'rule') {
      target.append(h('hr', 'markdown-rule'));
    }
  }
}

function renderMessageBody(message: Message): HTMLDivElement {
  const mentions = new Set(message.mentions.map((mention) => mention.username.toLowerCase()));
  const wrapper = h('div', 'message-body');
  if (state.markdownEnabled) {
    const blocks = parseMarkdown(message.body);
    appendMarkdownBlocks(wrapper, blocks, mentions);
    if (blocks.length === 0) wrapper.append(h('div', 'message-line'));
    return wrapper;
  }
  for (const line of message.body.split('\n')) {
    const lineElement = h('div', 'message-line');
    appendRichTokens(lineElement, parsePlainText(line), mentions);
    wrapper.append(lineElement);
  }
  return wrapper;
}

function isPreviewableImage(mime: string): boolean {
  return /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(mime);
}

function isPreviewableVideo(mime: string): boolean {
  return /^video\/(mp4|webm|ogg|mov)$/i.test(mime);
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function makeAttachmentElement(attachment: MessageAttachment): HTMLElement {
  const wrapper = h('div', 'message-attachment-wrap');
  const url = safeRenderUrl(attachment.url);
  const media = state.media;
  const embeddable = attachment.size <= media.maxEmbedBytes;
  const embeddedImage = isPreviewableImage(attachment.mime) && media.allowImages && embeddable;
  const embeddedVideo = isPreviewableVideo(attachment.mime) && media.allowVideo && embeddable;
  const headerRow = h('div', 'attachment-head-row');
  const header = document.createElement('a');
  header.className = 'attachment-head';
  if (url) header.href = url;
  header.target = '_blank';
  header.rel = 'noopener';
  header.title = attachment.filename;
  header.append(
    h('span', 'attachment-name', attachment.filename),
    h('span', 'attachment-size', formatBytes(attachment.size)),
    h('span', 'attachment-open', '↗'),
  );
  headerRow.append(header);
  if (embeddedImage || embeddedVideo) {
    const download = document.createElement('a');
    download.className = 'attachment-download';
    if (url) download.href = `${url}?download=1`;
    download.download = attachment.filename;
    download.title = `Download ${attachment.filename}`;
    download.setAttribute('aria-label', `Download ${attachment.filename}`);
    download.append(
      aiCapabilityIcon([
        'M12 3v12',
        'm7 10 5 5 5-5',
        'M5 21h14',
      ]),
    );
    headerRow.append(download);
  }
  wrapper.append(headerRow);

  if (embeddedImage) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'message-attachment image';
    trigger.title = `Open image: ${attachment.filename}`;
    trigger.setAttribute('aria-label', `Open image: ${attachment.filename}`);
    trigger.setAttribute('aria-haspopup', 'dialog');
    const image = document.createElement('img');
    image.src = url ?? '';
    image.alt = attachment.filename;
    image.loading = 'lazy';
    image.draggable = false;
    trigger.append(image);
    trigger.addEventListener('click', () => openImageViewer(attachment, trigger));
    wrapper.append(trigger);
  } else if (embeddedVideo) {
    const video = document.createElement('video');
    video.className = 'message-attachment video';
    video.src = url ?? '';
    video.controls = true;
    video.preload = 'metadata';
    wrapper.append(video);
  }
  return wrapper;
}

function updateMessageInState(message: Message): void {
  const index = state.messages.findIndex((entry) => entry.id === message.id);
  if (index >= 0) state.messages[index] = message;
}

function rerenderPreservingScroll(): void {
  const top = messagesScroll.scrollTop;
  renderMessages();
  messagesScroll.scrollTop = top;
}

function startEdit(message: Message, element: HTMLDivElement): void {
  const body = element.querySelector('.message-body');
  if (!body) return;
  const form = h('form', 'message-edit');
  const textarea = document.createElement('textarea');
  textarea.value = message.body;
  textarea.rows = Math.min(6, Math.max(2, message.body.split('\n').length));
  const actions = h('div', 'message-edit-actions');
  const counter = h('span', 'composer-counter message-edit-counter');
  counter.hidden = true;
  const save = h('button', 'primary', 'Save');
  save.type = 'submit';
  const cancel = h('button', undefined, 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => rerenderPreservingScroll());
  actions.append(save, cancel);
  form.append(textarea, counter, actions);
  updateMessageCounter(counter, textarea.value);
  textarea.addEventListener('input', () => updateMessageCounter(counter, textarea.value));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const next = textarea.value.trim();
    if (!next) {
      showToast('A message cannot be empty.');
      return;
    }
    const lengthProblem = messageLengthProblem(textarea.value);
    if (lengthProblem) {
      showToast(lengthProblem);
      updateMessageCounter(counter, textarea.value);
      textarea.focus();
      return;
    }
    void (async () => {
      try {
        const response = await api<{ message: Message }>(
          `/api/messages/${encodeURIComponent(message.id)}`,
          { method: 'PATCH', body: JSON.stringify({ body: next }) },
        );
        updateMessageInState(response.message);
        rerenderPreservingScroll();
      } catch (error) {
        handleApiError(error, 'could not edit the message');
      }
    })();
  });
  body.replaceWith(form);
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

function removeAttachment(message: Message): void {
  void (async () => {
    try {
      const response = await api<{ message: Message }>(
        `/api/messages/${encodeURIComponent(message.id)}/attachment`,
        { method: 'DELETE' },
      );
      updateMessageInState(response.message);
      rerenderPreservingScroll();
      showToast(
        message.attachments.length > 1
          ? 'Attachments removed; the message text was kept.'
          : 'Attachment removed; the message text was kept.',
      );
    } catch (error) {
      handleApiError(error, 'could not remove the attachment');
    }
  })();
}

function deleteMessage(message: Message): void {
  if (!window.confirm('Delete this message?')) return;
  void (async () => {
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'DELETE' });
      state.messages = state.messages.filter((entry) => entry.id !== message.id);
      rerenderPreservingScroll();
      showToast('Message deleted.');
    } catch (error) {
      handleApiError(error, 'could not delete the message');
    }
  })();
}

function checkSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M5 12.5 9.5 17 19 7.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function makeReadReceipt(message: Message): HTMLElement {
  const receipt = h('span', message.readByEveryone ? 'read-receipt read' : 'read-receipt unread');
  receipt.setAttribute('aria-hidden', 'true');
  receipt.append(checkSvg());
  return receipt;
}

function updateMessageReceiptElement(messageId: string, readByEveryone: boolean): void {
  for (const element of messageList.querySelectorAll<HTMLElement>('.message')) {
    if (element.dataset.messageId !== messageId) continue;
    const receipt = element.querySelector<HTMLElement>('.read-receipt');
    if (!receipt) continue;
    receipt.classList.toggle('read', readByEveryone);
    receipt.classList.toggle('unread', !readByEveryone);
  }
}

let openMessageMenu: HTMLElement | undefined;

function closeMessageMenu(): void {
  if (openMessageMenu) openMessageMenu.hidden = true;
  openMessageMenu = undefined;
  for (const button of document.querySelectorAll<HTMLElement>(
    '.message-more[aria-expanded="true"]',
  )) {
    button.setAttribute('aria-expanded', 'false');
  }
}

function closeMessageActions(): void {
  for (const element of document.querySelectorAll<HTMLElement>('.message.actions-open')) {
    element.classList.remove('actions-open');
    element.querySelector('.message-touch-menu')?.setAttribute('aria-expanded', 'false');
  }
}

interface OpenMiniProfile {
  card: HTMLElement;
  trigger: HTMLElement;
  user: PublicUser;
  dot: HTMLElement;
  statusLabel: HTMLElement;
  statusText: HTMLElement;
}

let openMiniProfileState: OpenMiniProfile | undefined;
let miniProfileSequence = 0;

function refreshMiniProfilePresence(): void {
  const open = openMiniProfileState;
  if (!open) return;
  const userState = state.userStates.get(open.user.id);
  const status = userState?.status ?? 'offline';
  open.dot.dataset.presence = status;
  open.dot.title = presenceLabel(status);
  open.statusLabel.textContent = presenceLabel(status);
  open.statusLabel.dataset.presence = status;
  const statusText = userState?.statusText?.trim() ?? '';
  open.statusText.textContent = statusText;
  open.statusText.hidden = statusText === '';
}

function closeMiniProfile(options: { restoreFocus?: boolean } = {}): void {
  const open = openMiniProfileState;
  if (!open) return;
  openMiniProfileState = undefined;
  open.card.remove();
  open.trigger.setAttribute('aria-expanded', 'false');
  open.trigger.removeAttribute('aria-controls');
  if (options.restoreFocus && open.trigger.isConnected) {
    open.trigger.focus({ preventScroll: true });
  }
}

function positionMiniProfile(card: HTMLElement, trigger: HTMLElement): void {
  const anchor = trigger.getBoundingClientRect();
  const cardBox = card.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  let left = anchor.left;
  if (left + cardBox.width > window.innerWidth - margin) {
    left = window.innerWidth - cardBox.width - margin;
  }
  if (left < margin) left = margin;
  let top = anchor.bottom + gap;
  if (top + cardBox.height > window.innerHeight - margin) {
    const above = anchor.top - cardBox.height - gap;
    top = above >= margin ? above : window.innerHeight - cardBox.height - margin;
  }
  if (top < margin) top = margin;
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

function openMiniProfile(trigger: HTMLElement, user: PublicUser): void {
  if (openMiniProfileState?.trigger === trigger) {
    closeMiniProfile({ restoreFocus: true });
    return;
  }
  closeMiniProfile();

  const card = h('div', 'mini-profile');
  card.tabIndex = -1;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', `Profile card for ${user.displayName || user.username}`);
  const id = `mini-profile-${++miniProfileSequence}`;
  card.id = id;
  trigger.setAttribute('aria-controls', id);
  trigger.setAttribute('aria-expanded', 'true');

  const header = h('div', 'mini-profile-header');
  const avatar = h('div', 'mini-profile-avatar');
  renderUserAvatar(avatar, user);
  const dot = makePresenceDot(user.id);
  dot.classList.add('mini-profile-presence');
  avatar.append(dot);
  const identity = h('div', 'mini-profile-identity');
  const nameRow = h('div', 'mini-profile-name-row');
  nameRow.append(h('span', 'mini-profile-name', user.displayName || user.username));
  if (user.role === 'admin') nameRow.append(h('span', 'mini-profile-role', 'Admin'));
  identity.append(nameRow, h('div', 'mini-profile-username', `@${user.username}`));
  header.append(avatar, identity);
  card.append(header);

  const status = h('div', 'mini-profile-status');
  const statusLabel = h('div', 'mini-profile-status-label');
  const statusText = h('div', 'mini-profile-status-text');
  status.append(statusLabel, statusText);
  card.append(status);

  if (user.id !== state.user?.id) {
    const actions = h('div', 'mini-profile-actions');
    const dm = h('button', 'mini-profile-dm', 'Direct message') as HTMLButtonElement;
    dm.type = 'button';
    dm.setAttribute('aria-label', `Direct message ${user.displayName || user.username}`);
    dm.addEventListener('click', () => {
      closeMiniProfile();
      void startDm(user);
    });
    actions.append(dm);
    card.append(actions);
  }

  card.style.visibility = 'hidden';
  document.body.append(card);
  openMiniProfileState = { card, trigger, user, dot, statusLabel, statusText };
  refreshMiniProfilePresence();
  positionMiniProfile(card, trigger);
  card.style.visibility = '';
  card.focus({ preventScroll: true });

  card.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (next instanceof Node && (card.contains(next) || trigger.contains(next))) return;
    window.setTimeout(() => {
      if (openMiniProfileState?.card !== card) return;
      const active = document.activeElement;
      if (active instanceof Node && (card.contains(active) || trigger.contains(active))) return;
      closeMiniProfile();
    }, 0);
  });
}

function makeMessageMenu(message: Message): HTMLElement {
  const menu = h('div', 'message-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const info = h('button', 'message-menu-item', 'Info') as HTMLButtonElement;
  info.type = 'button';
  info.setAttribute('role', 'menuitem');
  info.addEventListener('click', (event) => {
    event.stopPropagation();
    closeMessageMenu();
    void openReadBy(message);
  });
  menu.append(info);
  return menu;
}

function makeMessageMoreButton(menu: HTMLElement): HTMLButtonElement {
  const more = h('button', 'message-action message-more', '⋯') as HTMLButtonElement;
  more.type = 'button';
  more.title = 'More options';
  more.setAttribute('aria-label', 'More options');
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.addEventListener('click', (event) => {
    event.stopPropagation();
    const opening = menu.hidden;
    closeMessageMenu();
    if (!opening) return;
    menu.hidden = false;
    openMessageMenu = menu;
    more.setAttribute('aria-expanded', 'true');
  });
  return more;
}

const MESSAGE_GROUP_CLASSES = [
  'message-group-start',
  'message-group-continuation',
  'message-group-end',
] as const;

/**
 * Put one message into its visual position within a same-author run. The body stays
 * aligned with the group heading; only the repeated avatar and heading disappear.
 */
function setMessageGroupPosition(element: HTMLElement, position: MessageGroupPosition): void {
  element.classList.remove(...MESSAGE_GROUP_CLASSES);
  if (position === 'start') element.classList.add('message-group-start');
  if (position === 'middle' || position === 'end') {
    element.classList.add('message-group-continuation');
  }
  if (position === 'end') element.classList.add('message-group-end');
  // A hidden username button must not remain a tab stop for keyboard users.
  const username = element.querySelector<HTMLButtonElement>('.message-username');
  if (username) {
    if (position === 'middle' || position === 'end') username.tabIndex = -1;
    else username.removeAttribute('tabindex');
  }
}

function syncMessageGrouping(): void {
  const positions = messageGroupPositions(state.messages);
  const byId = new Map<string, MessageGroupPosition>();
  state.messages.forEach((message, index) => {
    byId.set(message.id, positions[index] ?? 'single');
  });
  for (const element of messageList.querySelectorAll<HTMLElement>('.message')) {
    const position = element.dataset.messageId ? byId.get(element.dataset.messageId) : undefined;
    if (position) setMessageGroupPosition(element, position);
  }
}

function makeMessageElement(message: Message): HTMLDivElement {
  const element = h('div', 'message');
  element.dataset.messageId = message.id;
  if (state.user?.id === message.author.id) element.classList.add('message-own');

  const displayName = message.alias?.trim() || message.author.displayName || message.author.username;
  // The avatar opens the same profile card as the username beside it. It is a button, but
  // it stays out of the tab order: the username is the keyboard entry point for the card,
  // and a second tab stop per author line would slow keyboard reading for no gain.
  const avatar = h('button', 'message-avatar');
  avatar.type = 'button';
  avatar.tabIndex = -1;
  avatar.title = `View ${displayName}'s profile`;
  avatar.setAttribute('aria-label', `View ${displayName}'s profile`);
  avatar.setAttribute('aria-haspopup', 'dialog');
  avatar.setAttribute('aria-expanded', 'false');
  if (message.avatarUrl) {
    renderAvatar(avatar, message.avatarUrl, displayName.slice(0, 1).toUpperCase(), userColor(message.author));
  } else {
    renderUserAvatar(avatar, message.author, displayName);
  }
  avatar.addEventListener('click', () => openMiniProfile(avatar, message.author));

  const title = h('div', 'message-title');
  const username = h('button', 'message-username', displayName);
  username.type = 'button';
  username.title = `View ${displayName}'s profile`;
  username.setAttribute('aria-haspopup', 'dialog');
  username.setAttribute('aria-expanded', 'false');
  username.addEventListener('click', () => openMiniProfile(username, message.author));
  title.append(username);
  if (message.author.role === 'admin') title.append(h('span', 'message-badge', 'Admin'));
  const time = h('time', 'message-time', formatTime(message.createdAt));
  time.dateTime = message.createdAt;
  title.append(time);
  if (message.editedAt) title.append(h('span', 'message-edited', '(edited)'));

  element.append(avatar, title);
  const attachments = message.attachments ?? (message.attachment ? [message.attachment] : []);
  for (const attachment of attachments) element.append(makeAttachmentElement(attachment));
  if (message.body !== attachments[0]?.filename) {
    element.append(renderMessageBody(message));
  }

  element.append(makeReadReceipt(message));

  const own = state.user?.id === message.author.id;
  const admin = state.user?.role === 'admin';
  const hasCaption = attachments.length > 0 && message.body !== attachments[0]?.filename;
  const detailed = state.detailedReadReceipts;
  if (own || admin || detailed) {
    const actions = h('div', 'message-actions');
    if (own && (attachments.length === 0 || hasCaption)) {
      const edit = h('button', 'message-action', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => startEdit(message, element));
      actions.append(edit);
    }
    if (attachments.length > 0 && hasCaption) {
      const allImages = attachments.every((attachment) => isPreviewableImage(attachment.mime));
      const label =
        attachments.length > 1
          ? allImages
            ? 'Remove images'
            : 'Remove attachments'
          : allImages
            ? 'Remove image'
            : 'Remove file';
      const detach = h('button', 'message-action', label);
      detach.type = 'button';
      detach.addEventListener('click', () => removeAttachment(message));
      actions.append(detach);
    }
    if (own || admin) {
      const remove = h('button', 'message-action danger', 'Delete');
      remove.type = 'button';
      remove.addEventListener('click', () => deleteMessage(message));
      actions.append(remove);
    }
    if (detailed) {
      const menu = makeMessageMenu(message);
      actions.append(makeMessageMoreButton(menu));
      element.append(menu);
    }
    element.append(actions);
    // Touch devices have no hover, so this affordance opens the same actions row.
    const touchMenu = h('button', 'message-touch-menu', '⋯') as HTMLButtonElement;
    touchMenu.type = 'button';
    touchMenu.title = 'Message actions';
    touchMenu.setAttribute('aria-label', 'Message actions');
    touchMenu.setAttribute('aria-expanded', 'false');
    touchMenu.addEventListener('click', (event) => {
      event.stopPropagation();
      const opening = !element.classList.contains('actions-open');
      closeMessageActions();
      if (!opening) return;
      element.classList.add('actions-open');
      touchMenu.setAttribute('aria-expanded', 'true');
    });
    element.append(touchMenu);
  }
  return element;
}

/**
 * Lazy image attachments have no height until the browser decodes them. Scrolling to
 * the bottom once during the first frame therefore lands on the collapsed list; each
 * later decode grows the content above the viewport and leaves the reader on older
 * messages. Keep the list pinned to the newest message while the reader is at the
 * bottom, and let a deliberate scroll away release the pin.
 */
let followLatest = false;

function isNearBottom(): boolean {
  return messagesScroll.scrollHeight - messagesScroll.scrollTop - messagesScroll.clientHeight < 80;
}

function scrollToBottom(): void {
  followLatest = true;
  messagesScroll.scrollTop = messagesScroll.scrollHeight;
}

const messageListResizeObserver = new ResizeObserver(() => {
  if (followLatest) scrollToBottom();
});
messageListResizeObserver.observe(messageList);

function makeLoadOlderButton(): HTMLButtonElement {
  const button = h('button', 'load-older', state.loadingOlder ? 'Loading…' : 'Load older messages');
  button.type = 'button';
  button.disabled = state.loadingOlder;
  button.addEventListener('click', () => void loadOlder());
  return button;
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(new Date(iso));
}

function makeDmIntro(room: Room): HTMLElement {
  const intro = h('div', 'dm-intro');
  const avatar = h('div', 'dm-intro-avatar');
  if (room.otherUser) {
    renderUserAvatar(avatar, room.otherUser);
  } else {
    avatar.textContent = room.displayName.slice(0, 1).toUpperCase();
  }
  intro.append(
    avatar,
    h('h2', 'dm-intro-title', 'You have joined a new direct message with'),
    h('span', 'dm-intro-target', room.otherUser?.displayName ?? room.displayName),
  );
  return intro;
}

function makeDateSeparator(iso: string): HTMLElement {
  const separator = h('div', 'date-separator');
  separator.append(h('span', 'date-separator-label', formatDate(iso)));
  return separator;
}

function isUnreadForViewer(message: Message, room: Room): boolean {
  if (!state.user?.id || message.author.id === state.user.id) return false;
  return !room.lastReadAt || message.createdAt > room.lastReadAt;
}

function makeUnreadDivider(): HTMLElement {
  const divider = h('div', 'unread-divider');
  divider.append(h('span', 'unread-divider-label', 'New messages'));
  return divider;
}

function syncUnreadDivider(): void {
  const room = state.room;
  if (!room) return;
  const existing = messageList.querySelector<HTMLElement>('.unread-divider');
  const first = state.messages.find((message) => isUnreadForViewer(message, room));
  if (!first) {
    existing?.remove();
    return;
  }
  let target: HTMLElement | undefined;
  for (const element of messageList.querySelectorAll<HTMLElement>('.message')) {
    if (element.dataset.messageId === first.id) {
      target = element;
      break;
    }
  }
  if (!target) {
    existing?.remove();
    return;
  }
  if (existing && existing.nextElementSibling === target) return;
  existing?.remove();
  messageList.insertBefore(makeUnreadDivider(), target);
}

function renderMessages(): void {
  closeMessageMenu();
  closeMiniProfile();
  messageList.replaceChildren();
  if (state.hasMore) messageList.append(makeLoadOlderButton());
  if (state.room?.kind === 'dm') messageList.append(makeDmIntro(state.room));
  if (state.messages.length === 0) {
    messageList.append(h('div', 'empty-room', 'No messages yet.'));
  } else {
    let day = '';
    let dividerPlaced = false;
    for (const message of state.messages) {
      const nextDay = new Date(message.createdAt).toDateString();
      if (nextDay !== day) {
        messageList.append(makeDateSeparator(message.createdAt));
        day = nextDay;
      }
      if (!dividerPlaced && state.room && isUnreadForViewer(message, state.room)) {
        messageList.append(makeUnreadDivider());
        dividerPlaced = true;
      }
      messageList.append(makeMessageElement(message));
    }
  }
  syncMessageGrouping();
  renderUploadDraft();
}

async function loadOlder(): Promise<void> {
  const room = state.room;
  const anchor = state.messages[0]?.id;
  if (!room || !anchor || !state.hasMore || state.loadingOlder) return;
  state.loadingOlder = true;
  renderMessages();
  const previousHeight = messagesScroll.scrollHeight;
  const previousTop = messagesScroll.scrollTop;
  try {
    const response = await api<{ messages: Message[]; hasMore: boolean }>(
      `/api/rooms/${encodeURIComponent(room.id)}/messages?limit=50&before=${encodeURIComponent(anchor)}`,
    );
    if (state.room?.id !== room.id) return;
    if (response.messages.length === 0) {
      state.hasMore = false;
    } else {
      state.messages = [...response.messages, ...state.messages];
      state.hasMore = response.hasMore;
    }
    state.loadingOlder = false;
    renderMessages();
    const addedHeight = messagesScroll.scrollHeight - previousHeight;
    messagesScroll.scrollTop = previousTop + addedHeight;
  } catch (error) {
    state.loadingOlder = false;
    renderMessages();
    handleApiError(error, 'could not load older messages');
  }
}

function unreadGuardAllows(room: Room): boolean {
  const unreadLoaded = state.messages.filter((message) =>
    isUnreadForViewer(message, room),
  ).length;
  if (room.unreadCount > unreadLoaded) return false;
  const divider = messageList.querySelector<HTMLElement>('.unread-divider');
  if (divider) {
    const viewportTop = messagesScroll.getBoundingClientRect().top;
    if (divider.getBoundingClientRect().top < viewportTop) return false;
  }
  return true;
}

function canMarkRoomRead(roomId: string, force = false): boolean {
  const room = state.rooms.find((entry) => entry.id === roomId);
  if (!room || room.unreadCount === 0) return false;
  if (state.room?.id !== roomId) return false;
  if (document.visibilityState !== 'visible') return false;
  if (!document.hasFocus()) return false;
  const own = ownUserState();
  if (!own || own.status !== 'online') return false;
  return force || unreadGuardAllows(room);
}

async function jumpToFirstUnread(): Promise<void> {
  if (!state.room) return;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const unreadLoaded = state.messages.filter((message) =>
      isUnreadForViewer(message, state.room!),
    ).length;
    if ((state.room.unreadCount ?? 0) <= unreadLoaded || !state.hasMore) break;
    await loadOlder();
  }
  messageList.querySelector<HTMLElement>('.unread-divider')?.scrollIntoView({ block: 'start' });
}

async function markRoomRead(roomId: string, force = false): Promise<void> {
  const room = state.rooms.find((entry) => entry.id === roomId);
  if (!room || room.unreadCount === 0) return;
  if (!canMarkRoomRead(roomId, force)) return;
  room.unreadCount = 0;
  room.mentionCount = 0;
  renderRooms();
  try {
    const response = await api<{
      unreadCount: number;
      notificationUnread: number;
      lastReadAt?: string;
    }>(`/api/rooms/${encodeURIComponent(roomId)}/read`, { method: 'POST' });
    room.lastReadAt = response.lastReadAt ?? new Date().toISOString();
    if (state.room?.id === roomId) syncUnreadDivider();
  } catch {
    // A failed read marker is corrected by the next room-list fetch.
  }
}

function appendMessage(message: Message): void {
  const room = state.rooms.find((entry) => entry.id === message.roomId);
  if (room) {
    room.lastMessageAt = message.createdAt;
    room.lastMessagePreview = messagePreviewText(message);
    room.lastMessageAuthor =
      message.alias?.trim() || message.author.displayName || message.author.username;
  }
  const ownMessage = message.author.id === state.user?.id;

  if (room && ownMessage) {
    // The server advances the sender's marker with the insert, so the client clears
    // the room's own unread state in the same step instead of waiting for a refetch.
    room.lastReadAt = message.createdAt;
    room.unreadCount = 0;
    room.mentionCount = 0;
    renderRooms();
  }

  if (state.room?.id !== message.roomId) {
    if (room && !ownMessage) {
      room.unreadCount += 1;
      if (message.mentions.some((mention) => mention.id === state.user?.id)) {
        room.mentionCount += 1;
      }
      renderRooms();
    }
    return;
  }

  if (state.messages.some((existing) => existing.id === message.id)) return;
  const shouldScroll = isNearBottom();
  state.messages.push(message);
  liveMessageFrames.set(message.id, ++liveMessageFrame);
  const empty = messageList.querySelector('.empty-room');
  if (empty) empty.remove();
  messageList.append(makeMessageElement(message));
  syncMessageGrouping();
  if (shouldScroll) scrollToBottom();
  if (ownMessage) {
    syncUnreadDivider();
    return;
  }
  if (room) {
    room.unreadCount += 1;
    if (message.mentions.some((mention) => mention.id === state.user?.id)) {
      room.mentionCount += 1;
    }
    renderRooms();
  }
  syncUnreadDivider();
  if (canMarkRoomRead(message.roomId)) void markRoomRead(message.roomId);
}

function subscribeToRoom(room: Room): void {
  if (state.socket?.readyState === WebSocket.OPEN) {
    state.socket.send(JSON.stringify({ type: 'subscribe', roomId: room.id }));
  }
}

/* -------------------------------------------------------------- typing line */

/** How often a composer in use re-arms the server's 15 s typing lease. */
const TYPING_REFRESH_MS = 5_000;
/** How long a silence clears the line, matching the composer's own pause. */
const TYPING_IDLE_MS = 5_000;

function sendTypingFrame(roomId: string, active: boolean): void {
  const socket = state.socket;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: 'typing', roomId, active }));
}

/** Stop the current composer's lease, if it has one. Safe when it has none. */
function stopTyping(): void {
  if (state.typingIdleTimer !== undefined) {
    window.clearTimeout(state.typingIdleTimer);
    state.typingIdleTimer = undefined;
  }
  const roomId = state.typingSentRoomId;
  state.typingSentRoomId = undefined;
  state.typingLastSentAt = 0;
  if (roomId) sendTypingFrame(roomId, false);
}

/**
 * Tell the room this person started typing, at most once every 5 s, and let a 5 s
 * silence clear it. The server keeps the lease at 15 s, so a dropped stop frame does
 * not leave the line stuck either.
 */
function noteComposerTyping(): void {
  const room = state.room;
  if (!room) return;
  if (!composerInput.value.trim()) {
    stopTyping();
    return;
  }
  const now = Date.now();
  if (state.typingSentRoomId !== room.id) {
    stopTyping();
    state.typingSentRoomId = room.id;
    state.typingLastSentAt = now;
    sendTypingFrame(room.id, true);
  } else if (now - state.typingLastSentAt >= TYPING_REFRESH_MS) {
    state.typingLastSentAt = now;
    sendTypingFrame(room.id, true);
  }
  if (state.typingIdleTimer !== undefined) window.clearTimeout(state.typingIdleTimer);
  state.typingIdleTimer = window.setTimeout(() => {
    state.typingIdleTimer = undefined;
    if (state.typingSentRoomId !== room.id) return;
    state.typingSentRoomId = undefined;
    state.typingLastSentAt = 0;
    sendTypingFrame(room.id, false);
  }, TYPING_IDLE_MS);
}

/**
 * Paint the line above the composer from the latest server snapshot. The measured line
 * is a 12 px grey sentence with the username in bold and an animated ellipsis; the CSS
 * carries those numbers.
 */
function renderTypingIndicator(): void {
  const users = state.room ? state.typingByRoom.get(state.room.id) ?? [] : [];
  const names = typingNames(users, state.user?.username);
  if (names.length === 0) {
    typingIndicator.hidden = true;
    typingIndicator.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  names.forEach((name, index) => {
    if (index > 0) fragment.append(document.createTextNode(', '));
    fragment.append(h('span', 'typing-indicator-user', name));
  });
  fragment.append(document.createTextNode(' is typing'));
  typingIndicator.replaceChildren(fragment);
  typingIndicator.hidden = false;
}

function applyTypingState(next: TypingState): void {
  if (next.users.length === 0) state.typingByRoom.delete(next.roomId);
  else state.typingByRoom.set(next.roomId, next.users);
  if (state.room?.id === next.roomId) renderTypingIndicator();
}

function subscribeToAllRooms(): void {
  for (const room of state.rooms) {
    if (isJoined(room)) subscribeToRoom(room);
  }
}

const MESSAGE_FOCUS_PAGE_LIMIT = 40;

/**
 * Reveal a message that search found, loading older pages until it is present or the
 * history is exhausted. The temporary highlight is removed after two seconds.
 */
async function focusMessageInView(messageId: string, roomId: string): Promise<void> {
  for (
    let page = 0;
    page < MESSAGE_FOCUS_PAGE_LIMIT &&
    state.room?.id === roomId &&
    state.hasMore &&
    !state.messages.some((message) => message.id === messageId);
    page += 1
  ) {
    const before = state.messages.length;
    await loadOlder();
    if (state.messages.length === before) break;
  }
  if (state.room?.id !== roomId) return;
  const element = messageList.querySelector<HTMLElement>(
    `.message[data-message-id="${CSS.escape(messageId)}"]`,
  );
  if (!element) {
    showToast('That message is no longer available.');
    return;
  }
  element.scrollIntoView({ block: 'center' });
  element.classList.add('message-highlight');
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
  window.setTimeout(() => element.classList.remove('message-highlight'), 2000);
}

async function selectRoom(room: Room, push: boolean): Promise<void> {
  const fromChats = isPhoneLayout() && state.apertureView === 'chats';
  closeImageViewer({ restoreFocus: false });
  clearRoomNotFound();
  // A search hit may ask for a specific message; capture it before the join/load awaits.
  const pendingFocus = state.pendingMessageFocus;
  state.pendingMessageFocus = undefined;
  hideImagePlayground();
  hideDirectory();
  hideCommunityGallery();
  closeMobileNav();
  // The composer's typing lease belongs to the room it was sent for, never to the next.
  stopTyping();
  let target = room;
  if (!isJoined(room) && room.kind === 'channel') {
    try {
      const joined = await api<{ room: Room }>(`/api/rooms/${encodeURIComponent(room.id)}/join`, {
        method: 'POST',
      });
      target = joined.room;
      const index = state.rooms.findIndex((entry) => entry.id === target.id);
      if (index >= 0) state.rooms[index] = target;
    } catch (error) {
      handleApiError(error, 'could not join this channel');
      return;
    }
  }
  state.pendingUpload = undefined;
  renderComposerAttachment();
  // An unsent draft belongs to the room it was typed for, like the pending upload
  // above; the room being left must not leak its half-typed message into the next.
  composerInput.value = '';
  updateMessageCounter(composerCounter, '');
  autosizeComposerInput();
  state.room = target;
  state.lastApertureRoomId = target.id;
  setApertureView('room');
  // Tell the server which room this page is actually looking at before the fetch starts;
  // the server must already know if the room is focused while a message arrives.
  reportViewing();
  liveMessageFrames.clear();
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  followLatest = false;
  mentionPeople = [];
  mentionPeopleRoom = undefined;
  mentionBusy = false;
  hideMentionMenu();
  closeEmojiPicker();
  updateHeader(target);
  renderRooms();
  renderTypingIndicator();
  const path = roomPath(target);
  if (push) {
    history.pushState(
      { room: target.id, ...(fromChats ? { apertureFromChats: true } : {}) },
      '',
      path,
    );
  } else {
    const keepFromChats =
      (history.state as { apertureFromChats?: boolean } | null)?.apertureFromChats === true;
    history.replaceState(
      { room: target.id, ...(keepFromChats ? { apertureFromChats: true } : {}) },
      '',
      path,
    );
  }
  subscribeToRoom(target);
  messageList.replaceChildren(h('div', 'empty-room', 'Loading messages…'));
  const liveSequenceAtFetch = liveMessageFrame;
  try {
    const response = await api<{ messages: Message[]; hasMore: boolean }>(
      `/api/rooms/${encodeURIComponent(target.id)}/messages?limit=50`,
    );
    if (state.room?.id !== target.id) return;
    state.messages = mergeMessageHistory(response.messages, liveMessagesSince(liveSequenceAtFetch));
    state.hasMore = response.hasMore;
    renderMessages();
    if (pendingFocus && pendingFocus.roomId === target.id) {
      await focusMessageInView(pendingFocus.messageId, target.id);
      if (document.visibilityState === 'visible') void markRoomRead(target.id);
    } else {
      requestAnimationFrame(() => {
        scrollToBottom();
        if (document.visibilityState === 'visible') void markRoomRead(target.id);
      });
    }
  } catch (error) {
    handleApiError(error, 'could not load messages');
  }
}

let refreshingRooms = false;

function applyRoomUpdate(patch: RoomUpdate): void {
  let changed = false;
  for (const room of state.rooms) {
    if (room.id !== patch.id) continue;
    room.displayName = patch.displayName;
    room.topic = patch.topic;
    room.isPrivate = patch.isPrivate;
    room.iconUrl = patch.iconUrl;
    changed = true;
  }
  for (const channel of state.directoryChannels) {
    if (channel.id !== patch.id) continue;
    channel.displayName = patch.displayName;
    channel.topic = patch.topic;
    channel.isPrivate = patch.isPrivate;
    channel.iconUrl = patch.iconUrl;
    changed = true;
  }
  if (state.room?.id === patch.id) {
    state.room.displayName = patch.displayName;
    state.room.topic = patch.topic;
    state.room.isPrivate = patch.isPrivate;
    state.room.iconUrl = patch.iconUrl;
    updateHeader(state.room);
  }
  if (changed) renderRooms();
  if (changed && state.directoryOpen) renderDirectory();
}

async function refreshRoomsFromServer(): Promise<void> {
  if (refreshingRooms) return;
  refreshingRooms = true;
  try {
    const active = state.room?.id;
    await loadRooms();
    void loadDirectory().catch(() => {
      // The Directory surface reports its own load failure when it is opened.
    });
    if (!active) return;
    // A public channel row stays in the listing after leaving, but the viewer is no
    // longer joined: another tab must move away from it just as it does when a private
    // room disappears. Otherwise stale history would sit behind a closed composer.
    const activeRoom = state.rooms.find((room) => room.id === active);
    if (activeRoom && isJoined(activeRoom)) return;
    // A viewer on the Directory stays there; the rows already show which channels remain.
    if (state.directoryOpen) return;
    const next = state.rooms.find((room) => isJoined(room));
    if (next) {
      await selectRoom(next, true);
      return;
    }
    await openDirectory(false);
  } catch (error) {
    handleApiError(error, 'could not refresh the channel list');
  } finally {
    refreshingRooms = false;
  }
}

function applyReadPoint(roomId: string, readPoint: string | null): void {
  if (state.room?.id !== roomId) return;
  for (const message of state.messages) {
    const next = readPoint !== null && message.createdAt <= readPoint;
    if (message.readByEveryone === next) continue;
    message.readByEveryone = next;
    updateMessageReceiptElement(message.id, next);
  }
}

function applyDetailedReadReceipts(detailed: boolean): void {
  const changed = state.detailedReadReceipts !== detailed;
  state.detailedReadReceipts = detailed;
  state.adminDetailedReadReceipts = detailed;
  if (!adminChatSection.hidden) chatDetailedReadReceipts.checked = detailed;
  if (!detailed && !readByModal.hidden) closeModal(readByModal);
  if (changed) {
    closeMessageMenu();
    if (state.room) rerenderPreservingScroll();
  }
}

function applyMarkdownEnabled(enabled: boolean): void {
  const changed = state.markdownEnabled !== enabled;
  state.markdownEnabled = enabled;
  state.adminMarkdownEnabled = enabled;
  if (!adminChatSection.hidden) chatMarkdownEnabled.checked = enabled;
  if (changed && state.room) rerenderPreservingScroll();
}

function handleSocketMessage(payload: SocketEvent): void {
  if (payload.type === 'ready') {
    if (payload.user) {
      state.user = payload.user;
      updateUserPill(payload.user);
    }
    if (payload.states) mergeUserStates(payload.states);
    if (payload.detailedReadReceipts !== undefined) {
      applyDetailedReadReceipts(payload.detailedReadReceipts);
    }
    if (payload.markdownEnabled !== undefined) {
      applyMarkdownEnabled(payload.markdownEnabled);
    }
    return;
  }
  if (payload.type === 'read_point' && payload.roomId) {
    applyReadPoint(payload.roomId, payload.readPoint ?? null);
    return;
  }
  if (payload.type === 'read_receipts_changed') {
    applyDetailedReadReceipts(Boolean(payload.detailedReadReceipts));
    return;
  }
  if (payload.type === 'markdown_changed') {
    applyMarkdownEnabled(Boolean(payload.markdownEnabled));
    return;
  }
  if (payload.type === 'presence' && payload.state) {
    applyUserState(payload.state);
    return;
  }
  if (payload.type === 'typing' && payload.typing) {
    applyTypingState(payload.typing);
    return;
  }
  if (payload.type === 'subscribed' && payload.roomId) {
    state.subscribedRooms.add(payload.roomId);
    document.body.dataset.subscribed = [...state.subscribedRooms].join(',');
    return;
  }
  if (payload.type === 'message' && payload.message) {
    appendMessage(payload.message);
    if (
      payload.message.attachments.length > 0 &&
      !filesModal.hidden &&
      filesData?.room.id === payload.message.roomId
    ) {
      void loadFiles(payload.message.roomId);
    }
    return;
  }
  if (payload.type === 'message_updated' && payload.message) {
    updateMessageInState(payload.message);
    if (state.room?.id === payload.message.roomId) rerenderPreservingScroll();
    return;
  }
  if (payload.type === 'message_deleted' && payload.messageId) {
    const existed = state.messages.some((message) => message.id === payload.messageId);
    state.messages = state.messages.filter((message) => message.id !== payload.messageId);
    if (existed && state.room?.id === payload.roomId) rerenderPreservingScroll();
    return;
  }
  if (payload.type === 'messages_pruned' && payload.roomId) {
    if (state.room?.id === payload.roomId) void reloadActiveRoomMessages();
    if (!pruneModal.hidden && pruneData?.room.id === payload.roomId) schedulePrunePreview(0);
    if (!filesModal.hidden && filesData?.room.id === payload.roomId) void loadFiles(payload.roomId);
    return;
  }
  if (payload.type === 'files_changed' && payload.roomId) {
    if (!filesModal.hidden && filesData?.room.id === payload.roomId) {
      void loadFiles(payload.roomId);
    }
    return;
  }
  if (payload.type === 'room_updated' && payload.room) {
    applyRoomUpdate(payload.room);
    return;
  }
  if (payload.type === 'room_deleted' && payload.roomId) {
    state.subscribedRooms.delete(payload.roomId);
    state.typingByRoom.delete(payload.roomId);
    document.body.dataset.subscribed = [...state.subscribedRooms].join(',');
    state.rooms = state.rooms.filter((room) => room.id !== payload.roomId);
    renderRooms();
    void refreshRoomsFromServer();
    return;
  }
  if (payload.type === 'rooms_changed') {
    void refreshRoomsFromServer();
    if (!membersModal.hidden && state.room) void loadMembers(state.room.id);
    if (!addMembersModal.hidden) void loadAddMembers();
    return;
  }
  if (payload.type === 'notification' && payload.notification) {
    handleIncomingNotification(payload.notification);
    return;
  }
  if (payload.type === 'emoji_changed') {
    applyEmojiChange(payload);
    return;
  }
  if (payload.type === 'emoji_display_changed' && payload.emojiDisplay) {
    applyEmojiDisplay(payload.emojiDisplay);
    return;
  }
  if (payload.type === 'registrations_changed') {
    state.pendingRegistrations = payload.pendingRegistrations ?? 0;
    renderRegistrationBadges();
    if (!adminModal.hidden) void loadAdminRegistrations();
    return;
  }
  if (payload.type === 'community_gallery_changed') {
    void handleCommunityGalleryChanged(payload.communityGallery);
    return;
  }
  if (payload.type === 'update_available' && payload.updateVersion && payload.updateReleaseId) {
    // Reload so only a release with a signed upgrade path becomes installable.
    void loadAdminUpdates();
    return;
  }
  if (payload.type === 'user_deleted' && payload.userId) {
    forgetUser(payload.userId, payload.username ?? '');
    if (!membersModal.hidden && state.room) void loadMembers(state.room.id);
    if (!addMembersModal.hidden) void loadAddMembers();
  }
}

const ACTIVITY_HEARTBEAT_MS = 15_000;
let lastActivitySent = 0;

/**
 * Tells the server this is a real person, not just an open tab. Throttled so pointer
 * movement cannot flood the socket; the server turns five idle minutes into Away.
 */
function reportActivity(): void {
  const socket = state.socket;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const now = Date.now();
  if (now - lastActivitySent < ACTIVITY_HEARTBEAT_MS) return;
  lastActivitySent = now;
  socket.send(JSON.stringify({ type: 'activity' }));
}

/**
 * The room whose page is actually in front of the person: open here, tab visible, window
 * focused. This is deliberately independent of the presence dot: an idle account can be
 * Away while the page is still being looked at, and the chat must stay quiet either way.
 */
function activeViewingRoomId(): string | null {
  if (!state.room) return null;
  if (document.visibilityState !== 'visible') return null;
  if (!document.hasFocus()) return null;
  return state.room.id;
}

/**
 * Keep the server's per-socket view state current. One focused tab must silence every
 * other tab and window of the same account whenever a message lands in the room it has open.
 */
function reportViewing(): void {
  const socket = state.socket;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const roomId = activeViewingRoomId();
  if (state.viewingReportedRoomId === roomId) return;
  state.viewingReportedRoomId = roomId;
  document.body.dataset.viewing = roomId ?? '';
  socket.send(JSON.stringify({ type: 'viewing', roomId }));
}

type ConnectionPhase = 'connected' | 'waiting' | 'connecting';

interface ConnectionAttempt {
  socket: WebSocket;
  timeoutTimer: number;
  openedAt?: number;
}

/** How long a connection attempt may hang before it is abandoned. */
const CONNECTION_ATTEMPT_TIMEOUT_MS = 10_000;

const reconnectSchedule = new ReconnectSchedule();
let connectionRunning = false;
let connectionPhase: ConnectionPhase = 'connected';
let connectionLost = false;
let connectionAttempt: ConnectionAttempt | undefined;
let connectionRetryTimer: number | undefined;
let connectionFocusBeforeLoss: HTMLElement | undefined;

/**
 * The one renderer for the connection strip. Its state is changed only by the
 * controller below, so a late socket callback cannot leave the three phases disagreeing.
 */
function renderConnectionBanner(): void {
  connectionBanner.hidden = !connectionLost;
  if (!connectionLost) {
    connectionReconnect.textContent = 'Reconnect';
    connectionReconnect.removeAttribute('aria-disabled');
    connectionReconnect.removeAttribute('aria-busy');
    return;
  }
  const connecting = connectionPhase === 'connecting';
  connectionReconnect.textContent = connecting ? 'Reconnecting…' : 'Reconnect';
  connectionReconnect.setAttribute('aria-disabled', connecting ? 'true' : 'false');
  connectionReconnect.setAttribute('aria-busy', connecting ? 'true' : 'false');
}

function restoreConnectionFocus(): void {
  const target = connectionFocusBeforeLoss;
  connectionFocusBeforeLoss = undefined;
  if (
    target &&
    target.isConnected &&
    target.getClientRects().length > 0 &&
    !target.matches(':disabled') &&
    !target.closest('[inert]')
  ) {
    target.focus();
    return;
  }
  if (composerInput.getClientRects().length > 0) composerInput.focus();
}

function rememberConnectionFocus(): void {
  const active = document.activeElement;
  connectionFocusBeforeLoss =
    active instanceof HTMLElement && active !== document.body ? active : undefined;
}

function clearConnectionRetryTimer(): void {
  if (connectionRetryTimer === undefined) return;
  window.clearTimeout(connectionRetryTimer);
  connectionRetryTimer = undefined;
}

/** Forget the per-socket workspace state when that socket is no longer usable. */
function forgetSocket(socket: WebSocket): void {
  if (state.socket === socket) state.socket = undefined;
  delete document.body.dataset.socket;
  delete document.body.dataset.subscribed;
  state.subscribedRooms.clear();
  delete document.body.dataset.viewing;
  state.viewingReportedRoomId = undefined;
  // A snapshot from a connection that is gone cannot be trusted; the server will
  // re-publish after the next broker event or the reconnect.
  stopTyping();
  state.typingByRoom.clear();
  renderTypingIndicator();
}

function scheduleReconnect(): void {
  if (!connectionRunning || connectionAttempt || connectionRetryTimer !== undefined) return;
  if (!connectionLost) rememberConnectionFocus();
  connectionLost = true;
  connectionPhase = 'waiting';
  renderConnectionBanner();
  const delay = reconnectSchedule.nextDelay();
  connectionRetryTimer = window.setTimeout(() => {
    connectionRetryTimer = undefined;
    if (!connectionRunning || connectionAttempt) return;
    openConnectionAttempt();
  }, delay);
}

/** Abandon a handshake that has neither opened nor failed within its allowance. */
function abandonConnectionAttempt(attempt: ConnectionAttempt): void {
  if (connectionAttempt !== attempt || !connectionRunning) return;
  connectionAttempt = undefined;
  window.clearTimeout(attempt.timeoutTimer);
  try {
    attempt.socket.close();
  } catch {
    // The socket is already unusable; its late callbacks are ignored by identity.
  }
  scheduleReconnect();
}

function openConnectionAttempt(): void {
  if (!connectionRunning || connectionAttempt) return;
  clearConnectionRetryTimer();
  connectionPhase = 'connecting';
  renderConnectionBanner();

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket: WebSocket;
  try {
    socket = new WebSocket(`${protocol}//${location.host}/ws`);
  } catch {
    scheduleReconnect();
    return;
  }
  const attempt: ConnectionAttempt = { socket, timeoutTimer: 0 };
  connectionAttempt = attempt;
  attempt.timeoutTimer = window.setTimeout(
    () => abandonConnectionAttempt(attempt),
    CONNECTION_ATTEMPT_TIMEOUT_MS,
  );

  socket.addEventListener('open', () => {
    if (connectionAttempt !== attempt || !connectionRunning) {
      socket.close();
      return;
    }
    window.clearTimeout(attempt.timeoutTimer);
    attempt.openedAt = Date.now();
    state.socket = socket;
    const restoreFocus = connectionLost && connectionBanner.contains(document.activeElement);
    connectionLost = false;
    connectionPhase = 'connected';
    connectionFocusBeforeLoss = undefined;
    renderConnectionBanner();
    if (restoreFocus) restoreConnectionFocus();
    // The server stamps this connection now; let the first real interaction refresh it.
    lastActivitySent = 0;
    state.viewingReportedRoomId = undefined;
    document.body.dataset.socket = 'open';
    subscribeToAllRooms();
    if (state.room) subscribeToRoom(state.room);
    reportViewing();
    // A new socket can open after messages were sent while no socket was subscribed
    // (initial boot, mobile suspend, network loss). Subscriptions only carry future
    // frames, so reconcile the room list and the open room from the server as well.
    void catchUpWorkspace();
    // A missed gallery frame can only delay a hint; the server is always the source of
    // current availability, permissions and the listing after a reconnect.
    void refreshCommunityGalleryStatus().then((status) => {
      if (state.communityGalleryOpen && status) {
        void loadCommunityGalleryListing({
          sort: state.communityGallerySort,
          merge: true,
          silent: true,
        });
      }
    });
  });
  socket.addEventListener('message', (event) => {
    if (connectionAttempt !== attempt || state.socket !== socket) return;
    try {
      handleSocketMessage(JSON.parse(String(event.data)) as SocketEvent);
    } catch {
      // Ignore malformed frames.
    }
  });
  socket.addEventListener('close', (event) => {
    if (connectionAttempt !== attempt || !connectionRunning) return;
    connectionAttempt = undefined;
    window.clearTimeout(attempt.timeoutTimer);
    const openedAt = attempt.openedAt;
    if (openedAt !== undefined) {
      forgetSocket(socket);
      reconnectSchedule.connectionEnded(Date.now() - openedAt);
    }
    if (event.code === 4004) {
      // The installation is entering maintenance for an update. This request will
      // receive the maintenance page until the gate opens again.
      stopConnection();
      window.location.reload();
      return;
    }
    if (event.code === 4003) {
      stopConnection();
      showLogin('Your account was deleted by an administrator.');
      return;
    }
    if (event.code === 4001 || event.code === 4002) {
      stopConnection();
      showLogin(
        event.reason
          ? `Your session ended (${event.reason}). Sign in again.`
          : 'Your session ended. Sign in again.',
      );
      return;
    }
    scheduleReconnect();
  });
  socket.addEventListener('error', () => socket.close());
}

/** Start a session's first connection without calling the initial handshake an outage. */
function beginConnection(): void {
  stopConnection();
  connectionRunning = true;
  reconnectSchedule.reset();
  connectionFocusBeforeLoss = undefined;
  openConnectionAttempt();
}

/**
 * Reconnect now instead of waiting for the timer. This attempt still consumes the next
 * backoff step, so the automatic retry after it fails remains on the exponential scale.
 */
function reconnectNow(): void {
  if (!connectionRunning || connectionAttempt || connectionPhase !== 'waiting') return;
  openConnectionAttempt();
}

function stopConnection(): void {
  connectionRunning = false;
  clearConnectionRetryTimer();
  const attempt = connectionAttempt;
  connectionAttempt = undefined;
  if (attempt) {
    window.clearTimeout(attempt.timeoutTimer);
    if (attempt.openedAt !== undefined) forgetSocket(attempt.socket);
    try {
      attempt.socket.close();
    } catch {
      // Already closed or unusable.
    }
  }
  connectionPhase = 'connected';
  connectionLost = false;
  connectionFocusBeforeLoss = undefined;
  renderConnectionBanner();
}

connectionReconnect.addEventListener('click', () => {
  if (connectionReconnect.getAttribute('aria-disabled') === 'true') return;
  reconnectNow();
});

// The browser's online flag is a prompt to try now, not proof that the server is back.
window.addEventListener('online', () => {
  if (!connectionRunning || !connectionLost || connectionPhase !== 'waiting') return;
  reconnectNow();
});

async function loadRooms(): Promise<void> {
  const response = await api<{ rooms: Room[] }>('/api/rooms');
  state.rooms = response.rooms;
  if (state.room) {
    const currentId = state.room.id;
    state.room =
      state.rooms.find((room) => room.id === currentId && isJoined(room)) ??
      state.rooms.find((room) => isJoined(room));
    if (state.room) updateHeader(state.room);
  }
  renderRooms();
  reportViewing();
  if (state.room) syncUnreadDivider();
  if (state.socket?.readyState === WebSocket.OPEN) subscribeToAllRooms();
}

async function startApp(
  user: PublicUser,
  states: UserState[] = [],
  security?: AccountSecurity,
  settings?: Partial<ClientSettings>,
  pendingRegistrations?: number,
): Promise<void> {
  stopConditionalPasskey();
  // Capture the invite token before selectRoom replaces the path with /channel/….
  const inviteTokenAtStart = inviteTokenFromPath();
  // A sign-in may reuse the document of the account that signed out. Clear its rendered
  // workspace before anything is revealed, including behind the forced-password modal.
  resetWorkspaceClient();
  resetImagePlaygroundClient();
  resetCommunityGalleryClient();
  state.stopping = false;
  state.directoryOpen = false;
  directoryPane.hidden = true;
  roomHeader.hidden = false;
  if (settings?.detailedReadReceipts !== undefined) {
    state.detailedReadReceipts = settings.detailedReadReceipts;
  }
  if (settings?.markdownEnabled !== undefined) {
    state.markdownEnabled = settings.markdownEnabled;
  }
  state.user = user;
  state.userStates.clear();
  for (const userState of states) state.userStates.set(userState.userId, userState);
  if (security) applyAccountSecurity(security);
  loginView.hidden = true;
  appView.hidden = false;
  document.body.classList.add('app-open');
  if (pendingRegistrations !== undefined) {
    state.pendingRegistrations = pendingRegistrations;
    renderRegistrationBadges();
  }
  updateUserPill(user);

  // An administrator-set password blocks the workspace: the server refuses every other
  // API route, so do not attempt to load rooms or open a socket before it is replaced.
  if (security?.mustChangePassword) {
    showForcedPasswordChange();
    return;
  }

  loadStoredEmojiRecent();
  try {
    await loadRooms();
    await loadMediaSettings();
  } catch (error) {
    handleApiError(error, 'could not load rooms');
    return;
  }

  // The emoji catalog is a presentation layer: a failure must not stop the workspace
  // opening. Shortcodes then stay literal text until the next sign-in.
  await loadEmojiLibrary().catch(() => {
    showToast('The emoji catalog could not be loaded; shortcodes will show as text.');
  });

  // Notifications are a convenience on top of the workspace: a failure here must not stop
  // the app opening. The modal refetches whenever it is opened anyway.
  void loadNotifications().catch(() => {
    // Keep the built-in defaults; the server enforces its own settings regardless.
  });

  // The Directory globe's hint is per account and independent of the room list. A failure
  // here must not stop the workspace opening; the hint simply stays dark until the next
  // Directory read.
  await loadDirectory().catch(() => {
    // Keep the empty hint; opening the Directory reports its own failure.
  });

  // The Community Gallery icon and hint are per account too. The page repeats the check
  // with its own loading/error/unavailable states, so a failure here must not block boot.
  await refreshCommunityGalleryStatus();

  const routeRoom = roomFromPath();
  if (isRoomRoute() && !routeRoom) {
    showRoomNotFound();
    beginConnection();
    return;
  }
  if (routeRoom) {
    // An explicit channel or direct-message URL wins over the default landing.
    await selectRoom(routeRoom, false);
  } else if (location.pathname === '/community-gallery') {
    await openCommunityGallery(false);
  } else if (location.pathname === '/image-playground') {
    await openImagePlayground(false);
  } else if (location.pathname === '/directory') {
    await openDirectory(false);
  } else {
    if (isPhoneLayout()) {
      // The phone opens on the Chats list; a room is a deliberate choice or a deep link.
      showApertureChatsList({
        history: location.pathname === '/login' ? 'replace' : 'none',
      });
    } else {
      // A brand-new account has no memberships, so it lands on the Directory. Otherwise
      // an unread DM is the exception; the first favorite/joined sidebar row is the norm.
      const landing = landingRoom(state.rooms);
      if (landing) await selectRoom(landing, false);
      else await openDirectory(false);
    }
  }
  beginConnection();
  if (state.user?.role === 'admin') void loadAdminUpdates();
  if (inviteTokenAtStart) {
    void openInviteFromLink(inviteTokenAtStart);
  } else if (state.room && !isPhoneLayout()) {
    composerInput.focus();
  }
}

async function loadMediaSettings(): Promise<void> {
  try {
    const payload = await api<{ settings: ChatMediaSettings; maxUploadBytes: number }>('/api/chat/media');
    state.media = payload.settings;
  } catch {
    // Keep the defaults; the upload endpoint still enforces the server's settings.
  }
  const accepts: string[] = [];
  if (state.media.allowImages) accepts.push('image/*');
  if (state.media.allowVideo) accepts.push('video/*');
  if (state.media.allowText) {
    accepts.push('text/*', '.txt', '.md', '.json', '.csv', '.log', '.xml', '.yaml', '.yml');
  }
  composerFile.accept = accepts.join(',');
}

function isRoomRoute(): boolean {
  return location.pathname.startsWith('/channel/') || location.pathname.startsWith('/direct/');
}

function clearRoomNotFound(): void {
  roomNotFound.hidden = true;
  roomHeader.hidden = false;
  messagesScroll.hidden = false;
  composer.hidden = false;
  roomAvatar.hidden = false;
  roomHash.hidden = false;
  starButton.hidden = false;
  headerActions.hidden = false;
}

function showRoomNotFound(): void {
  closeImageViewer({ restoreFocus: false });
  hideImagePlayground();
  hideDirectory();
  hideCommunityGallery();
  closeMobileNav();
  stopTyping();
  state.room = undefined;
  setApertureView('room');
  reportViewing();
  state.messages = [];
  state.hasMore = false;
  state.loadingOlder = false;
  roomTitle.textContent = 'Page not found';
  roomAvatar.hidden = true;
  roomHash.hidden = true;
  starButton.hidden = true;
  headerActions.hidden = true;
  messagesScroll.hidden = true;
  unreadBar.hidden = true;
  composer.hidden = true;
  roomNotFoundPath.textContent = location.pathname;
  roomNotFound.hidden = false;
  renderRooms();
  document.title = 'Page not found · Inumio';
}

function roomFromPath(): Room | undefined {
  const direct = /^\/direct\/([^/]+)\/?$/.exec(location.pathname);
  if (direct) {
    let id: string;
    try {
      id = decodeURIComponent(direct[1] ?? '');
    } catch {
      return undefined;
    }
    return state.rooms.find((room) => room.id === id);
  }
  const channel = /^\/channel\/([^/]+)\/?$/.exec(location.pathname);
  if (!channel) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(channel[1] ?? '');
  } catch {
    return undefined;
  }
  const wanted = name.toLowerCase();
  return state.rooms.find(
    (room) => room.name.toLowerCase() === wanted || room.displayName.toLowerCase() === wanted,
  );
}

/* ----------------------------------------------------- room info: AI settings */

type RoomAiEnabledChoice = 'default' | 'yes' | 'no';
type RoomAiGatingChoice = 'gated' | 'gateless';

function radioValue<T extends string>(inputs: HTMLInputElement[], fallback: T): T {
  return (inputs.find((input) => input.checked)?.value as T | undefined) ?? fallback;
}

function checkRadio(inputs: HTMLInputElement[], value: string): void {
  for (const input of inputs) input.checked = input.value === value;
}

function roomAiEnabledChoice(): RoomAiEnabledChoice {
  return radioValue(roomAiEnabledInputs, 'default');
}

function roomAiGatingChoice(): RoomAiGatingChoice {
  return radioValue(roomAiGatingInputs, 'gated');
}

function effortLabel(effort: string): string {
  return effort === 'default' ? 'workspace' : effort;
}

function gatingLabel(gating: RoomAiGatingChoice): string {
  return gating === 'gateless' ? 'every message' : 'mentions only';
}

function renderRoomAiPeople(): void {
  const canEdit = roomAiData?.canEdit ?? false;
  const members = roomInfoData?.members ?? [];
  roomAiPeople.replaceChildren();
  if (members.length === 0) {
    roomAiPeople.append(
      h(
        'div',
        'room-ai-person-empty',
        canEdit ? 'No room members to choose from.' : 'Only the room creator or an admin can see and change this list.',
      ),
    );
    roomAiAllowedCount.textContent = '';
    return;
  }
  for (const user of members) {
    const label = h('label', 'room-ai-person');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = user.username;
    checkbox.checked = aiAllowedDraft.has(user.username.toLowerCase());
    checkbox.disabled = !canEdit || roomAiEnabledChoice() === 'default';
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) aiAllowedDraft.add(user.username.toLowerCase());
      else aiAllowedDraft.delete(user.username.toLowerCase());
      updateRoomAiAllowedCount();
      roomAiAdvancedNote.textContent = roomAiAdvancedSummary();
    });
    // Text-only rows: a member avatar must never enter this allowlist (K7).
    const main = h('span', 'room-ai-person-main');
    main.append(
      h('span', 'room-ai-person-name', user.displayName),
      h('span', 'room-ai-person-username', `@${user.username}`),
    );
    label.append(checkbox, main);
    roomAiPeople.append(label);
  }
  updateRoomAiAllowedCount();
}

function updateRoomAiAllowedCount(): void {
  const total = roomInfoData?.members.length ?? 0;
  if (total === 0) {
    roomAiAllowedCount.textContent = aiAllowedDraft.size === 0 ? 'Everyone' : `${aiAllowedDraft.size} selected`;
    return;
  }
  roomAiAllowedCount.textContent =
    aiAllowedDraft.size === 0 ? 'Everyone' : `${aiAllowedDraft.size} of ${total} selected`;
}

function roomAiAdvancedSummary(): string {
  if (!roomAiData) return '';
  const count = aiAllowedDraft.size;
  const allowed = count === 0 ? 'Everyone can prompt' : `${count} allowlisted`;
  const temp = roomAiTemp.value.trim() === '' ? 'workspace temperature' : `temperature ${roomAiTemp.value.trim()}`;
  return `${allowed} · ${effortLabel(roomAiEffort.value)} effort · ${temp}`;
}

function updateRoomAiControls(): void {
  const payload = roomAiData;
  if (!payload) return;
  const canEdit = payload.canEdit;
  const choice = roomAiEnabledChoice();
  const usesDefault = choice === 'default';
  for (const input of roomAiEnabledInputs) input.disabled = !canEdit;
  for (const input of roomAiGatingInputs) input.disabled = !canEdit || usesDefault;
  roomAiEffort.disabled = !canEdit || usesDefault;
  roomAiTemp.disabled = !canEdit || usesDefault;
  for (const checkbox of roomAiPeople.querySelectorAll<HTMLInputElement>('input')) {
    checkbox.disabled = !canEdit || usesDefault;
  }
  roomAiReset.disabled = !canEdit;

  if (!canEdit) {
    roomAiEnabledHelp.textContent = 'Only the room creator or an admin can change these settings.';
    roomAiGatingHelp.textContent = 'A mention still answers unless the room is switched off.';
  } else if (choice === 'default') {
    roomAiEnabledHelp.textContent =
      'Follows the workspace default. Saving with Default clears this room’s overrides.';
    roomAiGatingHelp.textContent = 'Pick On or Off to give this room its own gating and advanced settings.';
  } else if (choice === 'yes') {
    roomAiEnabledHelp.textContent = 'Answers here even when the workspace default is off.';
    roomAiGatingHelp.textContent = 'Choose how eager the bot should be in this room.';
  } else {
    roomAiEnabledHelp.textContent = 'Off is absolute: not a mention and not /ai ask will answer here.';
    roomAiGatingHelp.textContent = 'Gating and advanced settings are kept for when the room is switched back on.';
  }
  roomAiAdvancedNote.textContent = roomAiAdvancedSummary();

  if (choice === 'default') {
    roomAiState.textContent = 'Default';
    roomAiState.className = 'room-ai-state default';
    roomAiSummary.textContent =
      `No settings of its own, so this room follows the workspace default ` +
      `(${payload.defaults.enabled ? 'on' : 'off'}, ${gatingLabel(payload.defaults.gating)}). ` +
      'A mention or the bot’s name still answers.';
  } else if (choice === 'yes') {
    roomAiState.textContent = 'On';
    roomAiState.className = 'room-ai-state on';
    roomAiSummary.textContent = `Answers ${gatingLabel(roomAiGatingChoice())} in this room.`;
  } else {
    roomAiState.textContent = 'Off';
    roomAiState.className = 'room-ai-state off';
    roomAiSummary.textContent = 'Switched off: nothing answers here, not even a mention.';
  }
}

function renderRoomAi(): void {
  const payload = roomAiData;
  const room = roomInfoData?.room;
  if (!payload || !room || room.kind === 'dm') {
    roomAiSection.hidden = true;
    return;
  }
  roomAiSection.hidden = false;
  roomAiMentionHandle.textContent = `@${payload.agent.username}`;
  roomAiMentionName.textContent = `${payload.agent.displayName},`;
  const current = payload.state;
  checkRadio(roomAiEnabledInputs, current.declared ? (current.enabled ? 'yes' : 'no') : 'default');
  checkRadio(roomAiGatingInputs, current.gating);
  roomAiEffort.value = current.effort;
  roomAiTemp.value = current.temp === null ? '' : String(current.temp);
  // Keep only names that are still room members: the server refuses a name it cannot find in
  // the room, and a stale entry must not make an otherwise valid save fail.
  const memberNames = new Set((roomInfoData?.members ?? []).map((member) => member.username.toLowerCase()));
  aiAllowedDraft = new Set(
    current.allowed
      .map((name) => name.toLowerCase())
      .filter((name) => memberNames.size === 0 || memberNames.has(name)),
  );

  roomAiPermission.textContent = payload.canEdit
    ? ''
    : 'Only the room creator or an admin can change these settings.';
  renderRoomAiPeople();
  updateRoomAiControls();
}

async function saveRoomAi(room: Room): Promise<void> {
  const payload = roomAiData;
  if (!payload?.canEdit) return;
  const choice = roomAiEnabledChoice();
  if (choice === 'default') {
    const response = await api<RoomAiPayload>(`/api/rooms/${encodeURIComponent(room.id)}/ai`, {
      method: 'DELETE',
    });
    roomAiData = { ...response, canEdit: true };
    return;
  }
  let temp: number | null = null;
  const rawTemp = roomAiTemp.value.trim();
  if (rawTemp !== '') {
    temp = Number(rawTemp);
    if (!Number.isFinite(temp) || temp < 0 || temp > 2) {
      throw new Error('Temperature must be between 0 and 2, or empty for the workspace default.');
    }
  }
  const response = await api<RoomAiPayload>(`/api/rooms/${encodeURIComponent(room.id)}/ai`, {
    method: 'PATCH',
    body: JSON.stringify({
      enabled: choice === 'yes',
      gating: roomAiGatingChoice(),
      allowed: [...aiAllowedDraft],
      effort: roomAiEffort.value,
      temp,
    }),
  });
  roomAiData = { ...response, canEdit: true };
}

async function resetRoomAi(): Promise<void> {
  const room = roomInfoData?.room;
  if (!room || !roomAiData?.canEdit) return;
  roomAiReset.disabled = true;
  try {
    const response = await api<RoomAiPayload>(`/api/rooms/${encodeURIComponent(room.id)}/ai`, {
      method: 'DELETE',
    });
    roomAiData = { ...response, canEdit: true };
    renderRoomAi();
    showToast('Workspace defaults restored.');
  } catch (error) {
    handleApiError(error, 'could not reset this room’s AI settings');
  } finally {
    roomAiReset.disabled = false;
    updateRoomAiControls();
  }
}

/* -------------------------------------------------------------- room info */

function setRoomInfoStatus(text: string, error = false): void {
  roomInfoStatus.textContent = text;
  roomInfoStatus.classList.toggle('error', error);
}

function replaceRoomInState(updated: Room): void {
  const index = state.rooms.findIndex((room) => room.id === updated.id);
  // An administrator can edit a private channel they are not a member of; do not let that
  // response inject a room into this viewer's own room list.
  if (index >= 0) state.rooms[index] = updated;
  if (state.room?.id === updated.id) {
    state.room = updated;
    updateHeader(updated);
  }
  renderRooms();
}

function clearIconPreview(): void {
  if (!iconPreviewUrl) return;
  URL.revokeObjectURL(iconPreviewUrl);
  iconPreviewUrl = undefined;
}

function renderRoomInfoIcon(): void {
  const data = roomInfoData;
  if (!data) return;
  const room = data.room;
  const canEdit = data.canEdit;
  clearIconPreview();
  roomIconPreview.replaceChildren();
  const iconUrl = safeRenderUrl(room.iconUrl);
  roomIconPreview.style.backgroundColor = iconUrl ? 'transparent' : roomColor(room);
  if (iconUrl) {
    const image = document.createElement('img');
    image.src = iconUrl;
    image.alt = `${room.displayName} icon`;
    roomIconPreview.append(image);
  } else {
    roomIconPreview.textContent = roomAvatarText(room);
  }
  roomIconBadge.hidden = !room.isPrivate;
  roomIconRemove.hidden = !canEdit || !room.iconUrl;
  roomIconUpload.hidden = !canEdit;
  roomIconStage.tabIndex = canEdit ? 0 : -1;
  roomIconStage.classList.toggle('readonly', !canEdit);
  roomIconStage.setAttribute('aria-disabled', canEdit ? 'false' : 'true');
  roomIconHint.textContent = canEdit
    ? 'PNG, JPG, WebP or GIF. The image is centre-cropped and resized to 240 × 240 px.'
    : 'Only the channel owner or an admin can change this icon.';
}

function renderRoomInfoPeople(): void {
  const data = roomInfoData;
  if (!data) return;
  // Only the owner or an admin may read the allowlist, so a plain member gets no people
  // list at all, even though the private-channel state itself stays visible.
  if (!data.canEdit) {
    roomInfoAllowlist.hidden = true;
    roomInfoPeople.replaceChildren();
    roomInfoCount.textContent = '';
    return;
  }
  const isPrivate = roomInfoPrivate.checked;
  if (!isPrivate) {
    roomInfoAllowlist.hidden = true;
    return;
  }
  roomInfoAllowlist.hidden = false;
  const directory = data.users.length > 0 ? data.users : data.members;
  const ownerId = data.room.createdBy;
  // A deleted owner is a tombstone and is not in the live directory; do not add an id
  // that the server would reject as an unknown member.
  if (isPrivate && directory.some((user) => user.id === ownerId)) allowlistDraft.add(ownerId);
  roomInfoPeople.replaceChildren();
  for (const user of directory) {
    const owner = user.id === ownerId;
    const label = h('label', 'room-info-person');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = user.id;
    checkbox.checked = owner || allowlistDraft.has(user.id);
    checkbox.disabled = !data.canEdit || owner;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) allowlistDraft.add(user.id);
      else allowlistDraft.delete(user.id);
      updateAllowlistCount();
    });
    const avatar = h('span', 'room-info-person-avatar');
    renderUserAvatar(avatar, user);
    const userState = state.userStates.get(user.id);
    const statusDot = h('span', 'presence-dot presence-dot-avatar');
    statusDot.dataset.presenceUser = user.id;
    statusDot.dataset.presence = userState?.status ?? 'offline';
    statusDot.title = userState ? presenceLabel(userState.status) : 'Offline';
    avatar.append(statusDot);
    const main = h('span', 'room-info-person-main');
    main.append(
      h('span', 'room-info-person-name', user.displayName),
      h('span', 'room-info-person-username', `@${user.username}`),
    );
    label.append(checkbox, avatar, main);
    if (owner) label.append(h('span', 'room-info-owner-chip', 'Owner'));
    roomInfoPeople.append(label);
  }
  updateAllowlistCount();
}

function updateAllowlistCount(): void {
  const data = roomInfoData;
  if (!data) return;
  const total = data.users.length > 0 ? data.users.length : data.members.length;
  roomInfoCount.textContent = `${allowlistDraft.size} of ${total} allowed`;
}

function updateRoomInfoPrivacy(): void {
  const data = roomInfoData;
  if (!data) return;
  const isPrivate = roomInfoPrivate.checked;
  roomIconBadge.hidden = !isPrivate;
  if (isPrivate) {
    roomInfoPrivacyHelp.textContent = data.canEdit
      ? 'Only the people below can see this channel. The owner always stays on the list.'
      : 'Only the owner and the people they allow can see this channel.';
  } else {
    roomInfoPrivacyHelp.textContent = data.canEdit
      ? 'Anyone in the workspace can find and join this channel. Turn this on to limit it to an allowlist.'
      : 'Anyone in the workspace can find and join this channel.';
  }
  renderRoomInfoPeople();
}

function renderRoomInfo(): void {
  const data = roomInfoData;
  if (!data) return;
  const room = data.room;
  const canEdit = data.canEdit;
  const isDm = room.kind === 'dm';
  roomInfoTitle.textContent = isDm ? 'Direct message' : 'Room info';
  roomInfoGrid.hidden = isDm;
  roomInfoDm.hidden = !isDm;
  roomInfoStatus.textContent = '';
  roomInfoStatus.classList.remove('error');
  // The Members modal reads the current room, so only offer the entry when Room info
  // is showing that same room (not an admin looking at some other channel).
  roomInfoMembers.hidden = state.room?.id !== room.id;

  if (isDm) {
    roomAiSection.hidden = true;
    const other = room.otherUser;
    roomInfoSubtitle.textContent = other ? `@${other.username}` : '';
    if (other) {
      renderUserAvatar(roomInfoDmAvatar, other);
    } else {
      delete roomInfoDmAvatar.dataset.avatarUser;
      roomInfoDmAvatar.textContent = (room.displayName || 'DM').slice(0, 1).toUpperCase();
      roomInfoDmAvatar.style.backgroundColor = '#1d74f5';
    }
    roomInfoDmName.textContent = room.displayName;
    roomInfoDmUsername.textContent = other ? `@${other.username}` : '';
    roomInfoSave.hidden = true;
    roomInfoCancel.textContent = 'Close';
    return;
  }

  roomInfoSubtitle.textContent = `#${room.displayName}${
    data.owner ? ` · created by ${data.owner.displayName}` : ''
  }`;
  roomInfoName.value = room.displayName;
  roomInfoTopic.value = room.topic ?? '';
  roomInfoPrivate.checked = room.isPrivate;
  roomInfoName.disabled = !canEdit;
  roomInfoTopic.disabled = !canEdit;
  roomInfoPrivate.disabled = !canEdit;
  roomInfoSave.hidden = !canEdit;
  roomInfoCancel.textContent = canEdit ? 'Cancel' : 'Close';
  roomInfoDanger.hidden = !canEdit;
  roomInfoDelete.disabled = !canEdit;
  renderRoomInfoIcon();
  updateRoomInfoPrivacy();
  renderRoomAi();
}

async function openRoomInfo(
  options: { focusAi?: boolean; roomId?: string; fromAdmin?: boolean } = {},
): Promise<void> {
  const targetId = options.roomId ?? state.room?.id;
  if (!targetId) return;
  try {
    const data = await api<RoomInfoPayload>(
      `/api/rooms/${encodeURIComponent(targetId)}/info`,
    );
    roomInfoData = data;
    roomAiData = undefined;
    allowlistDraft = new Set(data.members.map((member) => member.id));
    // An administrator may open a channel they are not a member of. The info endpoint's
    // fallback row is built from the room alone, so correct `joined` from the real roster
    // before the modal or the local sidebar can treat it as a membership.
    if (state.user?.role === 'admin') {
      data.room = {
        ...data.room,
        joined: data.members.some((member) => member.id === state.user?.id),
      };
    }
    const directory = data.users.length > 0 ? data.users : data.members;
    if (directory.some((user) => user.id === data.room.createdBy)) {
      allowlistDraft.add(data.room.createdBy);
    }
    if (data.room.kind === 'channel') {
      try {
        roomAiData = await api<RoomAiPayload>(
          `/api/rooms/${encodeURIComponent(data.room.id)}/ai`,
        );
      } catch (error) {
        handleApiError(error, 'could not load this room’s AI settings');
      }
    }
    renderRoomInfo();
    roomInfoModal.classList.toggle('modal-stacked', options.fromAdmin === true);
    openModal(roomInfoModal);
    if (options.focusAi) {
      window.setTimeout(() => {
        roomAiSection.scrollIntoView({ block: 'start' });
        const first = roomAiEnabledInputs.find((input) => !input.disabled);
        first?.focus();
      }, 0);
    } else if (data.canEdit && data.room.kind === 'channel') {
      window.setTimeout(() => roomInfoName.focus(), 0);
    }
  } catch (error) {
    handleApiError(error, 'could not load the room information');
  }
}

async function saveRoomInfo(): Promise<void> {
  const data = roomInfoData;
  if (!data?.canEdit || roomInfoBusy) return;
  const room = data.room;
  const displayName = roomInfoName.value.trim();
  if (!displayName) {
    setRoomInfoStatus('A channel name is required.', true);
    roomInfoName.focus();
    return;
  }
  const isPrivate = roomInfoPrivate.checked;
  const memberIds = isPrivate ? [...allowlistDraft] : undefined;
  if (isPrivate && (!memberIds || memberIds.length === 0)) {
    setRoomInfoStatus('A private channel needs at least one allowed person.', true);
    return;
  }
  roomInfoBusy = true;
  roomInfoSave.disabled = true;
  setRoomInfoStatus('Saving…');
  try {
    const response = await api<{ room: Room; members: PublicUser[] }>(
      `/api/rooms/${encodeURIComponent(room.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          displayName,
          topic: roomInfoTopic.value.trim() || null,
          isPrivate,
          ...(memberIds ? { memberIds } : {}),
        }),
      },
    );
    const updatedRoom =
      state.user?.role === 'admin'
        ? {
            ...response.room,
            joined: response.members.some((member) => member.id === state.user?.id),
          }
        : response.room;
    data.room = updatedRoom;
    data.members = response.members;
    allowlistDraft = new Set(response.members.map((member) => member.id));
    // The channel save can remove a member who was on the AI allowlist. Drop those names
    // before the AI write; the server would refuse a name it cannot find in the room.
    const memberNames = new Set(response.members.map((member) => member.username.toLowerCase()));
    for (const name of [...aiAllowedDraft]) {
      if (!memberNames.has(name)) aiAllowedDraft.delete(name);
    }
    replaceRoomInState(updatedRoom);
    // The AI section rides on the same Save button, so a member who cannot edit room
    // identity cannot write AI state through it either. `saveRoomAi` is a no-op then.
    await saveRoomAi(room);
    closeModal(roomInfoModal);
    showToast('Room info saved.');
    await refreshAdminIfOpen();
  } catch (error) {
    setRoomInfoStatus(error instanceof Error ? error.message : 'Could not save the room.', true);
  } finally {
    roomInfoBusy = false;
    roomInfoSave.disabled = false;
  }
}

async function loadIconSource(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      // Fall through to an <img>, e.g. for a format the decoder refuses as a bitmap.
    }
  }
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('that file could not be read as an image'));
    };
    image.src = url;
  });
}

/** Shared image rule for channel icons and avatars: centre-crop to a square PNG. */
async function resizeSquareImage(file: File, size: number): Promise<Blob> {
  const source = await loadIconSource(file);
  const width = source.width;
  const height = source.height;
  if (!width || !height) throw new Error('that image has no pixels');
  const side = Math.min(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('this browser cannot resize the image');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    source,
    (width - side) / 2,
    (height - side) / 2,
    side,
    side,
    0,
    0,
    size,
    size,
  );
  if ('close' in source) source.close();
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('the image could not be encoded'));
    }, 'image/png');
  });
}

function resizeRoomIcon(file: File): Promise<Blob> {
  return resizeSquareImage(file, 240);
}

function previewRoomIcon(blob: Blob): void {
  clearIconPreview();
  iconPreviewUrl = URL.createObjectURL(blob);
  roomIconPreview.replaceChildren();
  const image = document.createElement('img');
  image.src = iconPreviewUrl;
  image.alt = 'New channel icon preview';
  roomIconPreview.append(image);
  roomIconPreview.style.backgroundColor = 'transparent';
}

async function uploadRoomIcon(blob: Blob): Promise<Room | undefined> {
  const data = roomInfoData;
  if (!data) return undefined;
  const response = await fetch(`/api/rooms/${encodeURIComponent(data.room.id)}/icon`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': blob.type || 'image/png' },
    body: blob,
  });
  const payload = (await response.json().catch(() => ({}))) as { room?: Room; error?: string };
  if (!response.ok || !payload.room) {
    throw new ApiError(response.status, payload.error ?? 'the icon upload failed');
  }
  return payload.room;
}

async function handleRoomIconFile(file: File): Promise<void> {
  const data = roomInfoData;
  if (!data?.canEdit || roomInfoBusy) return;
  if (!file.type.startsWith('image/')) {
    setRoomInfoStatus('Choose an image file (PNG, JPG, WebP or GIF).', true);
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    setRoomInfoStatus('That image is too large; choose one under 20 MB.', true);
    return;
  }
  roomInfoBusy = true;
  roomIconUpload.disabled = true;
  roomIconRemove.disabled = true;
  try {
    setRoomInfoStatus('Resizing to 240 × 240…');
    const blob = await resizeRoomIcon(file);
    previewRoomIcon(blob);
    setRoomInfoStatus('Uploading…');
    const updated = await uploadRoomIcon(blob);
    if (updated) {
      const updatedRoom = { ...updated, joined: data.room.joined };
      data.room = updatedRoom;
      replaceRoomInState(updatedRoom);
      renderRoomInfoIcon();
      showToast('Room icon updated.');
      await refreshAdminIfOpen();
    }
    setRoomInfoStatus('');
  } catch (error) {
    renderRoomInfoIcon();
    setRoomInfoStatus(error instanceof Error ? error.message : 'The icon could not be uploaded.', true);
  } finally {
    roomInfoBusy = false;
    roomIconUpload.disabled = false;
    roomIconRemove.disabled = false;
    roomIconFile.value = '';
  }
}

async function removeRoomIcon(): Promise<void> {
  const data = roomInfoData;
  if (!data?.canEdit || !data.room.iconUrl || roomInfoBusy) return;
  roomInfoBusy = true;
  roomIconRemove.disabled = true;
  try {
    const response = await api<{ room: Room }>(
      `/api/rooms/${encodeURIComponent(data.room.id)}/icon`,
      { method: 'DELETE' },
    );
    const updatedRoom = { ...response.room, joined: data.room.joined };
    data.room = updatedRoom;
    replaceRoomInState(updatedRoom);
    renderRoomInfoIcon();
    setRoomInfoStatus('');
    showToast('Room icon removed; the channel shows its letter again.');
    await refreshAdminIfOpen();
  } catch (error) {
    setRoomInfoStatus(error instanceof Error ? error.message : 'The icon could not be removed.', true);
  } finally {
    roomInfoBusy = false;
    roomIconRemove.disabled = false;
  }
}

async function deleteRoomFromInfo(): Promise<void> {
  const data = roomInfoData;
  if (!data?.canEdit || roomInfoBusy) return;
  const room = data.room;
  if (!window.confirm(`Delete ${room.displayName}? This removes its messages for everyone.`)) return;
  roomInfoBusy = true;
  roomInfoDelete.disabled = true;
  try {
    await api(`/api/rooms/${encodeURIComponent(room.id)}`, { method: 'DELETE' });
    const wasActive = state.room?.id === room.id;
    state.subscribedRooms.delete(room.id);
    state.rooms = state.rooms.filter((entry) => entry.id !== room.id);
    if (wasActive) {
      state.room = undefined;
      reportViewing();
      state.messages = [];
    }
    closeModal(roomInfoModal);
    showToast(`#${room.displayName} deleted.`);
    if (wasActive) {
      await loadRooms();
      const next = landingRoom(state.rooms);
      if (next) await selectRoom(next, true);
      else {
        await openDirectory(false);
      }
    } else {
      renderRooms();
    }
    await refreshAdminIfOpen();
  } catch (error) {
    setRoomInfoStatus(error instanceof Error ? error.message : 'The channel could not be deleted.', true);
  } finally {
    roomInfoBusy = false;
    roomInfoDelete.disabled = false;
  }
}

async function clearRoomAiMemory(roomId: string): Promise<string> {
  const result = await api<{ message: string }>('/api/ai/clear', {
    method: 'POST',
    body: JSON.stringify({ roomId }),
  });
  return result.message;
}

async function runAiCommand(rest: string): Promise<void> {
  const [sub = '', ...tail] = rest.split(/\s+/);
  const prompt = tail.join(' ').trim();
  if (!rest) {
    await openRoomInfo({ focusAi: true });
    return;
  }
  if (sub === 'help') {
    showToast("/ai · /ai ask <q> · /ai status · /ai search <q> · /ai clear (forget this room's AI context)");
    return;
  }
  if (sub === 'clear') {
    const room = state.room;
    if (!room) return;
    try {
      showToast(await clearRoomAiMemory(room.id));
    } catch (error) {
      handleApiError(error, 'could not clear the room AI summary');
    }
    return;
  }
  if (sub === 'status') {
    try {
      const response = await api<{ status: { model: string; engine: { reachable: boolean; models?: string[] }; searchConfigured: boolean; searchEnabled: boolean; enabled: boolean } }>(
        '/api/ai/status',
      );
      const status = response.status;
      showToast(
        `${status.enabled ? 'enabled' : 'disabled'} · ${status.model || status.engine.models?.[0] || 'no model'} · engine ${status.engine.reachable ? 'up' : 'down'} · search ${status.searchEnabled ? (status.searchConfigured ? 'on' : 'on, no key') : 'off'}`,
      );
    } catch (error) {
      handleApiError(error, 'could not read AI status');
    }
    return;
  }
  if (sub === 'ask') {
    if (!prompt) {
      showToast('Usage: /ai ask <question>');
      return;
    }
    const room = state.room;
    if (!room) return;
    showToast('Inumio Intelligence is thinking…');
    try {
      const response = await api<{ messages: Message[] }>('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({ roomId: room.id, prompt }),
      });
      for (const message of response.messages) appendMessage(message);
      scrollToBottom();
    } catch (error) {
      handleApiError(error, 'the AI request failed');
    }
    return;
  }
  if (sub === 'search') {
    if (!prompt) {
      showToast('Usage: /ai search <question>');
      return;
    }
    const room = state.room;
    if (!room) return;
    showToast('Searching the web…');
    try {
      const response = await api<{ messages: Message[] }>('/api/ai/search', {
        method: 'POST',
        body: JSON.stringify({ roomId: room.id, prompt }),
      });
      for (const message of response.messages) appendMessage(message);
      scrollToBottom();
    } catch (error) {
      handleApiError(error, 'the web search failed');
    }
    return;
  }
  showToast(`Unknown AI command "${sub}". Try /ai help.`);
}

interface MentionToken {
  /** Index of the `@` in the textarea value. */
  start: number;
  query: string;
}

/** The `@query` run immediately before the caret, if any. */
function mentionTokenBeforeCaret(): MentionToken | undefined {
  const value = composerInput.value;
  const caret = composerInput.selectionStart ?? value.length;
  const before = value.slice(0, caret);
  const match = /(^|[\s(])@([a-z0-9._-]*)$/i.exec(before);
  if (!match) return undefined;
  const raw = match[2] ?? '';
  return { start: caret - raw.length - 1, query: raw };
}

function hideMentionMenu(): void {
  if (mentionMenu.hidden) return;
  mentionMenu.hidden = true;
  mentionMenu.replaceChildren();
  mentionMatches = [];
  mentionActive = -1;
  composerInput.removeAttribute('aria-activedescendant');
}

async function loadMentionPeople(roomId: string): Promise<void> {
  if (mentionPeopleRoom === roomId || mentionBusy) return;
  mentionBusy = true;
  mentionPeopleRoom = roomId;
  try {
    const response = await api<{ users: PublicUser[]; botId: string | null }>(
      `/api/rooms/${encodeURIComponent(roomId)}/mentionable`,
    );
    if (mentionPeopleRoom === roomId) {
      mentionPeople = response.users;
      mentionBotId = response.botId ?? undefined;
      renderMentionMenu();
    }
  } catch {
    // A failed suggestion fetch must never block typing or sending. The next `@` retries.
    if (mentionPeopleRoom === roomId) mentionPeopleRoom = undefined;
  } finally {
    mentionBusy = false;
  }
}

function filterMentionPeople(query: string): PublicUser[] {
  const needle = query.toLowerCase();
  if (!needle) return mentionPeople.slice(0, 8);
  const starts: PublicUser[] = [];
  const contains: PublicUser[] = [];
  for (const person of mentionPeople) {
    const username = person.username.toLowerCase();
    const name = person.displayName.toLowerCase();
    if (username.startsWith(needle) || name.startsWith(needle)) starts.push(person);
    else if (username.includes(needle) || name.includes(needle)) contains.push(person);
  }
  return [...starts, ...contains].slice(0, 8);
}

function highlightMention(index: number): void {
  mentionActive = index;
  for (const [position, option] of [...mentionMenu.querySelectorAll<HTMLButtonElement>('.mention-option')].entries()) {
    const active = position === index;
    option.classList.toggle('active', active);
    option.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  const activeOption = mentionMenu.querySelector<HTMLButtonElement>('.mention-option.active');
  if (activeOption) {
    activeOption.scrollIntoView({ block: 'nearest' });
    composerInput.setAttribute('aria-activedescendant', activeOption.id);
  } else {
    composerInput.removeAttribute('aria-activedescendant');
  }
}

function renderMentionMenu(): void {
  const room = state.room;
  const token = room ? mentionTokenBeforeCaret() : undefined;
  if (!room || !token) {
    hideMentionMenu();
    return;
  }
  if (mentionPeopleRoom !== room.id) void loadMentionPeople(room.id);
  mentionMatches = filterMentionPeople(token.query);
  if (mentionMatches.length === 0) {
    hideMentionMenu();
    return;
  }
  mentionMenu.replaceChildren();
  for (const [index, person] of mentionMatches.entries()) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'mention-option';
    option.id = `mention-option-${index}`;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    option.dataset.username = person.username;
    const avatar = h('span', 'mention-option-avatar');
    renderUserAvatar(avatar, person);
    const main = h('span', 'mention-option-main');
    main.append(
      h('span', 'mention-option-name', person.displayName),
      h('span', 'mention-option-username', `@${person.username}`),
    );
    option.append(avatar, main);
    if (person.id === mentionBotId) option.append(h('span', 'mention-option-ai', 'AI'));
    // `mousedown` keeps focus in the textarea; a plain click would blur first and close
    // the menu before it could act on the choice.
    option.addEventListener('mousedown', (event) => {
      event.preventDefault();
      selectMention(person);
    });
    mentionMenu.append(option);
  }
  hideEmojiMenu();
  mentionMenu.hidden = false;
  highlightMention(Math.max(0, Math.min(mentionActive, mentionMatches.length - 1)));
}

function selectMention(person: PublicUser): void {
  const token = mentionTokenBeforeCaret();
  if (!token) {
    hideMentionMenu();
    return;
  }
  const caret = composerInput.selectionStart ?? composerInput.value.length;
  const replacement = `@${person.username} `;
  composerInput.setRangeText(replacement, token.start, caret, 'end');
  composerInput.dispatchEvent(new Event('input', { bubbles: true }));
  hideMentionMenu();
  composerInput.focus();
}

function moveMentionSelection(delta: number): void {
  if (mentionMatches.length === 0) return;
  const next = (mentionActive + delta + mentionMatches.length) % mentionMatches.length;
  highlightMention(next);
}

/* --------------------------------------------------------------- emoji picker */

const EMOJI_RECENT_KEY = 'inumio.emoji.recent';

function loadStoredEmojiRecent(): void {
  try {
    const raw = window.localStorage.getItem(EMOJI_RECENT_KEY);
    const value = JSON.parse(raw ?? '[]') as unknown;
    if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
      state.emojiRecent = value.slice(0, 24);
    }
  } catch {
    state.emojiRecent = [];
  }
}

function saveEmojiRecent(): void {
  try {
    window.localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify(state.emojiRecent.slice(0, 24)));
  } catch {
    // A private window may refuse storage; recents are a convenience, not state.
  }
}

function addEmojiRecent(entry: EmojiEntry): void {
  const name = entry.shortcode.toLowerCase();
  state.emojiRecent = [name, ...state.emojiRecent.filter((item) => item !== name)].slice(0, 24);
  saveEmojiRecent();
  if (!emojiPicker.hidden) renderEmojiPicker();
}

function applyEmojiDisplay(display: EmojiDisplaySize): void {
  // A server from before the custom lever has no customWidth/Height; fall back to the
  // standard box exactly like the server's own old-row fallback. The picker's emoji size
  // came later, so an older server falls back to its fixed 28 px preview.
  const customWidth = Number.isFinite(display.customWidth) ? display.customWidth : display.width;
  const customHeight = Number.isFinite(display.customHeight)
    ? display.customHeight
    : display.height;
  const pickerCustomWidth = Number.isFinite(display.pickerCustomWidth)
    ? display.pickerCustomWidth
    : DEFAULT_PICKER_CUSTOM_EMOJI_SIZE;
  const pickerCustomHeight = Number.isFinite(display.pickerCustomHeight)
    ? display.pickerCustomHeight
    : DEFAULT_PICKER_CUSTOM_EMOJI_SIZE;
  state.emojiDisplay = {
    ...display,
    customWidth,
    customHeight,
    pickerCustomWidth,
    pickerCustomHeight,
  };
  document.documentElement.style.setProperty('--emoji-width', `${display.width}px`);
  document.documentElement.style.setProperty('--emoji-height', `${display.height}px`);
  document.documentElement.style.setProperty('--custom-emoji-width', `${customWidth}px`);
  document.documentElement.style.setProperty('--custom-emoji-height', `${customHeight}px`);
  document.documentElement.style.setProperty(
    '--picker-custom-emoji-width',
    `${pickerCustomWidth}px`,
  );
  document.documentElement.style.setProperty(
    '--picker-custom-emoji-height',
    `${pickerCustomHeight}px`,
  );
  document.documentElement.style.setProperty('--picker-emoji-width', `${pickerCustomWidth}px`);
  document.documentElement.style.setProperty('--picker-emoji-height', `${pickerCustomHeight}px`);
  document.body.dataset.emojiSize = display.preset;
  document.body.dataset.customEmojiSize = `${customWidth}x${customHeight}`;
  document.body.dataset.pickerCustomEmojiSize = `${pickerCustomWidth}x${pickerCustomHeight}`;
  document.body.dataset.pickerEmojiSize = `${pickerCustomWidth}x${pickerCustomHeight}`;
  if (!adminEmojiSection.hidden) renderEmojiSizeSection();
}

function emojiSizeSampleEntry(): EmojiEntry | undefined {
  // A square standard face reads as an emoji at every size. A wide custom GIF is a fair
  // comparison too, but at 16 px it turns into a thin strip and hides the difference.
  return (
    state.emojiIndex.get('grinning') ??
    state.emojiChoicesList.find((entry) => entry.kind === 'standard' && entry.pickable) ??
    state.emojiIndex.get(state.customEmojis[0]?.name.toLowerCase() ?? '')
  );
}

function renderEmojiSizeSection(): void {
  const display = state.emojiDisplay;
  const presets = state.emojiDisplayPresets.length > 0
    ? state.emojiDisplayPresets
    : EMOJI_SIZE_PRESETS;
  const preset = presets.find((entry) => entry.key === display.preset);
  emojiSizeCurrent.textContent = preset
    ? `Standard ${preset.label} · ${display.width} × ${display.height} px`
    : `Standard Custom · ${display.width} × ${display.height} px`;
  customEmojiSizeCurrent.textContent =
    `Custom ${display.customWidth} × ${display.customHeight} px`;
  pickerCustomEmojiSizeCurrent.textContent =
    `Picker emoji ${display.pickerCustomWidth} × ${display.pickerCustomHeight} px`;
  emojiSizeWidth.value = String(display.width);
  emojiSizeHeight.value = String(display.height);
  customEmojiSizeWidth.value = String(display.customWidth);
  customEmojiSizeHeight.value = String(display.customHeight);
  pickerCustomEmojiSizeWidth.value = String(display.pickerCustomWidth);
  pickerCustomEmojiSizeHeight.value = String(display.pickerCustomHeight);
  const { min, max } = state.emojiDisplayLimits;
  for (const input of [
    emojiSizeWidth,
    emojiSizeHeight,
    customEmojiSizeWidth,
    customEmojiSizeHeight,
    pickerCustomEmojiSizeWidth,
    pickerCustomEmojiSizeHeight,
  ]) {
    input.min = String(min);
    input.max = String(max);
  }

  const sample = emojiSizeSampleEntry();
  emojiSizePresets.replaceChildren();
  for (const option of presets) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'emoji-size-preset';
    button.dataset.preset = option.key;
    button.setAttribute('role', 'radio');
    const active = display.preset === option.key;
    button.setAttribute('aria-checked', active ? 'true' : 'false');
    button.classList.toggle('active', active);
    button.style.setProperty('--preview-size', `${option.width}px`);
    const badge = h('span', 'emoji-size-badge');
    if (sample) badge.append(makeEmojiElement(sample));
    else badge.textContent = '🙂';
    const label = h('span', 'emoji-size-label', option.label);
    const value = h('span', 'emoji-size-value', `${option.width} × ${option.height} px`);
    const source = h('span', 'emoji-size-source', option.source);
    button.append(badge, label, value, source);
    button.addEventListener('click', () =>
      void saveEmojiDisplay({ width: option.width, height: option.height }, 'standard'),
    );
    emojiSizePresets.append(button);
  }
}

function setEmojiSizeStatus(message: string, error = false): void {
  emojiSizeStatus.textContent = message;
  emojiSizeStatus.classList.toggle('error', error);
}

function setCustomEmojiSizeStatus(message: string, error = false): void {
  customEmojiSizeStatus.textContent = message;
  customEmojiSizeStatus.classList.toggle('error', error);
}

function setPickerCustomEmojiSizeStatus(message: string, error = false): void {
  pickerCustomEmojiSizeStatus.textContent = message;
  pickerCustomEmojiSizeStatus.classList.toggle('error', error);
}

type EmojiDisplayErrorTarget = 'standard' | 'custom' | 'pickerCustom';

type EmojiDisplayPatch = {
  width?: number;
  height?: number;
  customWidth?: number;
  customHeight?: number;
  pickerCustomWidth?: number;
  pickerCustomHeight?: number;
};

async function saveEmojiDisplay(
  patch: EmojiDisplayPatch,
  target: EmojiDisplayErrorTarget,
): Promise<void> {
  const previous = state.emojiDisplay;
  const merged = {
    ...previous,
    ...patch,
    preset: emojiSizePresetFor(
      patch.width ?? previous.width,
      patch.height ?? previous.height,
    ),
  };
  const optimistic = emojiDisplaySize(
    merged.width,
    merged.height,
    merged.customWidth,
    merged.customHeight,
    merged.pickerCustomWidth,
    merged.pickerCustomHeight,
  );
  applyEmojiDisplay(optimistic);
  const setStatus = target === 'pickerCustom'
    ? setPickerCustomEmojiSizeStatus
    : target === 'custom'
      ? setCustomEmojiSizeStatus
      : setEmojiSizeStatus;
  setStatus('Saving…');
  emojiSizeApply.disabled = true;
  customEmojiSizeApply.disabled = true;
  pickerCustomEmojiSizeApply.disabled = true;
  try {
    const payload = await api<{
      display: EmojiDisplaySize;
      presets: EmojiSizePresetDefinition[];
      limits: { min: number; max: number };
    }>('/api/admin/chat/emoji', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    state.emojiDisplayPresets = payload.presets;
    state.emojiDisplayLimits = payload.limits;
    applyEmojiDisplay(payload.display);
    setStatus(
      target === 'pickerCustom'
        ? `Picker emoji are now ${payload.display.pickerCustomWidth} × ${payload.display.pickerCustomHeight} px.`
        : target === 'custom'
          ? `Custom emoji are now ${payload.display.customWidth} × ${payload.display.customHeight} px.`
          : `Standard emoji are now ${payload.display.width} × ${payload.display.height} px.`,
    );
    showToast('Emoji display size saved.');
  } catch (error) {
    applyEmojiDisplay(previous);
    setStatus(
      error instanceof Error ? error.message : 'The emoji display size could not be saved.',
      true,
    );
  } finally {
    emojiSizeApply.disabled = false;
    customEmojiSizeApply.disabled = false;
    pickerCustomEmojiSizeApply.disabled = false;
  }
}

function applyCustomEmojiSize(): void {
  const width = Number(emojiSizeWidth.value);
  const height = Number(emojiSizeHeight.value);
  const { min, max } = state.emojiDisplayLimits;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < min ||
    width > max ||
    height < min ||
    height > max
  ) {
    setEmojiSizeStatus(
      `Width and height must be whole numbers between ${min} and ${max} pixels.`,
      true,
    );
    return;
  }
  void saveEmojiDisplay({ width, height }, 'standard');
}

function applyCustomCustomEmojiSize(): void {
  const width = Number(customEmojiSizeWidth.value);
  const height = Number(customEmojiSizeHeight.value);
  const { min, max } = state.emojiDisplayLimits;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < min ||
    width > max ||
    height < min ||
    height > max
  ) {
    setCustomEmojiSizeStatus(
      `Width and height must be whole numbers between ${min} and ${max} pixels.`,
      true,
    );
    return;
  }
  void saveEmojiDisplay({ customWidth: width, customHeight: height }, 'custom');
}

function applyPickerCustomEmojiSize(): void {
  const width = Number(pickerCustomEmojiSizeWidth.value);
  const height = Number(pickerCustomEmojiSizeHeight.value);
  const { min, max } = state.emojiDisplayLimits;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < min ||
    width > max ||
    height < min ||
    height > max
  ) {
    setPickerCustomEmojiSizeStatus(
      `Width and height must be whole numbers between ${min} and ${max} pixels.`,
      true,
    );
    return;
  }
  void saveEmojiDisplay({ pickerCustomWidth: width, pickerCustomHeight: height }, 'pickerCustom');
}

function rebuildEmojiIndex(): void {
  if (!state.emojiCatalog) return;
  state.emojiIndex = buildEmojiIndex(state.emojiCatalog, state.customEmojis);
  state.emojiChoicesList = emojiChoices(state.emojiIndex);
  state.emojiRecent = state.emojiRecent.filter((name) => state.emojiIndex.has(name));
  const categories = new Set([
    'recent',
    'custom',
    ...(state.emojiCatalog.categories.map((category) => category.key) ?? []),
  ]);
  if (!categories.has(state.emojiPickerCategory)) {
    state.emojiPickerCategory = defaultEmojiPickerCategory();
  }
  if (state.emojiPickerCategory === 'custom' && state.customEmojis.length === 0) {
    state.emojiPickerCategory = defaultEmojiPickerCategory();
  }
  if (!emojiPicker.hidden) renderEmojiPicker();
}

async function loadEmojiLibrary(): Promise<void> {
  const [catalogResponse, custom, display] = await Promise.all([
    fetch('/emoji/catalog.json', { credentials: 'same-origin' }),
    api<{ emojis: CustomEmoji[]; limits: { maxBytes: number; maxDimension: number; maxAliases: number } }>(
      '/api/emoji/custom',
    ),
    api<{
      display: EmojiDisplaySize;
      presets: EmojiSizePresetDefinition[];
      limits: { min: number; max: number };
    }>('/api/chat/emoji'),
  ]);
  if (!catalogResponse.ok) throw new Error('the emoji catalog could not be loaded');
  state.emojiCatalog = (await catalogResponse.json()) as EmojiCatalog;
  state.customEmojis = custom.emojis;
  state.adminEmojis = custom.emojis;
  state.emojiLimits = custom.limits;
  state.emojiDisplayPresets = display.presets;
  state.emojiDisplayLimits = display.limits;
  applyEmojiDisplay(display.display);
  rebuildEmojiIndex();
}

function hideEmojiMenu(): void {
  if (emojiMenu.hidden) return;
  emojiMenu.hidden = true;
  emojiMenu.replaceChildren();
  state.emojiMatches = [];
  state.emojiActive = -1;
  composerInput.removeAttribute('aria-activedescendant');
}

function emojiOptionElement(entry: EmojiEntry): HTMLButtonElement {
  const option = document.createElement('button');
  option.type = 'button';
  option.className = 'mention-option emoji-option';
  option.dataset.shortcode = entry.shortcode;
  option.setAttribute('role', 'option');
  option.setAttribute('aria-selected', 'false');
  const preview = h('span', 'emoji-option-preview');
  preview.append(makeEmojiElement(entry));
  const main = h('span', 'mention-option-main');
  main.append(h('span', 'mention-option-name', `:${entry.shortcode}:`));
  const detail =
    entry.kind === 'standard' ? entry.standard.name : entry.aliases.length > 0 ? emojiAliasLabel(entry) : 'Custom emoji';
  main.append(h('span', 'mention-option-username', detail));
  option.append(preview, main);
  if (entry.kind === 'custom') option.append(h('span', 'mention-option-ai', 'Custom'));
  return option;
}

function highlightEmoji(index: number): void {
  state.emojiActive = index;
  for (const [position, option] of [...emojiMenu.querySelectorAll<HTMLButtonElement>('.emoji-option')].entries()) {
    const active = position === index;
    option.classList.toggle('active', active);
    option.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  const activeOption = emojiMenu.querySelector<HTMLButtonElement>('.emoji-option.active');
  if (activeOption) {
    activeOption.scrollIntoView({ block: 'nearest' });
    composerInput.setAttribute('aria-activedescendant', activeOption.id);
  } else {
    composerInput.removeAttribute('aria-activedescendant');
  }
}

function renderEmojiMenu(): void {
  const caret = composerInput.selectionStart ?? composerInput.value.length;
  const token = emojiTokenBeforeCaret(composerInput.value, caret);
  if (!token || state.emojiChoicesList.length === 0) {
    hideEmojiMenu();
    return;
  }
  hideMentionMenu();
  state.emojiMatches = rankEmojiMatches(token.query, state.emojiChoicesList, {
    limit: 8,
    recent: state.emojiRecent,
  });
  if (state.emojiMatches.length === 0) {
    hideEmojiMenu();
    return;
  }
  emojiMenu.replaceChildren();
  for (const [index, entry] of state.emojiMatches.entries()) {
    const option = emojiOptionElement(entry);
    option.id = `emoji-option-${index}`;
    // mousedown keeps focus in the textarea so the selection lands before blur closes it.
    option.addEventListener('mousedown', (event) => {
      event.preventDefault();
      selectEmoji(entry);
    });
    emojiMenu.append(option);
  }
  emojiMenu.hidden = false;
  highlightEmoji(Math.max(0, Math.min(state.emojiActive, state.emojiMatches.length - 1)));
}

function selectEmoji(entry: EmojiEntry): void {
  const caret = composerInput.selectionStart ?? composerInput.value.length;
  const token = emojiTokenBeforeCaret(composerInput.value, caret);
  if (!token) {
    hideEmojiMenu();
    return;
  }
  composerInput.setRangeText(emojiInsertText(entry), token.start, caret, 'end');
  composerInput.dispatchEvent(new Event('input', { bubbles: true }));
  addEmojiRecent(entry);
  hideEmojiMenu();
  composerInput.focus();
}

function moveEmojiSelection(delta: number): void {
  if (state.emojiMatches.length === 0) return;
  const next = (state.emojiActive + delta + state.emojiMatches.length) % state.emojiMatches.length;
  highlightEmoji(next);
}

function insertEmojiAtCaret(entry: EmojiEntry): void {
  const start = composerInput.selectionStart ?? composerInput.value.length;
  const end = composerInput.selectionEnd ?? start;
  composerInput.setRangeText(emojiInsertText(entry), start, end, 'end');
  composerInput.dispatchEvent(new Event('input', { bubbles: true }));
  addEmojiRecent(entry);
  composerInput.focus();
}

function emojiPickerEntries(): EmojiEntry[] {
  const query = state.emojiPickerQuery.trim();
  if (query.length > 0) {
    return rankEmojiMatches(query, state.emojiChoicesList, {
      limit: 160,
      recent: state.emojiRecent,
    });
  }
  if (state.emojiPickerCategory === 'recent') {
    return state.emojiRecent
      .map((name) => state.emojiIndex.get(name))
      .filter((entry): entry is EmojiEntry => Boolean(entry?.pickable));
  }
  if (state.emojiPickerCategory === 'custom') {
    return state.emojiChoicesList.filter((entry) => entry.kind === 'custom');
  }
  return state.emojiChoicesList.filter(
    (entry) =>
      entry.pickable &&
      entry.kind === 'standard' &&
      entry.standard.category === state.emojiPickerCategory,
  );
}

function renderEmojiPicker(): void {
  const catalog = state.emojiCatalog;
  if (!catalog) return;
  emojiPickerCategories.replaceChildren();
  const categories: Array<{ key: string; label: string }> = [
    { key: 'recent', label: 'Recent' },
    ...(state.customEmojis.length > 0 ? [{ key: 'custom', label: 'Custom' }] : []),
    ...catalog.categories,
  ];
  for (const category of categories) {
    const button = h('button', 'emoji-picker-category', category.label);
    button.type = 'button';
    button.dataset.category = category.key;
    button.setAttribute('role', 'tab');
    const active = state.emojiPickerCategory === category.key;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.addEventListener('click', () => {
      state.emojiPickerCategory = category.key;
      state.emojiPickerQuery = '';
      emojiPickerSearch.value = '';
      renderEmojiPicker();
    });
    emojiPickerCategories.append(button);
  }

  const entries = emojiPickerEntries();
  emojiPickerGrid.replaceChildren();
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'emoji-picker-item';
    button.dataset.shortcode = entry.shortcode;
    button.title = `:${entry.shortcode}:`;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-label', `:${entry.shortcode}: ${emojiDisplayName(entry)}`);
    button.append(makeEmojiElement(entry));
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      insertEmojiAtCaret(entry);
      closeEmojiPicker();
    });
    emojiPickerGrid.append(button);
  }
  const query = state.emojiPickerQuery.trim();
  if (entries.length === 0) {
    emojiPickerHint.textContent =
      query.length > 0 ? `No emoji match “${query}”.` : 'No emoji here yet.';
  } else if (query.length > 0) {
    emojiPickerHint.textContent = `${entries.length} match${entries.length === 1 ? '' : 'es'} for “${query}”.`;
  } else {
    emojiPickerHint.textContent = `${entries.length} emoji`;
  }
}

function defaultEmojiPickerCategory(): string {
  if (state.customEmojis.length > 0) return 'custom';
  const catalog = state.emojiCatalog;
  const people = catalog?.categories.find((category) => category.key === 'people');
  return people?.key ?? catalog?.categories[0]?.key ?? 'recent';
}

function openEmojiPicker(): void {
  if (!state.emojiCatalog) {
    showToast('The emoji catalog is still loading.');
    return;
  }
  state.emojiPickerCategory = defaultEmojiPickerCategory();
  state.emojiPickerQuery = '';
  emojiPickerSearch.value = '';
  renderEmojiPicker();
  emojiPicker.hidden = false;
  composerEmoji.setAttribute('aria-expanded', 'true');
  hideEmojiMenu();
  hideMentionMenu();
  window.setTimeout(() => emojiPickerSearch.focus(), 0);
}

function closeEmojiPicker(): void {
  if (emojiPicker.hidden) return;
  emojiPicker.hidden = true;
  composerEmoji.setAttribute('aria-expanded', 'false');
  emojiPickerSearch.value = '';
  state.emojiPickerQuery = '';
}

function toggleEmojiPicker(): void {
  if (emojiPicker.hidden) openEmojiPicker();
  else closeEmojiPicker();
}

function updateMessageCounter(counter: HTMLElement, value: string): void {
  const length = messageCharacterCount(value);
  if (length < MESSAGE_COUNTER_VISIBLE_AT) {
    counter.hidden = true;
    counter.classList.remove('error');
    counter.textContent = '';
    return;
  }
  counter.hidden = false;
  counter.textContent = `${length} / ${MESSAGE_MAX}`;
  counter.classList.toggle('error', length > MESSAGE_MAX);
}

/**
 * Grow the composer box with the text being typed, up to the CSS cap, then let the
 * textarea scroll inside itself. The box used to stay one line tall, so each new
 * line pushed the earlier ones out of sight above the caret.
 */
function autosizeComposerInput(): void {
  // The composer growing shrinks the message pane; if the reader was at the foot
  // of the conversation, keep them there instead of hiding the last message.
  const pinnedToBottom = isNearBottom();
  composerInput.style.height = 'auto';
  composerInput.style.height = `${composerInput.scrollHeight}px`;
  composerInput.style.overflowY =
    composerInput.scrollHeight > composerInput.clientHeight ? 'auto' : 'hidden';
  // The mention/emoji popovers anchor above the box; follow the box as it grows.
  composer.style.setProperty('--composer-box-live-height', `${composerForm.offsetHeight}px`);
  if (pinnedToBottom) scrollToBottom();
}

async function sendMessage(): Promise<void> {
  const room = state.room;
  if (!room) return;
  if (state.uploading) {
    showToast('Wait for the upload to finish.');
    return;
  }
  hideMentionMenu();
  // The message itself ends the typing state; the agent lane may start its own next.
  stopTyping();
  const raw = composerInput.value.trim();
  if (!raw && !state.pendingUpload) return;
  const lengthProblem = messageLengthProblem(composerInput.value);
  if (lengthProblem) {
    showToast(lengthProblem);
    updateMessageCounter(composerCounter, composerInput.value);
    composerInput.focus();
    return;
  }
  const command = /^\/(ai|inumio)\b\s*([\s\S]*)$/i.exec(raw);
  if (command && !state.pendingUpload) {
    composerInput.value = '';
    updateMessageCounter(composerCounter, '');
    autosizeComposerInput();
    await runAiCommand((command[2] ?? '').trim());
    return;
  }
  const text = raw;
  const upload = state.pendingUpload;
  composerInput.value = '';
  updateMessageCounter(composerCounter, '');
  autosizeComposerInput();
  try {
    const response = await api<{ message: Message }>(
      `/api/rooms/${encodeURIComponent(room.id)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ body: text, uploadId: upload?.id }),
      },
    );
    state.pendingUpload = undefined;
    renderComposerAttachment();
    appendMessage(response.message);
    scrollToBottom();
  } catch (error) {
    if (upload) {
      state.pendingUpload = upload;
      renderComposerAttachment();
    }
    composerInput.value = text;
    updateMessageCounter(composerCounter, text);
    autosizeComposerInput();
    handleApiError(error, 'message not sent');
  }
}

/* ------------------------------------------------------------------- files */

type ChannelFileKind = 'image' | 'video' | 'text' | 'other';

const FILE_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.csv', '.tsv', '.log', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.js', '.mjs', '.cjs', '.ts',
  '.tsx', '.jsx', '.css', '.html', '.htm', '.sh', '.bash', '.py', '.rb', '.go',
  '.rs', '.java', '.c', '.h', '.cpp', '.sql', '.env',
]);

function channelFileKind(file: ChannelFile): ChannelFileKind {
  const mime = file.mime.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml')) return 'text';
  const dot = file.filename.lastIndexOf('.');
  const extension = dot >= 0 ? file.filename.slice(dot).toLowerCase() : '';
  if (/^\.(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(extension)) return 'image';
  if (/^\.(mp4|webm|mov|m4v|ogv|ogg)$/.test(extension)) return 'video';
  if (FILE_TEXT_EXTENSIONS.has(extension)) return 'text';
  return 'other';
}

function formatCapacity(size: number): string {
  if (size >= 1024 ** 4) return `${(size / 1024 ** 4).toFixed(1)} TB`;
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${Math.max(0, Math.round(size))} B`;
}

function fileTypeIcon(kind: ChannelFileKind): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const paths: Record<ChannelFileKind, string[]> = {
    image: ['M4 5h16v14H4z', 'M4 15l4.5-4.5 3.5 3.5 2.5-2.5L20 17', 'M9 8.2a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8'],
    video: ['M3 6h13v12H3z', 'M16 10l5-3v10l-5-3z'],
    text: ['M6 3h8l4 4v14H6z', 'M14 3v5h4', 'M9 12h6M9 16h6'],
    other: ['M6 3h8l4 4v14H6z', 'M14 3v5h4'],
  };
  for (const d of paths[kind]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function filesRoomLabel(data: ChannelFilesSurface): string {
  return data.room.kind === 'channel' ? `#${data.room.displayName}` : `your conversation with ${data.room.displayName}`;
}

function visibleChannelFiles(): ChannelFile[] {
  const query = filesQuery.trim().toLowerCase();
  return (filesData?.files ?? []).filter((file) => {
    if (filesKind !== 'all' && channelFileKind(file) !== filesKind) return false;
    if (!query) return true;
    return (
      file.filename.toLowerCase().includes(query) ||
      file.author.username.toLowerCase().includes(query) ||
      file.author.displayName.toLowerCase().includes(query)
    );
  });
}

function reconcileFilesSelection(): void {
  const selectable = new Set(
    visibleChannelFiles()
      .filter((file) => file.canDelete)
      .map((file) => file.id),
  );
  for (const id of filesSelection) {
    if (!selectable.has(id)) filesSelection.delete(id);
  }
}

function setFilesStatus(message: string): void {
  filesStatus.textContent = message;
  filesStatus.hidden = message.length === 0;
}

function syncFileRows(): void {
  for (const row of filesList.querySelectorAll<HTMLElement>('.files-row')) {
    const id = row.dataset.fileId;
    const selected = id ? filesSelection.has(id) : false;
    row.classList.toggle('selected', selected);
    const check = row.querySelector<HTMLInputElement>('.files-row-check');
    if (check) check.checked = selected;
  }
  updateFilesControls();
}

function updateFilesControls(): void {
  if (!filesData) {
    filesSelectAll.checked = false;
    filesSelectAll.indeterminate = false;
    filesSelectAll.disabled = true;
    filesDelete.disabled = true;
    filesDelete.textContent = 'Delete';
    filesSelectionLabel.textContent = 'Loading…';
    return;
  }
  const visible = visibleChannelFiles();
  const selectable = visible.filter((file) => file.canDelete);
  const selectedFiles = (filesData.files ?? []).filter((file) => filesSelection.has(file.id));
  const selectedBytes = selectedFiles.reduce((sum, file) => sum + file.size, 0);
  filesDelete.disabled = filesBusy || selectedFiles.length === 0;
  filesDelete.textContent = selectedFiles.length > 0 ? `Delete ${selectedFiles.length}` : 'Delete';
  filesSelectAll.disabled = filesBusy || selectable.length === 0;
  filesSelectAll.checked =
    selectable.length > 0 && selectable.every((file) => filesSelection.has(file.id));
  filesSelectAll.indeterminate =
    !filesSelectAll.checked && selectable.some((file) => filesSelection.has(file.id));
  if (selectedFiles.length > 0) {
    filesSelectionLabel.textContent = `${selectedFiles.length} selected · ${formatCapacity(selectedBytes)}`;
  } else {
    filesSelectionLabel.textContent = `${visible.length} ${visible.length === 1 ? 'file' : 'files'}`;
  }
  if (filesData.canManageAll) {
    filesNote.textContent =
      filesData.room.kind === 'channel'
        ? 'You can delete any file in this channel.'
        : 'You can delete any file in this conversation.';
  } else {
    filesNote.textContent =
      filesData.room.kind === 'channel'
        ? 'You can delete files you uploaded. The channel owner and admins can delete any file.'
        : 'You can delete files you uploaded. Admins can delete any file.';
  }
}

function renderFilesDisk(): void {
  if (!filesData) return;
  const disk = filesData.disk;
  if (!disk) {
    filesDiskFree.textContent = 'Unavailable';
    filesDiskBar.hidden = true;
    if (filesDiskLegend) filesDiskLegend.hidden = true;
    filesDiskCaption.textContent = '';
    filesDiskUnavailable.hidden = false;
    return;
  }
  filesDiskBar.hidden = false;
  if (filesDiskLegend) filesDiskLegend.hidden = false;
  filesDiskUnavailable.hidden = true;
  const totalForBar = Math.max(1, disk.usedBytes + disk.freeBytes);
  const usedPercent = Math.min(100, (disk.usedBytes / totalForBar) * 100);
  const channelPercent = Math.min(
    usedPercent,
    (Math.max(0, filesData.channelBytes) / totalForBar) * 100,
  );
  const otherPercent = Math.max(0, usedPercent - channelPercent);
  // A tiny channel footprint still deserves a visible blue sliver in the meter.
  filesDiskChannel.style.width =
    filesData.channelBytes > 0
      ? `max(2px, ${channelPercent.toFixed(3)}%)`
      : '0%';
  filesDiskOther.style.width =
    disk.usedBytes > filesData.channelBytes
      ? `max(2px, ${otherPercent.toFixed(3)}%)`
      : '0%';
  filesDiskFree.textContent = `${formatCapacity(disk.freeBytes)} free`;
  const channelLabel =
    filesData.room.kind === 'channel'
      ? `#${filesData.room.displayName}`
      : 'This conversation';
  filesDiskChannelLabel.textContent = `${formatCapacity(filesData.channelBytes)} in ${channelLabel}`;
  filesDiskOtherLabel.textContent = `${formatCapacity(Math.max(0, disk.usedBytes - filesData.channelBytes))} other data`;
  filesDiskFreeLabel.textContent = `${formatCapacity(disk.freeBytes)} free`;
  filesDiskCaption.textContent = `${formatCapacity(disk.usedBytes)} used of ${formatCapacity(
    disk.usedBytes + disk.freeBytes,
  )} on the uploads volume.`;
  filesDiskBar.setAttribute(
    'aria-label',
    `Disk: ${formatCapacity(disk.usedBytes)} used, ${formatCapacity(disk.freeBytes)} available, ${formatCapacity(
      filesData.channelBytes,
    )} in this channel`,
  );
}

function renderFilesList(): void {
  filesList.replaceChildren();
  if (!filesData) {
    filesList.append(h('div', 'files-empty', 'Loading channel files…'));
    return;
  }
  const visible = visibleChannelFiles();
  if (visible.length === 0) {
    const empty = h('div', 'files-empty');
    empty.append(fileTypeIcon('other'));
    const message = filesData.files.length === 0
      ? 'No files have been shared in this channel yet.'
      : 'No files match this search.';
    empty.append(h('span', '', message));
    filesList.append(empty);
    return;
  }
  for (const file of visible) {
    const row = h('div', 'files-row');
    row.dataset.fileId = file.id;
    row.setAttribute('role', 'listitem');
    if (filesSelection.has(file.id)) row.classList.add('selected');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'files-row-check';
    check.checked = filesSelection.has(file.id);
    check.disabled = !file.canDelete || filesBusy;
    check.setAttribute('aria-label', `Select ${file.filename}`);
    if (!file.canDelete) {
      check.title = 'Only the uploader, a channel owner or an admin can delete this file.';
    }
    check.addEventListener('change', () => {
      if (check.checked) filesSelection.add(file.id);
      else filesSelection.delete(file.id);
      syncFileRows();
    });

    const fileUrl = safeRenderUrl(file.url);
    const main = h('div', 'files-row-main');
    const thumb = h('div', 'files-thumb');
    if (channelFileKind(file) === 'image') {
      const image = document.createElement('img');
      image.src = fileUrl ?? '';
      image.alt = '';
      image.loading = 'lazy';
      thumb.append(image);
    } else {
      thumb.append(fileTypeIcon(channelFileKind(file)));
    }

    const copy = h('div', 'files-row-copy');
    const name = document.createElement('a');
    name.className = 'files-name';
    if (fileUrl) name.href = fileUrl;
    name.target = '_blank';
    name.rel = 'noopener';
    name.title = file.filename;
    name.textContent = file.filename;
    const meta = h('span', 'files-meta');
    const author = h('strong', '', `@${file.author.username}`);
    meta.append(
      author,
      document.createTextNode(
        ` · ${formatDateTime(file.createdAt)} · ${formatBytes(file.size)}`,
      ),
    );
    copy.append(name, meta);
    main.append(thumb, copy);
    main.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('a, button, input')) return;
      if (!file.canDelete) return;
      if (filesSelection.has(file.id)) filesSelection.delete(file.id);
      else filesSelection.add(file.id);
      syncFileRows();
    });

    const open = document.createElement('a');
    open.className = 'files-open';
    if (fileUrl) open.href = fileUrl;
    open.target = '_blank';
    open.rel = 'noopener';
    open.title = `Open ${file.filename}`;
    open.setAttribute('aria-label', `Open ${file.filename}`);
    open.textContent = '↗';

    row.append(check, main, open);
    filesList.append(row);
  }
}

function renderFiles(): void {
  if (!filesData) {
    filesSubtitle.textContent = 'Loading channel files…';
    renderFilesList();
    updateFilesControls();
    return;
  }
  const count = filesData.files.length;
  filesSubtitle.textContent = `${filesRoomLabel(filesData)} · ${count} ${
    count === 1 ? 'file' : 'files'
  } · ${formatCapacity(filesData.channelBytes)}`;
  renderFilesDisk();
  renderFilesList();
  updateFilesControls();
}

function applyFilesFilter(): void {
  reconcileFilesSelection();
  renderFilesList();
  updateFilesControls();
}

async function loadFiles(roomId: string): Promise<void> {
  try {
    const surface = await api<ChannelFilesSurface>(
      `/api/rooms/${encodeURIComponent(roomId)}/files`,
    );
    if (filesModal.hidden || state.room?.id !== roomId) return;
    filesData = surface;
    reconcileFilesSelection();
    renderFiles();
  } catch (error) {
    if (filesModal.hidden || state.room?.id !== roomId) return;
    filesData = undefined;
    filesSubtitle.textContent = 'Files could not be loaded';
    filesList.replaceChildren();
    setFilesStatus(error instanceof Error ? error.message : 'could not load files');
    updateFilesControls();
  }
}

async function openFiles(): Promise<void> {
  const room = state.room;
  if (!room) return;
  filesData = undefined;
  filesSelection = new Set();
  filesQuery = '';
  filesKind = 'all';
  filesPending = [];
  filesBusy = false;
  filesSearch.value = '';
  filesType.value = 'all';
  filesSelectAll.checked = false;
  filesSelectAll.indeterminate = false;
  setFilesStatus('');
  filesDiskFree.textContent = '—';
  filesDiskChannel.style.width = '0%';
  filesDiskOther.style.width = '0%';
  filesDiskCaption.textContent = '';
  filesDiskBar.hidden = false;
  if (filesDiskLegend) filesDiskLegend.hidden = false;
  filesDiskUnavailable.hidden = true;
  renderFiles();
  openModal(filesModal);
  await loadFiles(room.id);
}

function openFilesConfirm(): void {
  if (!filesData || filesBusy) return;
  const files = filesData.files.filter((file) => filesSelection.has(file.id));
  if (files.length === 0) return;
  filesPending = files.map((file) => file.id);
  const names = files.slice(0, 3).map((file) => `“${file.filename}”`).join(', ');
  const more = files.length > 3 ? ` and ${files.length - 3} more` : '';
  filesConfirmText.textContent = `Delete ${files.length} ${
    files.length === 1 ? 'file' : 'files'
  } from ${filesRoomLabel(filesData)} (${names}${more})? This removes ${
    files.length === 1 ? 'it' : 'them'
  } from the channel and from any message that carries ${
    files.length === 1 ? 'it' : 'them'
  }; the message text stays. This cannot be undone.`;
  filesConfirmSubmit.textContent = files.length === 1 ? 'Delete file' : `Delete ${files.length} files`;
  filesConfirmSubmit.disabled = false;
  openModal(filesConfirmModal);
  filesConfirmSubmit.focus();
}

async function executeFilesDelete(): Promise<void> {
  const room = filesData?.room;
  const ids = [...filesPending];
  if (!room || ids.length === 0 || filesBusy) return;
  filesBusy = true;
  filesConfirmSubmit.disabled = true;
  filesConfirmSubmit.textContent = 'Deleting…';
  try {
    const result = await api<{ deleted: number }>(
      `/api/rooms/${encodeURIComponent(room.id)}/files`,
      { method: 'DELETE', body: JSON.stringify({ ids }) },
    );
    closeModal(filesConfirmModal);
    filesSelection.clear();
    setFilesStatus('');
    showToast(
      `${result.deleted} ${result.deleted === 1 ? 'file' : 'files'} deleted.`,
    );
    await loadFiles(room.id);
  } catch (error) {
    closeModal(filesConfirmModal);
    if (!filesModal.hidden) {
      setFilesStatus(error instanceof Error ? error.message : 'could not delete the files');
    }
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'the delete failed');
    }
  } finally {
    filesBusy = false;
    filesPending = [];
    filesConfirmSubmit.disabled = false;
    filesConfirmSubmit.textContent = 'Delete files';
    updateFilesControls();
  }
}

function selectAllVisibleFiles(selected: boolean): void {
  for (const file of visibleChannelFiles()) {
    if (!file.canDelete) continue;
    if (selected) filesSelection.add(file.id);
    else filesSelection.delete(file.id);
  }
  syncFileRows();
}

/* ------------------------------------------------------------------- prune */

function pruneBoundary(dateValue: string, timeValue: string, edge: 'start' | 'end'): string | null {
  if (!dateValue) return null;
  const [year, month, day] = dateValue.split('-').map(Number);
  const [hour, minute] = (timeValue || (edge === 'start' ? '00:00' : '23:59')).split(':').map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    [year, month, day, hour, minute].some((part) => !Number.isFinite(part))
  ) {
    return null;
  }
  const value =
    edge === 'start'
      ? new Date(year, month - 1, day, hour, minute, 0, 0)
      : new Date(year, month - 1, day, hour, minute, 59, 999);
  return Number.isNaN(value.getTime()) ? null : value.toISOString();
}

function pruneInstantLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

function currentPruneDraft(): { draft?: PruneDraft; problem?: string } {
  const newest = pruneBoundary(pruneNewerDate.value, pruneNewerTime.value, 'start');
  const oldest = pruneBoundary(pruneOlderDate.value, pruneOlderTime.value, 'end');
  if (newest && oldest && newest > oldest) {
    return { problem: 'Newer than must be before Older than.' };
  }
  return {
    draft: {
      newest,
      oldest,
      inclusive: pruneInclusive.checked,
      userIds: [...pruneSelection],
      filesOnly: pruneFilesOnly.checked,
    },
  };
}

function setPruneStatus(message: string): void {
  pruneStatus.textContent = message;
  pruneStatus.hidden = message.length === 0;
}

function updatePruneTimeState(): void {
  // The time boxes stay at `--:--` until a date is chosen. The effective
  // default is the start of the newer day / end of the older day, so show that explicitly
  // once a date exists rather than making the user guess.
  if (pruneNewerDate.value === '') pruneNewerTime.value = '';
  else if (pruneNewerTime.value === '') pruneNewerTime.value = '00:00';
  if (pruneOlderDate.value === '') pruneOlderTime.value = '';
  else if (pruneOlderTime.value === '') pruneOlderTime.value = '23:59';
  pruneNewerTime.disabled = pruneNewerDate.value === '';
  pruneOlderTime.disabled = pruneOlderDate.value === '';
}

function pruneSelectionNames(): string[] {
  return [...pruneSelection]
    .map((id) => pruneData?.authors.find((author) => author.id === id)?.displayName)
    .filter((name): name is string => Boolean(name));
}

function pruneActionCount(): number | undefined {
  const { draft, problem } = currentPruneDraft();
  if (!draft || problem || !prunePreview) return undefined;
  return draft.filesOnly ? prunePreview.files : prunePreview.count;
}

function pruneWarningTextFor(count: number | undefined): string {
  const room = pruneData?.room;
  if (!room) return 'Loading the channel’s messages…';
  const { draft, problem } = currentPruneDraft();
  if (!draft || problem) return problem ?? 'Choose a valid date range.';
  if (count === undefined) return 'Checking what this would match…';
  const names = pruneSelectionNames();
  const from = names.length > 0 ? ` from ${names.join(', ')}` : '';

  if (draft.filesOnly) {
    if (count === 0) return 'No attached files match this filter.';
    const files = `${count} attached ${count === 1 ? 'file' : 'files'}`;
    const messages = prunePreview ? prunePreview.count : count;
    return `This will remove ${files} from ${messages} ${
      messages === 1 ? 'message' : 'messages'
    } in #${room.displayName} and keep the message text${from}.`;
  }

  if (count === 0) return 'No messages match this filter.';
  const noun = `${count} ${count === 1 ? 'message' : 'messages'}`;
  let text: string;
  if (draft.newest && draft.oldest) {
    text = `This will delete ${noun} in #${room.displayName} sent between ${pruneInstantLabel(
      draft.newest,
    )} and ${pruneInstantLabel(draft.oldest)}${from}.`;
  } else if (draft.newest) {
    text = `This will delete ${noun} in #${room.displayName} sent after ${pruneInstantLabel(
      draft.newest,
    )}${from}.`;
  } else if (draft.oldest) {
    text = `This will delete ${noun} in #${room.displayName} sent before ${pruneInstantLabel(
      draft.oldest,
    )}${from}.`;
  } else {
    text = `This will delete all ${noun} in #${room.displayName}${from}.`;
  }
  return text;
}

function updatePruneUi(): void {
  updatePruneTimeState();
  const { draft, problem } = currentPruneDraft();
  const count = draft && !problem ? pruneActionCount() : undefined;
  pruneWarningText.textContent = pruneWarningTextFor(count);
  const ready = Boolean(pruneData) && !problem && count !== undefined && count > 0 && !pruneBusy;
  pruneSubmit.disabled = !ready;
}

function schedulePrunePreview(delay = 160): void {
  if (prunePreviewTimer !== undefined) window.clearTimeout(prunePreviewTimer);
  prunePreview = undefined;
  prunePreviewSeq += 1;
  const seq = prunePreviewSeq;
  updatePruneUi();
  if (!pruneData) return;
  prunePreviewTimer = window.setTimeout(() => {
    prunePreviewTimer = undefined;
    void runPrunePreview(seq);
  }, delay);
}

async function runPrunePreview(seq: number): Promise<void> {
  const room = pruneData?.room;
  const { draft, problem } = currentPruneDraft();
  if (!room || !draft || problem) {
    updatePruneUi();
    return;
  }
  try {
    const result = await api<PruneResult>(`/api/rooms/${encodeURIComponent(room.id)}/prune`, {
      method: 'POST',
      body: JSON.stringify({ ...draft, preview: true }),
    });
    if (seq !== prunePreviewSeq || pruneModal.hidden) return;
    prunePreview = result;
    setPruneStatus('');
  } catch (error) {
    if (seq !== prunePreviewSeq) return;
    prunePreview = undefined;
    setPruneStatus(error instanceof Error ? error.message : 'could not count the matching messages');
  }
  updatePruneUi();
}

function renderPruneChips(): void {
  pruneUserChips.replaceChildren();
  for (const id of pruneSelection) {
    const author = pruneData?.authors.find((entry) => entry.id === id);
    if (!author) continue;
    const chip = h('span', 'prune-chip');
    chip.append(h('span', 'prune-chip-name', author.displayName));
    const remove = h('button', 'prune-chip-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Stop filtering to ${author.displayName}`);
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      pruneSelection.delete(id);
      renderPruneChips();
      schedulePrunePreview();
      pruneUserSearch.focus();
    });
    chip.append(remove);
    pruneUserChips.append(chip);
  }
}

function renderPruneAuthors(): void {
  const query = pruneUserSearch.value.trim().toLowerCase();
  pruneMatches = (pruneData?.authors ?? []).filter((author) => {
    if (pruneSelection.has(author.id)) return false;
    return (
      query.length === 0 ||
      author.displayName.toLowerCase().includes(query) ||
      author.username.toLowerCase().includes(query)
    );
  });
  pruneUserMenu.replaceChildren();
  if (pruneMatches.length === 0) {
    pruneUserMenu.hidden = true;
    pruneUserSearch.setAttribute('aria-expanded', 'false');
    return;
  }
  if (pruneActiveIndex >= pruneMatches.length) pruneActiveIndex = pruneMatches.length - 1;
  if (query.length > 0 && pruneActiveIndex < 0) pruneActiveIndex = 0;
  pruneMatches.forEach((author, index) => {
    const option = h('button', 'prune-user-option');
    option.type = 'button';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', index === pruneActiveIndex ? 'true' : 'false');
    if (index === pruneActiveIndex) option.classList.add('active');

    const avatar = h('span', 'prune-user-avatar');
    const authorAvatarUrl = safeRenderUrl(author.avatarUrl);
    if (authorAvatarUrl) {
      const image = document.createElement('img');
      image.src = authorAvatarUrl;
      image.alt = '';
      avatar.append(image);
      avatar.classList.add('has-avatar-image');
    } else {
      avatar.textContent = (author.displayName || author.username).slice(0, 1).toUpperCase();
      avatar.style.backgroundColor = author.avatarColor;
    }
    const copy = h('span', 'prune-user-copy');
    copy.append(
      h('span', 'prune-user-name', author.displayName),
      h('span', 'prune-user-meta', `@${author.username} · ${author.count} ${
        author.count === 1 ? 'message' : 'messages'
      }`),
    );
    option.append(avatar, copy);
    option.addEventListener('mousedown', (event) => event.preventDefault());
    option.addEventListener('click', (event) => {
      event.stopPropagation();
      selectPruneAuthor(author);
    });
    pruneUserMenu.append(option);
  });
  const show = document.activeElement === pruneUserSearch || query.length > 0;
  pruneUserMenu.hidden = !show;
  pruneUserSearch.setAttribute('aria-expanded', show ? 'true' : 'false');
}

function selectPruneAuthor(author: PruneAuthor): void {
  pruneSelection.add(author.id);
  pruneUserSearch.value = '';
  pruneActiveIndex = -1;
  // Focus first: a programmatic option click can move focus to the button, and that
  // focus change would otherwise reopen the menu after we close it.
  pruneUserSearch.focus();
  renderPruneChips();
  renderPruneAuthors();
  pruneUserMenu.hidden = true;
  pruneUserSearch.setAttribute('aria-expanded', 'false');
  schedulePrunePreview();
}

function movePruneAuthorSelection(direction: number): void {
  if (pruneMatches.length === 0) return;
  const next = pruneActiveIndex + direction;
  pruneActiveIndex = next < 0 ? pruneMatches.length - 1 : next >= pruneMatches.length ? 0 : next;
  renderPruneAuthors();
  const option = pruneUserMenu.children[pruneActiveIndex];
  if (option instanceof HTMLElement) option.scrollIntoView({ block: 'nearest' });
}

async function openPrune(): Promise<void> {
  const room = state.room;
  if (!room || room.kind !== 'channel') return;
  pruneData = undefined;
  pruneSelection = new Set();
  prunePreview = undefined;
  prunePending = undefined;
  pruneBusy = false;
  pruneClearBusy = false;
  pruneClearMemory.disabled = false;
  pruneClearMemory.textContent = 'Clear AI Memory';
  prunePreviewSeq += 1;
  pruneNewerDate.value = '';
  pruneNewerTime.value = '';
  pruneOlderDate.value = '';
  pruneOlderTime.value = '';
  pruneInclusive.checked = false;
  pruneFilesOnly.checked = false;
  pruneUserSearch.value = '';
  pruneActiveIndex = -1;
  pruneMatches = [];
  pruneUserMenu.hidden = true;
  pruneUserChips.replaceChildren();
  setPruneStatus('');
  updatePruneTimeState();
  pruneSubmit.disabled = true;
  openModal(pruneModal);
  const card = pruneModal.querySelector<HTMLElement>('.modal-card');
  if (card) card.scrollTop = 0;
  updatePruneUi();
  try {
    const surface = await api<PruneSurface>(`/api/rooms/${encodeURIComponent(room.id)}/prune`);
    if (state.room?.id !== room.id || pruneModal.hidden) return;
    pruneData = surface;
    pruneUserSearch.placeholder = pruneData.authors.length > 0 ? 'Search people' : 'No messages to filter';
    renderPruneChips();
    renderPruneAuthors();
    schedulePrunePreview(0);
  } catch (error) {
    closeModal(pruneModal);
    handleApiError(error, 'could not open message pruning');
  }
}

function openPruneClearConfirm(): void {
  const room = pruneData?.room ?? state.room;
  if (!room || pruneClearBusy) return;
  pruneClearConfirmText.textContent = `This will make the model forget what it knows about this chat session in #${room.displayName}. The room’s messages and files stay.`;
  pruneClearConfirmSubmit.textContent = 'Clear AI Memory';
  pruneClearConfirmSubmit.disabled = false;
  openModal(pruneClearConfirmModal);
  pruneClearConfirmSubmit.focus();
}

async function executePruneClear(): Promise<void> {
  const room = pruneData?.room ?? state.room;
  if (!room || pruneClearBusy) return;
  pruneClearBusy = true;
  pruneClearConfirmSubmit.disabled = true;
  pruneClearConfirmSubmit.textContent = 'Clearing…';
  try {
    const message = await clearRoomAiMemory(room.id);
    closeModal(pruneClearConfirmModal);
    closeModal(pruneModal);
    showToast(message);
  } catch (error) {
    closeModal(pruneClearConfirmModal);
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not clear the room AI summary');
    } else {
      setPruneStatus(error instanceof Error ? error.message : 'could not clear the room AI summary');
    }
  } finally {
    pruneClearBusy = false;
    pruneClearConfirmSubmit.disabled = false;
    pruneClearConfirmSubmit.textContent = 'Clear AI Memory';
  }
}

function openPruneConfirm(): void {
  const room = pruneData?.room;
  const { draft, problem } = currentPruneDraft();
  const count = pruneActionCount();
  if (!room || !draft || problem || count === undefined || count === 0 || pruneBusy) return;
  prunePending = draft;
  const noun = `${count} ${draft.filesOnly ? (count === 1 ? 'attached file' : 'attached files') : count === 1 ? 'message' : 'messages'}`;
  pruneConfirmText.textContent = draft.filesOnly
    ? `Remove ${noun} from #${room.displayName}? The messages stay, the files do not. This cannot be undone.`
    : `Delete ${noun} from #${room.displayName}? This cannot be undone.`;
  pruneConfirmSubmit.textContent = draft.filesOnly ? 'Yes, remove them' : 'Yes, prune them';
  pruneConfirmSubmit.disabled = false;
  openModal(pruneConfirmModal);
  pruneConfirmSubmit.focus();
}

async function executePrune(): Promise<void> {
  const draft = prunePending;
  const room = pruneData?.room;
  if (!draft || !room || pruneBusy) return;
  pruneBusy = true;
  pruneConfirmSubmit.disabled = true;
  pruneConfirmSubmit.textContent = draft.filesOnly ? 'Removing…' : 'Pruning…';
  try {
    const result = await api<PruneResult>(`/api/rooms/${encodeURIComponent(room.id)}/prune`, {
      method: 'POST',
      body: JSON.stringify({ ...draft, preview: false }),
    });
    closeModal(pruneConfirmModal);
    closeModal(pruneModal);
    const changed = draft.filesOnly ? result.files : result.count;
    if (changed === 0) {
      showToast('No messages matched; nothing was changed.');
    } else {
      const noun = draft.filesOnly
        ? `${result.files} ${result.files === 1 ? 'file' : 'files'}`
        : `${result.count} ${result.count === 1 ? 'message' : 'messages'}`;
      showToast(
        `${noun} ${draft.filesOnly ? 'removed' : 'pruned'} from #${room.displayName}.`,
      );
    }
    if (state.room?.id === room.id) void reloadActiveRoomMessages();
  } catch (error) {
    closeModal(pruneConfirmModal);
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'the prune failed');
    } else {
      setPruneStatus(error instanceof Error ? error.message : 'the prune failed');
    }
  } finally {
    pruneBusy = false;
    pruneConfirmSubmit.disabled = false;
    pruneConfirmSubmit.textContent = draft?.filesOnly ? 'Yes, remove them' : 'Yes, prune them';
    prunePending = undefined;
    updatePruneUi();
  }
}

async function reloadActiveRoomMessages(): Promise<void> {
  const room = state.room;
  if (!room) return;
  try {
    const liveSequenceAtFetch = liveMessageFrame;
    const response = await api<{ messages: Message[]; hasMore: boolean }>(
      `/api/rooms/${encodeURIComponent(room.id)}/messages?limit=50`,
    );
    if (state.room?.id !== room.id) return;
    state.messages = mergeMessageHistory(response.messages, liveMessagesSince(liveSequenceAtFetch));
    state.hasMore = response.hasMore;
    rerenderPreservingScroll();
  } catch {
    // The next room open, or the socket's own refresh, corrects the list.
  }
}

const CATCH_UP_MESSAGE_LIMIT = 50;

/**
 * Reconcile the open room after a gap (socket reconnect, returning to the tab, or the
 * first connection after the initial history load). The latest page is merged with the
 * history already on screen so older loaded messages survive and frames that arrive
 * during the fetch are not lost. A gap larger than one page replaces the list instead.
 */
async function catchUpActiveRoomMessages(): Promise<void> {
  const room = state.room;
  if (!room) return;
  const liveSequenceAtFetch = liveMessageFrame;
  try {
    const response = await api<{ messages: Message[]; hasMore: boolean }>(
      `/api/rooms/${encodeURIComponent(room.id)}/messages?limit=${CATCH_UP_MESSAGE_LIMIT}`,
    );
    if (state.room?.id !== room.id) return;
    const page = response.messages;
    const pageIds = new Set(page.map((message) => message.id));
    const overlapsExisting = state.messages.some((message) => pageIds.has(message.id));
    const wasFollowing = followLatest;
    if (state.messages.length === 0) {
      state.messages = mergeMessageHistory(page, liveMessagesSince(liveSequenceAtFetch));
      state.hasMore = response.hasMore;
    } else if (overlapsExisting) {
      state.messages = mergeMessageHistory(page, state.messages);
    } else {
      state.messages = mergeMessageHistory(page, liveMessagesSince(liveSequenceAtFetch));
      state.hasMore = response.hasMore;
    }
    if (wasFollowing) scrollToBottom();
    else rerenderPreservingScroll();
    if (document.visibilityState === 'visible') void markRoomRead(room.id);
  } catch {
    // The next room open or socket reconnect tries again.
  }
}

let catchUpRunning = false;
let catchUpQueued = false;

/**
 * After any connection or visibility gap, resync the room list (unread badges and
 * memberships) and the open room's messages. Cleanup/runs are serialized so a quick
 * reconnect plus visibility event cannot fetch the same history twice in parallel.
 */
async function catchUpWorkspace(): Promise<void> {
  if (!state.user || state.stopping) return;
  if (catchUpRunning) {
    catchUpQueued = true;
    return;
  }
  catchUpRunning = true;
  try {
    do {
      catchUpQueued = false;
      await refreshRoomsFromServer();
      await catchUpActiveRoomMessages();
    } while (catchUpQueued && !state.stopping && state.user);
  } finally {
    catchUpRunning = false;
  }
}

/* ------------------------------------------------------------------ members */

function setMembersStatus(message: string): void {
  membersStatus.textContent = message;
  membersStatus.hidden = !message;
}

function setAddMembersStatus(message: string): void {
  addMembersStatus.textContent = message;
  addMembersStatus.hidden = !message;
}

function setInviteStatus(message: string): void {
  inviteStatus.textContent = message;
  inviteStatus.hidden = !message;
}

/** Follow a presence frame: the roster and its filter must repaint without a reopen. */
function refreshMembersOnPresence(): void {
  if (!membersModal.hidden) renderMembers();
  if (!addMembersModal.hidden) renderAddMembers();
}

function currentRoomMember(member: RoomMember): RoomMember {
  const live = state.userStates.get(member.userId);
  return live ? { ...member, ...live, isOwner: member.isOwner } : member;
}

function visibleRoomMembers(): RoomMember[] {
  const query = membersQuery.trim().toLowerCase();
  return (membersData?.members ?? [])
    .map(currentRoomMember)
    .filter((member) => {
      if (membersPresenceFilter !== 'all' && member.status !== membersPresenceFilter) return false;
      if (!query) return true;
      return (
        member.username.toLowerCase().includes(query) ||
        member.displayName.toLowerCase().includes(query)
      );
    });
}

function membersEmptyText(total: number): string {
  if (total === 0) return 'This room has no members.';
  if (membersQuery.trim()) return 'No members match your search.';
  if (membersPresenceFilter !== 'all') {
    return `No members are ${presenceLabel(membersPresenceFilter).toLowerCase()}.`;
  }
  return 'No members match this view.';
}

function renderMembers(): void {
  const data = membersData;
  if (!data) {
    membersSubtitle.textContent = 'Loading members…';
    membersList.replaceChildren(h('div', 'empty-room', 'Loading members…'));
    membersShowing.textContent = 'Showing: 0';
    membersTotal.textContent = 'Total: 0';
    membersEmpty.hidden = true;
    membersActions.hidden = true;
    return;
  }
  const room = data.room;
  const glyph = room.kind === 'dm' ? '@' : '#';
  membersSubtitle.textContent = `${glyph}${room.displayName} · ${data.total} ${
    data.total === 1 ? 'member' : 'members'
  }`;
  membersActions.hidden = !data.canManage;

  const visible = visibleRoomMembers();
  membersShowing.textContent = `Showing: ${visible.length}`;
  membersTotal.textContent = `Total: ${data.total}`;
  membersList.replaceChildren();
  membersEmpty.hidden = visible.length > 0;
  if (visible.length === 0) {
    membersEmpty.textContent = membersEmptyText(data.total);
    return;
  }
  for (const member of visible) {
    const row = h('div', 'members-row');
    row.setAttribute('role', 'listitem');
    row.dataset.memberId = member.userId;
    const avatar = h('div', 'members-avatar');
    renderUserAvatar(avatar, {
      id: member.userId,
      username: member.username,
      displayName: member.displayName,
      avatarColor: member.avatarColor,
      avatarUrl: member.avatarUrl,
    });
    const dot = h('span', 'presence-dot presence-dot-avatar');
    dot.dataset.presenceUser = member.userId;
    dot.dataset.presence = member.status;
    dot.title = presenceLabel(member.status);
    avatar.append(dot);
    const copy = h('div', 'members-copy');
    const nameLine = h('div', 'members-name-line');
    nameLine.append(h('span', 'members-name', member.displayName));
    if (room.kind === 'channel' && member.isOwner) {
      nameLine.append(h('span', 'members-chip', 'Owner'));
    }
    if (member.userId === state.user?.id) {
      nameLine.append(h('span', 'members-chip you', 'You'));
    }
    const handle = `@${member.username}${member.statusText ? ` · ${member.statusText}` : ''}`;
    copy.append(nameLine, h('div', 'members-username', handle));
    const presence = h('span', 'members-presence', presenceLabel(member.status));
    row.append(avatar, copy, presence);
    membersList.append(row);
  }
}

async function loadMembers(roomId: string): Promise<void> {
  const seq = ++membersSeq;
  try {
    const surface = await api<RoomMembersSurface>(
      `/api/rooms/${encodeURIComponent(roomId)}/members`,
    );
    if (seq !== membersSeq || membersModal.hidden || state.room?.id !== roomId) return;
    membersData = surface;
    renderMembers();
  } catch (error) {
    if (seq !== membersSeq || membersModal.hidden || state.room?.id !== roomId) return;
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not load the members');
      return;
    }
    membersData = undefined;
    membersSubtitle.textContent = 'Members could not be loaded';
    membersList.replaceChildren();
    membersEmpty.hidden = true;
    membersActions.hidden = true;
    setMembersStatus(error instanceof Error ? error.message : 'could not load the members');
  }
}

async function openMembers(): Promise<void> {
  const room = state.room;
  if (!room) return;
  membersData = undefined;
  membersQuery = '';
  membersPresenceFilter = 'all';
  membersInvitePath = undefined;
  membersInviteExpiresAt = undefined;
  membersInviteBusy = false;
  membersSeq += 1;
  membersSearch.value = '';
  membersFilter.value = 'all';
  membersInviteUrl.value = '';
  membersInvitePanel.hidden = true;
  membersInviteButton.disabled = false;
  membersInviteButton.textContent = 'Invite link';
  membersAddButton.disabled = false;
  setMembersStatus('');
  renderMembers();
  openModal(membersModal);
  await loadMembers(room.id);
}

function inviteUrlFor(path: string): string {
  return `${location.origin}${path}`;
}

function formatInviteExpiry(iso: string): string {
  if (!iso) return 'later';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return 'later';
  }
}

function renderMembersInvite(): void {
  if (!membersInvitePath) {
    membersInvitePanel.hidden = true;
    return;
  }
  membersInvitePanel.hidden = false;
  membersInviteUrl.value = inviteUrlFor(membersInvitePath);
  const room = membersData?.room;
  const label = room ? `#${room.displayName}` : 'this channel';
  membersInviteText.textContent = `Anyone with this link can join ${label}. It expires ${formatInviteExpiry(
    membersInviteExpiresAt ?? '',
  )}.`;
}

async function copyMembersInvite(): Promise<void> {
  if (!membersInvitePath) return;
  const url = inviteUrlFor(membersInvitePath);
  try {
    await navigator.clipboard.writeText(url);
    showToast('Invite link copied.');
  } catch {
    membersInviteUrl.focus();
    membersInviteUrl.select();
    showToast('Copy failed; the link is selected in the modal.');
  }
}

async function createMembersInvite(): Promise<void> {
  const room = membersData?.room;
  if (!room || membersInviteBusy) return;
  if (membersInvitePath) {
    await copyMembersInvite();
    return;
  }
  membersInviteBusy = true;
  membersInviteButton.disabled = true;
  setMembersStatus('');
  try {
    const link = await api<RoomInviteLink>(
      `/api/rooms/${encodeURIComponent(room.id)}/invites`,
      { method: 'POST' },
    );
    membersInvitePath = link.path;
    membersInviteExpiresAt = link.expiresAt;
    renderMembersInvite();
    await copyMembersInvite();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not create the invite link');
      return;
    }
    setMembersStatus(error instanceof Error ? error.message : 'could not create the invite link');
  } finally {
    membersInviteBusy = false;
    membersInviteButton.disabled = false;
  }
}

function visibleAddMemberCandidates(): PublicUser[] {
  const current = new Set((membersData?.members ?? []).map((member) => member.userId));
  const query = addMembersQuery.trim().toLowerCase();
  return addMembersUsers.filter((user) => {
    if (current.has(user.id)) return false;
    if (!query) return true;
    return (
      user.username.toLowerCase().includes(query) || user.displayName.toLowerCase().includes(query)
    );
  });
}

function updateAddMembersSave(): void {
  const count = addMembersSelection.size;
  addMembersSave.disabled = count === 0 || addMembersBusy;
  addMembersSave.textContent = addMembersBusy
    ? 'Adding…'
    : count === 0
      ? 'Add'
      : count === 1
        ? 'Add 1 person'
        : `Add ${count} people`;
}

function renderAddMembers(): void {
  const data = membersData;
  if (!data) return;
  addMembersSubtitle.textContent = `#${data.room.displayName} · ${data.total} ${
    data.total === 1 ? 'member' : 'members'
  }`;
  addMembersList.replaceChildren();
  const candidates = visibleAddMemberCandidates();
  addMembersEmpty.hidden = candidates.length > 0;
  if (candidates.length === 0) {
    addMembersEmpty.textContent = addMembersQuery.trim()
      ? 'No people match your search.'
      : 'Everyone in the workspace is already in this channel.';
    updateAddMembersSave();
    return;
  }
  const memberIds = new Set(data.members.map((member) => member.userId));
  for (const user of candidates) {
    if (memberIds.has(user.id)) continue;
    const selected = addMembersSelection.has(user.id);
    const label = h('label', `members-pick${selected ? ' selected' : ''}`);
    const checkbox = h('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected;
    checkbox.value = user.id;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) addMembersSelection.add(user.id);
      else addMembersSelection.delete(user.id);
      label.classList.toggle('selected', checkbox.checked);
      updateAddMembersSave();
    });
    const avatar = h('span', 'members-avatar');
    renderUserAvatar(avatar, user);
    const userState = state.userStates.get(user.id);
    const dot = h('span', 'presence-dot presence-dot-avatar');
    dot.dataset.presenceUser = user.id;
    dot.dataset.presence = userState?.status ?? 'offline';
    dot.title = userState ? presenceLabel(userState.status) : 'Offline';
    avatar.append(dot);
    const main = h('span', 'members-pick-main');
    main.append(
      h('span', 'members-pick-name', user.displayName),
      h('span', 'members-pick-username', `@${user.username}`),
    );
    label.append(checkbox, avatar, main);
    addMembersList.append(label);
  }
  updateAddMembersSave();
}

async function loadAddMembers(): Promise<void> {
  const seq = ++addMembersSeq;
  try {
    const response = await api<{ users: PublicUser[] }>('/api/users');
    if (seq !== addMembersSeq || addMembersModal.hidden) return;
    addMembersUsers = response.users;
    renderAddMembers();
  } catch (error) {
    if (seq !== addMembersSeq || addMembersModal.hidden) return;
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not load people');
      return;
    }
    addMembersList.replaceChildren();
    addMembersEmpty.hidden = false;
    addMembersEmpty.textContent = 'People could not be loaded.';
    setAddMembersStatus(error instanceof Error ? error.message : 'could not load people');
  }
}

async function openAddMembers(): Promise<void> {
  if (!membersData?.canManage) return;
  addMembersUsers = [];
  addMembersQuery = '';
  addMembersSelection = new Set();
  addMembersBusy = false;
  addMembersSeq += 1;
  addMembersSearch.value = '';
  setAddMembersStatus('');
  addMembersEmpty.hidden = true;
  addMembersList.replaceChildren(h('div', 'empty-room', 'Loading people…'));
  addMembersSubtitle.textContent = `#${membersData.room.displayName}`;
  updateAddMembersSave();
  openModal(addMembersModal);
  await loadAddMembers();
}

async function saveAddMembers(): Promise<void> {
  const room = membersData?.room;
  const userIds = [...addMembersSelection];
  if (!room || addMembersModal.hidden || addMembersBusy || userIds.length === 0) return;
  addMembersBusy = true;
  setAddMembersStatus('');
  updateAddMembersSave();
  try {
    const surface = await api<RoomMembersSurface & { added?: number }>(
      `/api/rooms/${encodeURIComponent(room.id)}/members`,
      { method: 'POST', body: JSON.stringify({ userIds }) },
    );
    const added = surface.added ?? userIds.length;
    membersData = surface;
    closeModal(addMembersModal);
    membersQuery = '';
    membersPresenceFilter = 'all';
    membersSearch.value = '';
    membersFilter.value = 'all';
    renderMembers();
    showToast(
      `${added} ${added === 1 ? 'person' : 'people'} added to ${room.kind === 'dm' ? '@' : '#'}${
        room.displayName
      }.`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not add people');
      return;
    }
    setAddMembersStatus(error instanceof Error ? error.message : 'could not add people');
  } finally {
    addMembersBusy = false;
    updateAddMembersSave();
  }
}

function inviteTokenFromPath(): string | undefined {
  const match = /^\/join\/([^/]+)\/?$/.exec(location.pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return undefined;
  }
}

function renderInviteContext(): void {
  const context = inviteContext;
  if (!context) return;
  const room = context.room;
  inviteRoom.hidden = false;
  inviteRoomAvatar.textContent = '#';
  inviteRoomAvatar.style.backgroundColor = colorFromString(room.name);
  inviteRoomName.textContent = `#${room.displayName}`;
  inviteRoomMeta.textContent = `${room.isPrivate ? 'Private channel' : 'Public channel'} · ${
    room.memberCount
  } ${room.memberCount === 1 ? 'member' : 'members'}`;
  inviteTopic.textContent = room.topic ?? '';
  inviteTopic.hidden = !room.topic;
  if (context.alreadyMember) {
    inviteCopy.textContent = `You're already a member of #${room.displayName}.`;
    inviteJoin.textContent = 'Open channel';
  } else {
    inviteCopy.textContent = `You've been invited to join #${room.displayName}. This link expires ${formatInviteExpiry(
      context.expiresAt,
    )}.`;
    inviteJoin.textContent = 'Join channel';
  }
  inviteActions.hidden = false;
  inviteJoin.disabled = false;
  window.setTimeout(() => inviteJoin.focus(), 0);
}

async function openInviteFromLink(token: string): Promise<void> {
  const seq = ++inviteSeq;
  inviteContext = undefined;
  inviteToken = token;
  inviteBusy = false;
  inviteRoom.hidden = true;
  inviteTopic.hidden = true;
  inviteActions.hidden = true;
  inviteCopy.textContent = 'Looking up this invite link…';
  setInviteStatus('');
  openModal(inviteModal);
  // Keep the invite path in the address bar until the person decides, so a reload
  // reopens the same landing instead of silently dropping the token.
  history.replaceState(null, '', `/join/${encodeURIComponent(token)}`);
  try {
    const context = await api<InviteContext>(
      `/api/invites/${encodeURIComponent(token)}`,
    );
    if (seq !== inviteSeq || inviteModal.hidden) return;
    inviteContext = context;
    renderInviteContext();
  } catch (error) {
    if (seq !== inviteSeq) return;
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not open the invite');
      return;
    }
    closeModal(inviteModal);
    showToast(
      error instanceof ApiError && error.status === 404
        ? 'This invite link is not valid or has expired.'
        : error instanceof Error
          ? error.message
          : 'The invite link could not be opened.',
    );
  }
}

async function joinInvite(): Promise<void> {
  const context = inviteContext;
  const token = inviteToken;
  if (!context || !token || inviteBusy) return;
  inviteBusy = true;
  inviteJoin.disabled = true;
  inviteJoin.textContent = context.alreadyMember ? 'Opening…' : 'Joining…';
  setInviteStatus('');
  try {
    let roomId = context.room.id;
    if (!context.alreadyMember) {
      const response = await api<{ room: Room; joined: boolean }>(
        `/api/invites/${encodeURIComponent(token)}/join`,
        { method: 'POST' },
      );
      roomId = response.room.id;
    }
    await loadRooms();
    const room = state.rooms.find((entry) => entry.id === roomId);
    if (!room) throw new Error('the channel could not be opened');
    closeModal(inviteModal);
    await selectRoom(room, false);
    showToast(
      context.alreadyMember
        ? `You're already in #${room.displayName}.`
        : `You joined #${room.displayName}.`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      handleApiError(error, 'could not join the channel');
      return;
    }
    setInviteStatus(error instanceof Error ? error.message : 'could not join the channel');
  } finally {
    inviteBusy = false;
    inviteJoin.disabled = false;
    inviteJoin.textContent = inviteContext?.alreadyMember ? 'Open channel' : 'Join channel';
  }
}

/* -------------------------------------------------------------- image viewer */

type ImageViewerMode = 'fit' | 'custom';

const IMAGE_VIEWER_EPSILON = 1e-4;
const IMAGE_VIEWER_PAN_STEP = 48;

let imageViewerToken = 0;
let imageViewerOpener: HTMLElement | undefined;
let imageViewerMode: ImageViewerMode = 'fit';
let imageViewerFit = 0;
let imageViewerNatural: ImageViewerSize = { width: 0, height: 0 };
let imageViewerRotation: ImageViewerRotation = 0;
let imageViewerTransform: ImageViewerTransform = { scale: 1, x: 0, y: 0 };
let imageViewerInerted: Array<{ element: HTMLElement; wasInert: boolean }> = [];
let imageViewerPointers = new Map<number, ImageViewerPoint>();
let imageViewerPinch:
  | { distance: number; midpoint: ImageViewerPoint }
  | undefined;
let imageViewerDragging = false;
let imageViewerDragMoved = false;
let imageViewerTravel = 0;
let imageViewerPressedBackdrop = false;

function imageViewerStageSize(): ImageViewerSize {
  const rect = imageViewerStage.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

function imageViewerPoint(clientX: number, clientY: number): ImageViewerPoint {
  const rect = imageViewerStage.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function imageViewerReady(): boolean {
  return imageViewerNatural.width > 0 && imageViewerFit > 0;
}

function imageViewerDisplaySize(): ImageViewerSize {
  return imageViewerRotatedSize(imageViewerNatural, imageViewerRotation);
}

function imageViewerCanPan(): boolean {
  if (!imageViewerReady()) return false;
  const stage = imageViewerStageSize();
  const display = imageViewerDisplaySize();
  return (
    display.width * imageViewerTransform.scale > stage.width + 0.5 ||
    display.height * imageViewerTransform.scale > stage.height + 0.5
  );
}

function imageViewerUpdateControls(): void {
  const ready = imageViewerReady();
  const scale = imageViewerTransform.scale;
  imageViewerZoomOut.disabled = !ready || scale <= imageViewerFit + IMAGE_VIEWER_EPSILON;
  imageViewerZoomIn.disabled = !ready || scale >= IMAGE_VIEWER_MAX_SCALE - IMAGE_VIEWER_EPSILON;
  imageViewerFitButton.disabled = !ready;
  imageViewerActual.disabled = !ready || Math.abs(scale - 1) < IMAGE_VIEWER_EPSILON;
  imageViewerRotateLeft.disabled = !ready;
  imageViewerRotateRight.disabled = !ready;
  imageViewerLevel.textContent = ready ? `${Math.round(scale * 100)}%` : '—';
  imageViewerStage.classList.toggle('can-pan', ready && imageViewerCanPan());
}

function imageViewerApplyTransform(): void {
  imageViewerStage.style.setProperty('--image-viewer-scale', String(imageViewerTransform.scale));
  imageViewerStage.style.setProperty('--image-viewer-x', `${imageViewerTransform.x}px`);
  imageViewerStage.style.setProperty('--image-viewer-y', `${imageViewerTransform.y}px`);
  imageViewerStage.style.setProperty('--image-viewer-rotation', `${imageViewerRotation}deg`);
  imageViewerUpdateControls();
}

function imageViewerStoreTransform(next: ImageViewerTransform): void {
  imageViewerTransform = next;
  imageViewerMode = next.scale <= imageViewerFit + IMAGE_VIEWER_EPSILON ? 'fit' : 'custom';
  imageViewerApplyTransform();
}

function imageViewerZoomTo(targetScale: number, anchor?: ImageViewerPoint): void {
  if (!imageViewerReady()) return;
  const stage = imageViewerStageSize();
  imageViewerStoreTransform(
    zoomImageViewer(
      imageViewerTransform,
      targetScale,
      anchor ?? { x: stage.width / 2, y: stage.height / 2 },
      stage,
      imageViewerDisplaySize(),
      imageViewerFit,
    ),
  );
}

function imageViewerZoomBy(factor: number, anchor?: ImageViewerPoint): void {
  imageViewerZoomTo(imageViewerTransform.scale * factor, anchor);
}

function imageViewerFitToStage(): void {
  if (!imageViewerReady()) return;
  imageViewerMode = 'fit';
  imageViewerTransform = fitImageViewerTransform(imageViewerFit);
  imageViewerApplyTransform();
}

function imageViewerRotate(quarterTurns: number): void {
  if (!imageViewerReady()) return;
  const rotation = rotateImageViewer(imageViewerRotation, quarterTurns);
  const stage = imageViewerStageSize();
  const fit = imageViewerFitScale(stage, imageViewerNatural, rotation);
  if (!(fit > 0)) return;
  imageViewerRotation = rotation;
  imageViewerFit = fit;
  if (imageViewerMode === 'fit') {
    imageViewerTransform = fitImageViewerTransform(fit);
  } else {
    imageViewerTransform = resizeImageViewer(
      imageViewerTransform,
      fit,
      stage,
      imageViewerDisplaySize(),
    );
    if (imageViewerTransform.scale <= fit + IMAGE_VIEWER_EPSILON) {
      imageViewerMode = 'fit';
      imageViewerTransform = fitImageViewerTransform(fit);
    }
  }
  imageViewerApplyTransform();
}

function imageViewerMakeBackgroundInert(): void {
  if (imageViewerInerted.length > 0) return;
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement) || child === imageViewer) continue;
    if (child.tagName === 'SCRIPT') continue;
    imageViewerInerted.push({ element: child, wasInert: child.inert });
    child.inert = true;
  }
}

function imageViewerRestoreBackground(): void {
  for (const entry of imageViewerInerted) entry.element.inert = entry.wasInert;
  imageViewerInerted = [];
}

function imageViewerReleasePointers(): void {
  for (const pointerId of imageViewerPointers.keys()) {
    if (imageViewerStage.hasPointerCapture(pointerId)) {
      imageViewerStage.releasePointerCapture(pointerId);
    }
  }
  imageViewerPointers.clear();
  imageViewerPinch = undefined;
  imageViewerDragging = false;
  imageViewerStage.classList.remove('is-dragging');
}

function imageViewerShowFit(): void {
  const fit = imageViewerFitScale(
    imageViewerStageSize(),
    imageViewerNatural,
    imageViewerRotation,
  );
  if (!(fit > 0)) return;
  imageViewerFit = fit;
  imageViewerMode = 'fit';
  imageViewerTransform = fitImageViewerTransform(fit);
  imageViewerApplyTransform();
}

function imageViewerHandleLoad(token: number): void {
  if (token !== imageViewerToken || imageViewer.hidden) return;
  const width = imageViewerImage.naturalWidth;
  const height = imageViewerImage.naturalHeight;
  if (!(width > 0) || !(height > 0)) {
    imageViewerHandleError(token);
    return;
  }
  imageViewerNatural = { width, height };
  imageViewerImage.hidden = false;
  imageViewerStatus.hidden = true;
  imageViewerShowFit();
}

function imageViewerHandleError(token: number): void {
  if (token !== imageViewerToken || imageViewer.hidden) return;
  imageViewerNatural = { width: 0, height: 0 };
  imageViewerFit = 0;
  imageViewerImage.hidden = true;
  imageViewerStage.classList.remove('can-pan');
  imageViewerStatus.classList.add('error');
  imageViewerStatus.setAttribute('role', 'alert');
  imageViewerStatus.textContent = 'This image could not be loaded. Open the original to view it.';
  imageViewerStatus.hidden = false;
  imageViewerUpdateControls();
}

function openImageViewer(
  attachment: Pick<MessageAttachment, 'url' | 'filename'> & { downloadUrl?: string },
  opener: HTMLElement,
): void {
  if (!imageViewer.hidden) closeImageViewer({ restoreFocus: false });
  const token = ++imageViewerToken;
  imageViewerOpener = opener;
  imageViewerMode = 'fit';
  imageViewerFit = 0;
  imageViewerNatural = { width: 0, height: 0 };
  imageViewerRotation = 0;
  imageViewerTransform = { scale: 1, x: 0, y: 0 };
  imageViewerPressedBackdrop = false;
  imageViewerDragMoved = false;
  imageViewerTravel = 0;
  imageViewerReleasePointers();
  imageViewerStage.classList.remove('can-pan');

  const url = safeRenderUrl(attachment.url);
  const downloadUrl =
    safeRenderUrl(attachment.downloadUrl) ?? (url ? `${url}?download=1` : undefined);
  imageViewerTitle.textContent = attachment.filename;
  if (url) imageViewerOriginal.href = url;
  else imageViewerOriginal.removeAttribute('href');
  imageViewerOriginal.title = `Open ${attachment.filename} in a new tab`;
  if (downloadUrl) imageViewerDownload.href = downloadUrl;
  else imageViewerDownload.removeAttribute('href');
  imageViewerDownload.download = attachment.filename;
  imageViewerDownload.title = `Download ${attachment.filename}`;
  imageViewerDownload.setAttribute('aria-label', `Download ${attachment.filename}`);
  imageViewerImage.alt = attachment.filename;
  imageViewerImage.hidden = true;
  imageViewerImage.onload = null;
  imageViewerImage.onerror = null;
  imageViewerImage.removeAttribute('src');
  imageViewerStatus.classList.remove('error');
  imageViewerStatus.setAttribute('role', 'status');
  imageViewerStatus.textContent = 'Loading image…';
  imageViewerStatus.hidden = false;
  imageViewerLevel.textContent = '—';

  imageViewer.hidden = false;
  imageViewerMakeBackgroundInert();
  imageViewerUpdateControls();
  imageViewerClose.focus({ preventScroll: true });

  imageViewerImage.onload = () => imageViewerHandleLoad(token);
  imageViewerImage.onerror = () => imageViewerHandleError(token);
  imageViewerImage.src = url ?? '';
}

function closeImageViewer(options: { restoreFocus?: boolean } = {}): void {
  if (imageViewer.hidden) return;
  imageViewerToken += 1;
  imageViewerImage.onload = null;
  imageViewerImage.onerror = null;
  imageViewerImage.hidden = true;
  imageViewerImage.removeAttribute('src');
  imageViewerReleasePointers();
  imageViewerStage.classList.remove('can-pan');
  imageViewerStage.style.removeProperty('--image-viewer-scale');
  imageViewerStage.style.removeProperty('--image-viewer-x');
  imageViewerStage.style.removeProperty('--image-viewer-y');
  imageViewerStage.style.removeProperty('--image-viewer-rotation');
  imageViewerFit = 0;
  imageViewerNatural = { width: 0, height: 0 };
  imageViewerRotation = 0;
  imageViewerMode = 'fit';
  imageViewerTransform = { scale: 1, x: 0, y: 0 };
  imageViewerStatus.hidden = true;
  imageViewerStatus.classList.remove('error');
  imageViewerStatus.setAttribute('role', 'status');
  imageViewerLevel.textContent = '—';
  imageViewerOriginal.removeAttribute('href');
  imageViewerOriginal.removeAttribute('title');
  imageViewerDownload.removeAttribute('href');
  imageViewerDownload.removeAttribute('download');
  imageViewerDownload.removeAttribute('title');
  imageViewerDownload.setAttribute('aria-label', 'Download image');
  imageViewerTitle.textContent = '';
  imageViewerImage.alt = '';
  imageViewer.hidden = true;
  imageViewerRestoreBackground();
  imageViewerUpdateControls();

  const opener = imageViewerOpener;
  imageViewerOpener = undefined;
  imageViewerPressedBackdrop = false;
  imageViewerDragMoved = false;
  if (options.restoreFocus === false) return;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  else composerInput.focus({ preventScroll: true });
}

function imageViewerResize(): void {
  if (imageViewer.hidden || !imageViewerReady()) return;
  const stage = imageViewerStageSize();
  const fit = imageViewerFitScale(stage, imageViewerNatural, imageViewerRotation);
  if (!(fit > 0)) return;
  imageViewerFit = fit;
  if (imageViewerMode === 'fit') {
    imageViewerTransform = fitImageViewerTransform(fit);
  } else {
    const next = resizeImageViewer(
      imageViewerTransform,
      fit,
      stage,
      imageViewerDisplaySize(),
    );
    imageViewerTransform = next;
    if (next.scale <= fit + IMAGE_VIEWER_EPSILON) {
      imageViewerMode = 'fit';
      imageViewerTransform = fitImageViewerTransform(fit);
    }
  }
  imageViewerApplyTransform();
}

function imageViewerFocusable(): HTMLElement[] {
  return Array.from(
    imageViewer.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a[href]'),
  ).filter(
    (element) =>
      !(element instanceof HTMLButtonElement && element.disabled) &&
      element.getClientRects().length > 0,
  );
}

function imageViewerTrapTab(event: KeyboardEvent): void {
  const focusable = imageViewerFocusable();
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const index = active ? focusable.indexOf(active) : -1;
  if (index === -1) {
    event.preventDefault();
    focusable[0]?.focus();
    return;
  }
  if (event.shiftKey && index === 0) {
    event.preventDefault();
    focusable[focusable.length - 1]?.focus();
  } else if (!event.shiftKey && index === focusable.length - 1) {
    event.preventDefault();
    focusable[0]?.focus();
  }
}

function handleImageViewerKeydown(event: KeyboardEvent): boolean {
  if (imageViewer.hidden) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeImageViewer();
    return true;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key === 'Tab') {
    imageViewerTrapTab(event);
    return true;
  }
  if (!imageViewerReady()) return false;
  if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    imageViewerZoomBy(IMAGE_VIEWER_ZOOM_STEP);
    return true;
  }
  if (event.key === '-' || event.key === '_') {
    event.preventDefault();
    imageViewerZoomBy(1 / IMAGE_VIEWER_ZOOM_STEP);
    return true;
  }
  if (event.key === '0') {
    event.preventDefault();
    imageViewerFitToStage();
    return true;
  }
  if (event.key === '1') {
    event.preventDefault();
    imageViewerZoomTo(1);
    return true;
  }
  if (event.key === 'r' || event.key === 'R') {
    event.preventDefault();
    imageViewerRotate(event.key === 'R' ? -1 : 1);
    return true;
  }
  if (event.key.startsWith('Arrow')) {
    if (!imageViewerCanPan()) return false;
    let deltaX = 0;
    let deltaY = 0;
    if (event.key === 'ArrowLeft') deltaX = IMAGE_VIEWER_PAN_STEP;
    else if (event.key === 'ArrowRight') deltaX = -IMAGE_VIEWER_PAN_STEP;
    else if (event.key === 'ArrowUp') deltaY = IMAGE_VIEWER_PAN_STEP;
    else if (event.key === 'ArrowDown') deltaY = -IMAGE_VIEWER_PAN_STEP;
    else return false;
    event.preventDefault();
    imageViewerStoreTransform(
      panImageViewer(
        imageViewerTransform,
        deltaX,
        deltaY,
        imageViewerStageSize(),
        imageViewerDisplaySize(),
      ),
    );
    return true;
  }
  return false;
}

function imageViewerPinchMetrics():
  | { distance: number; midpoint: ImageViewerPoint }
  | undefined {
  const points = Array.from(imageViewerPointers.values());
  const first = points[0];
  const second = points[1];
  if (!first || !second) return undefined;
  return {
    distance: Math.hypot(second.x - first.x, second.y - first.y),
    midpoint: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
  };
}

function imageViewerPointerDown(event: PointerEvent): void {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (imageViewerPointers.size === 0) {
    imageViewerPressedBackdrop = event.target === imageViewerStage;
    imageViewerDragMoved = false;
    imageViewerTravel = 0;
  }
  if (!imageViewerReady() || imageViewerPointers.size >= 2) return;
  const point = imageViewerPoint(event.clientX, event.clientY);
  imageViewerPointers.set(event.pointerId, point);
  imageViewerStage.setPointerCapture(event.pointerId);
  if (imageViewerPointers.size === 2) {
    imageViewerDragging = false;
    imageViewerDragMoved = true;
    imageViewerPinch = imageViewerPinchMetrics();
    imageViewerStage.classList.add('is-dragging');
  } else {
    imageViewerDragging = imageViewerCanPan();
    imageViewerStage.classList.toggle('is-dragging', imageViewerDragging);
  }
}

function imageViewerPointerMove(event: PointerEvent): void {
  const previous = imageViewerPointers.get(event.pointerId);
  if (!previous) return;
  const point = imageViewerPoint(event.clientX, event.clientY);
  imageViewerPointers.set(event.pointerId, point);
  const deltaX = point.x - previous.x;
  const deltaY = point.y - previous.y;
  imageViewerTravel += Math.hypot(deltaX, deltaY);
  if (imageViewerTravel > 4) imageViewerDragMoved = true;
  if (!imageViewerReady()) return;

  if (imageViewerPointers.size >= 2) {
    const metrics = imageViewerPinchMetrics();
    if (!metrics) return;
    const before = imageViewerPinch;
    if (before) {
      let next = imageViewerTransform;
      const stage = imageViewerStageSize();
      const display = imageViewerDisplaySize();
      if (
        before.distance > 0 &&
        metrics.distance > 0 &&
        Math.abs(metrics.distance / before.distance - 1) > IMAGE_VIEWER_EPSILON
      ) {
        next = zoomImageViewer(
          next,
          next.scale * (metrics.distance / before.distance),
          before.midpoint,
          stage,
          display,
          imageViewerFit,
        );
      }
      next = panImageViewer(
        next,
        metrics.midpoint.x - before.midpoint.x,
        metrics.midpoint.y - before.midpoint.y,
        stage,
        display,
      );
      imageViewerStoreTransform(next);
    }
    imageViewerPinch = metrics;
    return;
  }

  if (imageViewerDragging) {
    imageViewerStoreTransform(
      panImageViewer(
        imageViewerTransform,
        deltaX,
        deltaY,
        imageViewerStageSize(),
        imageViewerDisplaySize(),
      ),
    );
  }
}

function imageViewerPointerEnd(event: PointerEvent): void {
  if (!imageViewerPointers.delete(event.pointerId)) return;
  if (imageViewerStage.hasPointerCapture(event.pointerId)) {
    imageViewerStage.releasePointerCapture(event.pointerId);
  }
  imageViewerPinch = undefined;
  if (imageViewerPointers.size === 1) {
    imageViewerDragging = imageViewerCanPan();
    imageViewerStage.classList.toggle('is-dragging', imageViewerDragging);
  } else if (imageViewerPointers.size === 0) {
    imageViewerDragging = false;
    imageViewerStage.classList.remove('is-dragging');
  }
}

function imageViewerWheel(event: WheelEvent): void {
  event.preventDefault();
  if (!imageViewerReady()) return;
  const stage = imageViewerStageSize();
  const scale =
    event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(stage.height, 1) : 1;
  const factor = Math.min(
    1.5,
    Math.max(1 / 1.5, Math.exp(-event.deltaY * scale * 0.0015)),
  );
  if (!Number.isFinite(factor) || Math.abs(factor - 1) < 1e-6) return;
  imageViewerZoomBy(factor, imageViewerPoint(event.clientX, event.clientY));
}

/* ------------------------------------------------------------------ modals */

function formatReadByTime(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'numeric',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
    .format(new Date(iso))
    .replace(',', '');
}

function renderReadBy(receipts: MessageReceipt[]): void {
  readByList.replaceChildren();
  readByEmpty.hidden = receipts.length > 0;
  for (const receipt of receipts) {
    const row = h('div', 'read-by-row');
    row.setAttribute('role', 'listitem');
    const avatar = h('div', 'read-by-avatar');
    renderUserAvatar(avatar, receipt.user);
    const name = h('span', 'read-by-name', receipt.user.displayName);
    const time = h('time', 'read-by-time', formatReadByTime(receipt.readAt));
    time.dateTime = receipt.readAt;
    row.append(avatar, name, time);
    readByList.append(row);
  }
}

let readByRequestSeq = 0;

async function openReadBy(message: Message): Promise<void> {
  const seq = ++readByRequestSeq;
  readByList.replaceChildren(h('div', 'empty-room', 'Loading…'));
  readByEmpty.hidden = true;
  openModal(readByModal);
  try {
    const response = await api<{ receipts: MessageReceipt[] }>(
      `/api/messages/${encodeURIComponent(message.id)}/read-receipts`,
    );
    if (seq !== readByRequestSeq || readByModal.hidden) return;
    renderReadBy(response.receipts);
  } catch (error) {
    if (seq === readByRequestSeq) {
      handleApiError(error, 'could not load read receipts');
      closeModal(readByModal);
    }
  }
}

function openModal(modal: HTMLElement): void {
  closeMiniProfile();
  modal.hidden = false;
}

function closeModal(modal: HTMLElement): void {
  if (modal === rollbackModal) {
    if (rollbackBusy || (rollbackJob && updateJobIsActive(rollbackJob))) return;
    if (rollbackPollTimer !== undefined) {
      window.clearTimeout(rollbackPollTimer);
      rollbackPollTimer = undefined;
    }
    if (state.user) void loadAdminUpdates();
  }
  if (modal === uploadModal) stopCamera();
  if (modal === readByModal) {
    readByRequestSeq += 1;
    readByList.replaceChildren();
    readByEmpty.hidden = true;
  }
  if (modal === accountModal) {
    clearAccountAvatarPreview();
    accountAvatarBusy = false;
    accountAvatarUpload.disabled = false;
    accountAvatarRemove.disabled = false;
    accountAvatarFile.value = '';
    accountCurrentPassword.value = '';
    accountNewPassword.value = '';
    accountConfirmPassword.value = '';
    accountPasswordStatus.textContent = '';
    accountPasswordStatus.classList.remove('error');
    accountRecoveryPassword.value = '';
    accountRecoveryCodes.hidden = true;
    accountRecoveryList.replaceChildren();
    accountRecoveryActions.hidden = false;
  }
  if (modal === userEditModal) {
    clearUserEditAvatarPreview();
    userEditAvatarBusy = false;
    userEditAvatarUpload.disabled = false;
    userEditAvatarRemove.disabled = false;
    userEditAvatarFile.value = '';
    state.adminEditingUser = undefined;
    userEditPassword.value = '';
    userEditPasswordConfirm.value = '';
    userEditStatus.textContent = '';
    userEditStatus.classList.remove('error');
  }
  if (modal === forcePasswordModal) {
    forceCurrentPassword.value = '';
    forceNewPassword.value = '';
    forceConfirmPassword.value = '';
    forcePasswordStatus.textContent = '';
    forcePasswordStatus.classList.remove('error');
  }
  if (modal === roomInfoModal) {
    clearIconPreview();
    roomInfoData = undefined;
    roomAiData = undefined;
    aiAllowedDraft = new Set();
    roomInfoBusy = false;
    roomInfoStatus.textContent = '';
    roomInfoStatus.classList.remove('error');
    roomInfoModal.classList.remove('modal-stacked');
  }
  if (modal === pruneModal) {
    if (prunePreviewTimer !== undefined) window.clearTimeout(prunePreviewTimer);
    prunePreviewTimer = undefined;
    prunePreviewSeq += 1;
    pruneData = undefined;
    pruneSelection = new Set();
    prunePreview = undefined;
    prunePending = undefined;
    pruneBusy = false;
    pruneMatches = [];
    pruneUserMenu.hidden = true;
    pruneUserChips.replaceChildren();
    pruneStatus.textContent = '';
    pruneStatus.hidden = true;
    pruneSubmit.disabled = true;
    pruneSubmit.textContent = 'Prune';
    pruneClearBusy = false;
    pruneClearMemory.disabled = false;
    pruneClearMemory.textContent = 'Clear AI Memory';
  }
  if (modal === pruneConfirmModal) {
    prunePending = undefined;
    pruneConfirmSubmit.disabled = false;
    pruneConfirmSubmit.textContent = 'Yes, prune them';
  }
  if (modal === pruneClearConfirmModal) {
    pruneClearBusy = false;
    pruneClearConfirmSubmit.disabled = false;
    pruneClearConfirmSubmit.textContent = 'Clear AI Memory';
    pruneClearConfirmText.textContent = '';
  }
  if (modal === notificationsModal) {
    // Drop the unsaved edit so the next open starts from what the server holds.
    notificationsData = undefined;
    notificationDraft = undefined;
    notificationsDirty = false;
    notificationsBody.replaceChildren();
  }
  if (modal === filesModal) {
    filesData = undefined;
    filesSelection = new Set();
    filesQuery = '';
    filesKind = 'all';
    filesBusy = false;
    filesPending = [];
    filesSearch.value = '';
    filesType.value = 'all';
    filesSelectAll.checked = false;
    filesSelectAll.indeterminate = false;
    filesDelete.disabled = true;
    filesDelete.textContent = 'Delete';
    filesList.replaceChildren();
    filesStatus.textContent = '';
    filesStatus.hidden = true;
    filesNote.textContent = '';
  }
  if (modal === filesConfirmModal) {
    filesPending = [];
    filesConfirmSubmit.disabled = false;
    filesConfirmSubmit.textContent = 'Delete files';
  }
  if (modal === communityShareModal) {
    communityShareTarget = undefined;
    communityShareTrigger = undefined;
    communityShareConfirm.disabled = false;
    communityShareConfirm.textContent = 'Share to Community Gallery';
    setCommunityModalError(communityShareError, '');
    communityShareImage.onerror = null;
    communityShareImage.onload = null;
    communityShareImage.removeAttribute('src');
    communityShareImage.alt = '';
    communityShareImageNote.textContent = '';
    communitySharePrompt.textContent = '';
    communityShareSeed.textContent = '';
    communityShareName.textContent = '';
    communityShareDate.textContent = '';
  }
  if (modal === communityRemoveModal) {
    communityRemoveTarget = undefined;
    communityRemoveTrigger = undefined;
    communityRemoveBusy = false;
    communityRemoveSafe.disabled = false;
    communityRemoveDestructive.disabled = false;
    setCommunityModalError(communityRemoveError, '');
    communityRemoveImage.onerror = null;
    communityRemoveImage.onload = null;
    communityRemoveImage.removeAttribute('src');
    communityRemoveImage.alt = '';
    communityRemoveCopy.textContent = '';
    communityRemoveConsequences.textContent = '';
  }
  if (modal === imagePlaygroundPruneModal) {
    const plan = imagePlaygroundPrunePlan;
    const finished = imagePlaygroundPruneFinished;
    imagePlaygroundPrunePlan = undefined;
    imagePlaygroundPruneTargetId = undefined;
    imagePlaygroundPruneBusy = false;
    imagePlaygroundPruneFinished = false;
    imagePlaygroundPruneConfirm.disabled = false;
    imagePlaygroundPruneCancel.disabled = false;
    imagePlaygroundPruneConfirm.textContent = 'Remove oldest and save';
    setCommunityModalError(imagePlaygroundPruneError, '');
    imagePlaygroundPruneImage.onerror = null;
    imagePlaygroundPruneImage.onload = null;
    imagePlaygroundPruneImage.removeAttribute('src');
    imagePlaygroundPruneImage.alt = '';
    imagePlaygroundPruneImage.hidden = true;
    imagePlaygroundPrunePreview.hidden = true;
    imagePlaygroundPruneTitle.textContent = 'Save and remove oldest image?';
    imagePlaygroundPruneCopy.textContent = '';
    imagePlaygroundPruneOldest.textContent = '';
    imagePlaygroundPruneOldest.title = '';
    imagePlaygroundPruneOldest.hidden = false;
    imagePlaygroundPruneWarning.textContent = '';
    imagePlaygroundPruneWarning.hidden = true;
    if (plan && !finished) {
      setImagePlaygroundStatus(
        plan.galleryCount > plan.galleryMax
          ? 'Not saved. Your gallery is over its limit.'
          : 'Not saved. Your gallery is full.',
      );
    }
  }
  if (modal === membersModal) {
    membersSeq += 1;
    membersData = undefined;
    membersQuery = '';
    membersPresenceFilter = 'all';
    membersInvitePath = undefined;
    membersInviteExpiresAt = undefined;
    membersInviteBusy = false;
    membersInvitePanel.hidden = true;
    membersInviteUrl.value = '';
    membersInviteButton.disabled = false;
    membersInviteButton.textContent = 'Invite link';
    membersList.replaceChildren();
    membersEmpty.hidden = true;
    setMembersStatus('');
  }
  if (modal === addMembersModal) {
    addMembersSeq += 1;
    addMembersUsers = [];
    addMembersQuery = '';
    addMembersSelection = new Set();
    addMembersBusy = false;
    addMembersSearch.value = '';
    addMembersList.replaceChildren();
    addMembersEmpty.hidden = true;
    setAddMembersStatus('');
    updateAddMembersSave();
  }
  if (modal === inviteModal) {
    // Leaving the landing returns the address bar to the room that was already open
    // behind it. A sign-out keeps the invite path so signing back in can resume it.
    if (location.pathname.startsWith('/join/') && state.room && !state.stopping) {
      history.replaceState(
        null,
        '',
        state.room.kind === 'dm'
          ? `/direct/${encodeURIComponent(state.room.id)}`
          : `/channel/${encodeURIComponent(state.room.name)}`,
      );
    }
    inviteSeq += 1;
    inviteContext = undefined;
    inviteToken = undefined;
    inviteBusy = false;
    inviteRoom.hidden = true;
    inviteTopic.hidden = true;
    inviteActions.hidden = true;
    inviteCopy.textContent = 'Looking up this invite link…';
    inviteJoin.disabled = false;
    inviteJoin.textContent = 'Join channel';
    setInviteStatus('');
  }
  modal.hidden = true;
}

function cameraVideoCaptureSupported(): boolean {
  return typeof MediaRecorder === 'function';
}

function cameraPhotoAllowed(): boolean {
  return state.media.allowImages;
}

function cameraVideoAllowed(): boolean {
  return state.media.allowVideo && cameraVideoCaptureSupported();
}

function cameraCaptureAllowed(): boolean {
  return cameraPhotoAllowed() || cameraVideoAllowed();
}

function normalizeCameraMode(): void {
  if (cameraMode === 'photo' && !cameraPhotoAllowed()) cameraMode = 'video';
  else if (cameraMode === 'video' && !cameraVideoAllowed()) cameraMode = 'photo';
}

function renderCameraModeControls(): void {
  const photo = cameraPhotoAllowed();
  const video = cameraVideoAllowed();
  const recording = cameraRecorder !== undefined;
  cameraModePhoto.checked = cameraMode === 'photo';
  cameraModeVideo.checked = cameraMode === 'video';
  cameraModePhoto.disabled = !photo || recording;
  cameraModeVideo.disabled = !video || recording;
  cameraModes.hidden = !(photo && video);
  cameraSwitch.disabled = recording;
  const captureKind = cameraCaptureKind ?? cameraMode;
  cameraUse.textContent = captureKind === 'video' ? 'Use video' : 'Use photo';
  if (!recording) {
    cameraShutter.textContent = cameraMode === 'photo' ? 'Capture' : 'Start recording';
  }
}

function cameraReadyStatus(): string {
  if (cameraMode === 'photo') return 'Camera ready. Frame the photo and capture.';
  const audio =
    cameraStream?.getAudioTracks().some((track) => track.readyState === 'live') ?? false;
  return audio
    ? 'Camera ready. Frame the video and press Start recording.'
    : 'Camera ready without a microphone. Frame the video and press Start recording.';
}

function clearCameraCapture(): void {
  cameraBlob = undefined;
  cameraCaptureKind = undefined;
  if (cameraBlobUrl) {
    URL.revokeObjectURL(cameraBlobUrl);
    cameraBlobUrl = undefined;
  }
  cameraPhoto.hidden = true;
  cameraPhoto.removeAttribute('src');
  cameraClip.pause();
  cameraClip.hidden = true;
  cameraClip.removeAttribute('src');
  cameraClip.load();
  cameraRetake.hidden = true;
  cameraUse.hidden = true;
  cameraVideo.hidden = false;
  cameraShutter.hidden = false;
}

function showCameraCapture(blob: Blob, kind: 'photo' | 'video'): void {
  cameraBlob = blob;
  cameraCaptureKind = kind;
  if (cameraBlobUrl) URL.revokeObjectURL(cameraBlobUrl);
  cameraBlobUrl = URL.createObjectURL(blob);
  cameraPhoto.hidden = kind !== 'photo';
  cameraClip.hidden = kind !== 'video';
  cameraVideo.hidden = true;
  if (kind === 'photo') {
    cameraClip.pause();
    cameraClip.removeAttribute('src');
    cameraClip.load();
    cameraPhoto.src = cameraBlobUrl;
  } else {
    cameraPhoto.removeAttribute('src');
    cameraClip.src = cameraBlobUrl;
  }
  cameraShutter.hidden = true;
  cameraShutter.disabled = false;
  cameraRetake.hidden = false;
  cameraUse.hidden = false;
  cameraStatus.textContent =
    kind === 'video' ? 'Video recorded. Use it or retake.' : 'Photo captured. Use it or retake.';
  renderCameraModeControls();
}

function discardCameraRecorder(): void {
  if (cameraRecordingTimer !== undefined) {
    window.clearInterval(cameraRecordingTimer);
    cameraRecordingTimer = undefined;
  }
  cameraRecording = false;
  cameraRecorderChunks = [];
  cameraRecordingTime.hidden = true;
  cameraRecordingTime.textContent = '';
  const recorder = cameraRecorder;
  cameraRecorder = undefined;
  if (recorder && recorder.state !== 'inactive') {
    try {
      recorder.stop();
    } catch {
      // The stream may already be gone.
    }
  }
}

function stopCamera(): void {
  cameraCaptureId += 1;
  discardCameraRecorder();
  if (cameraStream) {
    for (const track of cameraStream.getTracks()) track.stop();
    cameraStream = undefined;
  }
  cameraVideo.srcObject = null;
  cameraVideo.classList.remove('camera-rotated');
  cameraVideo.style.removeProperty('--camera-rotation');
  clearCameraCapture();
  renderCameraModeControls();
}

function resetUploadModal(): void {
  stopCamera();
  normalizeCameraMode();
  uploadChoices.hidden = false;
  uploadCameraView.hidden = true;
  cameraStatus.textContent = '';
  cameraSwitch.hidden = true;
  cameraShutter.disabled = false;
  renderCameraModeControls();
}

function openUploadModal(): void {
  resetUploadModal();
  uploadCamera.disabled = !cameraCaptureAllowed();
  openModal(uploadModal);
}

function cameraError(error: unknown): void {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    cameraStatus.textContent = 'Camera permission was refused. Choose Files from device instead.';
  } else if (name === 'NotFoundError') {
    cameraStatus.textContent = 'No camera was found on this device. Choose Files from device instead.';
  } else {
    cameraStatus.textContent = `Camera is unavailable here. Choose Files from device instead.`;
  }
  cameraShutter.disabled = true;
  cameraSwitch.hidden = true;
}

async function requestCameraStream(audio: boolean): Promise<MediaStream> {
  const video: MediaTrackConstraints = {
    width: { ideal: CAMERA_IDEAL_WIDTH },
    height: { ideal: CAMERA_IDEAL_HEIGHT },
  };
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio,
      video: { facingMode: { ideal: cameraFacing }, ...video },
    });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'OverconstrainedError')) throw error;
    return await navigator.mediaDevices.getUserMedia({ audio, video });
  }
}

async function openCameraStream(): Promise<MediaStream> {
  if (cameraMode !== 'video') return requestCameraStream(false);
  try {
    return await requestCameraStream(true);
  } catch {
    // A missing or refused microphone must not block a silent video.
    return requestCameraStream(false);
  }
}

async function startCamera(): Promise<void> {
  normalizeCameraMode();
  renderCameraModeControls();
  uploadChoices.hidden = true;
  uploadCameraView.hidden = false;
  cameraStatus.textContent = window.isSecureContext ? 'Requesting camera…' : 'Camera needs HTTPS (or localhost). Choose Files from device instead.';
  cameraShutter.disabled = true;
  if (!window.isSecureContext) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraStatus.textContent = 'This browser does not expose a camera here. Choose Files from device instead.';
    return;
  }
  if (!cameraCaptureAllowed()) {
    cameraStatus.textContent = 'Camera capture is not enabled for this workspace. Choose Files from device instead.';
    return;
  }
  stopCamera();
  const requestId = cameraCaptureId;
  uploadCameraView.hidden = false;
  try {
    const stream = await openCameraStream();
    if (requestId !== cameraCaptureId) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    cameraStream = stream;
    cameraVideo.srcObject = stream;
    await cameraVideo.play();
    if (requestId !== cameraCaptureId) return;
    updateCameraVideoRotation();
    renderCameraModeControls();
    cameraShutter.disabled = false;
    cameraStatus.textContent = cameraReadyStatus();
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    if (requestId !== cameraCaptureId) return;
    cameraSwitch.hidden = devices.filter((device) => device.kind === 'videoinput').length < 2;
  } catch (error) {
    if (requestId !== cameraCaptureId) return;
    stopCamera();
    cameraError(error);
  }
}

function captureCameraFrame(): Promise<Blob | undefined> {
  const rotation = cameraPreviewRotation(
    { width: cameraVideo.videoWidth, height: cameraVideo.videoHeight },
    cameraScreenState(),
  );
  const canvas = document.createElement('canvas');
  if (rotation === 0) {
    canvas.width = cameraVideo.videoWidth;
    canvas.height = cameraVideo.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(undefined);
    context.drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);
  } else {
    const quarterTurn = rotation === 90 || rotation === 270;
    canvas.width = quarterTurn ? cameraVideo.videoHeight : cameraVideo.videoWidth;
    canvas.height = quarterTurn ? cameraVideo.videoWidth : cameraVideo.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(undefined);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate((rotation * Math.PI) / 180);
    context.drawImage(
      cameraVideo,
      -cameraVideo.videoWidth / 2,
      -cameraVideo.videoHeight / 2,
      cameraVideo.videoWidth,
      cameraVideo.videoHeight,
    );
  }
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob ?? undefined),
      'image/jpeg',
      CAMERA_JPEG_QUALITY,
    );
  });
}

/**
 * iPhone and iPad browsers all use WebKit, whose ImageCapture still pipeline has a
 * separate auto-exposure path from the live video preview. A still taken through it
 * can be captured while that exposure is still settling, so it repeatedly comes out
 * much darker than the preview the user is looking at. The preview frame always has
 * the exposure the user approved, so Apple devices capture that frame instead.
 */
function cameraStillUsesPreviewExposure(): boolean {
  const userAgent = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  // iPadOS requests the desktop site by default and reports a Macintosh user agent,
  // but still exposes touch input.
  return /Macintosh/.test(userAgent) && (navigator.maxTouchPoints ?? 0) > 1;
}

/** Average brightness (0..1) of a frame, sampled so an underexposed still stands out. */
function cameraFrameLuminance(
  source: CanvasImageSource,
  width: number,
  height: number,
): number | undefined {
  if (!(width > 0) || !(height > 0)) return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = CAMERA_EXPOSURE_SAMPLE_SIZE;
  canvas.height = CAMERA_EXPOSURE_SAMPLE_SIZE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return undefined;
  try {
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let total = 0;
    for (let index = 0; index < data.length; index += 4) {
      total +=
        0.2126 * (data[index] ?? 0) +
        0.7152 * (data[index + 1] ?? 0) +
        0.0722 * (data[index + 2] ?? 0);
    }
    const pixels = data.length / 4;
    return pixels > 0 ? total / pixels / 255 : undefined;
  } catch {
    // An unreadable frame should not stop the capture from falling back.
    return undefined;
  }
}

async function cameraBlobLuminance(blob: Blob): Promise<number | undefined> {
  const photo = await loadCameraPhoto(blob);
  if (!photo) return undefined;
  try {
    return cameraFrameLuminance(photo.source, photo.width, photo.height);
  } finally {
    photo.release();
  }
}

function cameraPreviewLuminance(): number | undefined {
  return cameraFrameLuminance(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight);
}

async function captureCameraPhoto(): Promise<void> {
  if (cameraMode !== 'photo' || cameraRecorder) return;
  if (!cameraVideo.videoWidth || !cameraVideo.videoHeight) {
    cameraStatus.textContent = 'The camera has not produced a frame yet.';
    return;
  }
  const captureId = cameraCaptureId;
  const track = cameraStream?.getVideoTracks()[0];
  cameraShutter.disabled = true;
  cameraStatus.textContent = 'Capturing…';
  let blob: Blob | undefined;
  const previewExposure = cameraStillUsesPreviewExposure();
  // Sample the exposure the user is seeing before the still capture can change it.
  const previewLuminance = previewExposure ? undefined : cameraPreviewLuminance();
  // The preview is a video mode and is often capped below the sensor's still photo
  // resolution. ImageCapture.takePhoto() returns the camera's full-resolution photo,
  // except on Apple devices, where its separate still exposure is unreliable.
  if (!previewExposure && track && typeof ImageCapture === 'function') {
    try {
      blob = await new ImageCapture(track).takePhoto();
      if (blob) {
        blob = await normalizeCameraPhoto(blob);
        const stillLuminance = await cameraBlobLuminance(blob);
        if (
          previewLuminance !== undefined &&
          stillLuminance !== undefined &&
          previewLuminance > 0.02 &&
          stillLuminance < previewLuminance * CAMERA_STILL_DARKER_RATIO
        ) {
          // The still pipeline produced a darker exposure than the preview. The
          // preview frame is the photo the user actually framed, so use it.
          blob = undefined;
        }
      }
    } catch {
      // Some browsers expose ImageCapture but cannot take stills from this track.
    }
  }
  if (cameraCaptureId !== captureId) return;
  if (!blob) blob = await captureCameraFrame();
  if (cameraCaptureId !== captureId) return;
  if (!blob) {
    cameraShutter.disabled = false;
    cameraStatus.textContent = 'The photo could not be captured. Try again.';
    return;
  }
  showCameraCapture(blob, 'photo');
}

function retakeCameraCapture(): void {
  clearCameraCapture();
  cameraShutter.disabled = false;
  cameraStatus.textContent = cameraReadyStatus();
  renderCameraModeControls();
}

function cameraFileExtension(type: string): string {
  switch (type) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'video/mp4':
      return 'mp4';
    case 'video/webm':
      return 'webm';
    case 'video/ogg':
      return 'ogv';
    case 'video/quicktime':
      return 'mov';
    default:
      return type.startsWith('video/') ? 'webm' : 'jpg';
  }
}

function useCameraCapture(): void {
  if (!cameraBlob || !cameraCaptureKind) return;
  // closeModal() stops the camera and clears cameraCaptureKind, so record the
  // upload origin before closing the modal.
  const cameraPhoto = cameraCaptureKind === 'photo';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  const fallbackType = cameraCaptureKind === 'video' ? 'video/webm' : 'image/jpeg';
  const type = cameraBlob.type.split(';')[0]!.trim().toLowerCase() || fallbackType;
  const extension = cameraFileExtension(type);
  const file = new File([cameraBlob], `camera-${stamp}.${extension}`, { type });
  closeModal(uploadModal);
  void uploadFiles([file], { camera: cameraPhoto });
}

function selectCameraMode(mode: 'photo' | 'video'): void {
  if (mode === cameraMode || cameraRecorder) return;
  if (mode === 'photo' && !cameraPhotoAllowed()) return;
  if (mode === 'video' && !cameraVideoAllowed()) return;
  cameraMode = mode;
  void startCamera();
}

function cameraRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  return CAMERA_RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function cameraRecordingBitsPerSecond(): number | undefined {
  const settings = cameraStream?.getVideoTracks()[0]?.getSettings();
  const width = settings?.width;
  const height = settings?.height;
  if (!width || !height) return undefined;
  // About 0.4 bits per pixel per second, capped so long recordings stay manageable.
  const quality = Math.min(24_000_000, Math.max(4_000_000, Math.round(width * height * 0.4)));
  const uploadLimit = state.media.maxUploadBytes;
  if (!uploadLimit) return quality;
  // Keep roughly 30 seconds of video within the workspace upload limit.
  const budget = Math.floor((uploadLimit * 8) / 30);
  return Math.min(quality, Math.max(1_000_000, budget));
}

function formatCameraRecordingDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function updateCameraRecordingClock(): void {
  if (!cameraRecording) return;
  const seconds = Math.max(0, Math.floor((Date.now() - cameraRecordingStartedAt) / 1000));
  cameraRecordingTime.textContent = formatCameraRecordingDuration(seconds);
}

function startCameraRecording(): void {
  if (cameraMode !== 'video' || cameraRecorder) return;
  if (!cameraVideo.videoWidth || !cameraVideo.videoHeight) {
    cameraStatus.textContent = 'The camera has not produced a frame yet.';
    return;
  }
  if (!cameraStream || typeof MediaRecorder !== 'function') {
    cameraStatus.textContent = 'This browser cannot record video. Choose Files from device instead.';
    return;
  }
  const captureId = cameraCaptureId;
  const options: MediaRecorderOptions = {};
  const mimeType = cameraRecordingMimeType();
  if (mimeType) options.mimeType = mimeType;
  const bitsPerSecond = cameraRecordingBitsPerSecond();
  if (bitsPerSecond) options.videoBitsPerSecond = bitsPerSecond;
  if (cameraStream.getAudioTracks().length > 0) {
    options.audioBitsPerSecond = CAMERA_AUDIO_BITS_PER_SECOND;
  }
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(cameraStream, options);
  } catch {
    try {
      recorder = new MediaRecorder(cameraStream);
    } catch {
      cameraStatus.textContent = 'This browser cannot record video. Choose Files from device instead.';
      return;
    }
  }
  cameraRecorder = recorder;
  cameraRecorderChunks = [];
  cameraRecording = true;
  cameraRecordingStartedAt = Date.now();
  recorder.addEventListener('dataavailable', (event) => {
    if (cameraRecorder !== recorder) return;
    if (event.data.size > 0) cameraRecorderChunks.push(event.data);
  });
  recorder.addEventListener('error', () => {
    if (cameraRecorder !== recorder) return;
    discardCameraRecorder();
    cameraShutter.disabled = false;
    cameraStatus.textContent = 'The video could not be recorded. Try again.';
    renderCameraModeControls();
  });
  recorder.addEventListener('stop', () => {
    if (cameraRecorder !== recorder) return;
    cameraRecorder = undefined;
    cameraRecording = false;
    if (cameraRecordingTimer !== undefined) {
      window.clearInterval(cameraRecordingTimer);
      cameraRecordingTimer = undefined;
    }
    cameraRecordingTime.hidden = true;
    cameraRecordingTime.textContent = '';
    const type =
      (recorder.mimeType || cameraRecorderChunks[0]?.type || 'video/webm')
        .split(';')[0]!
        .trim() || 'video/webm';
    const blob = new Blob(cameraRecorderChunks, { type });
    cameraRecorderChunks = [];
    cameraShutter.disabled = false;
    if (cameraCaptureId !== captureId || !cameraStream) {
      renderCameraModeControls();
      return;
    }
    if (blob.size === 0) {
      cameraStatus.textContent = 'The video could not be recorded. Try again.';
      renderCameraModeControls();
      return;
    }
    showCameraCapture(blob, 'video');
  });
  try {
    recorder.start(1000);
  } catch {
    cameraRecorder = undefined;
    cameraRecording = false;
    cameraRecorderChunks = [];
    cameraStatus.textContent = 'This browser cannot record video. Choose Files from device instead.';
    renderCameraModeControls();
    return;
  }
  cameraShutter.disabled = false;
  cameraShutter.textContent = 'Stop recording';
  cameraRetake.hidden = true;
  cameraUse.hidden = true;
  renderCameraModeControls();
  cameraRecordingTime.hidden = false;
  cameraRecordingTime.textContent = '0:00';
  cameraStatus.textContent = 'Recording… Press Stop recording when finished.';
  cameraRecordingTimer = window.setInterval(updateCameraRecordingClock, 250);
}

function stopCameraRecording(): void {
  const recorder = cameraRecorder;
  if (!recorder || recorder.state === 'inactive') return;
  if (cameraRecordingTimer !== undefined) {
    window.clearInterval(cameraRecordingTimer);
    cameraRecordingTimer = undefined;
  }
  cameraRecording = false;
  cameraRecordingTime.hidden = true;
  cameraShutter.disabled = true;
  cameraShutter.textContent = 'Finishing…';
  cameraStatus.textContent = 'Finishing recording…';
  try {
    recorder.stop();
  } catch {
    discardCameraRecorder();
    cameraShutter.disabled = false;
    cameraStatus.textContent = 'The video could not be recorded. Try again.';
    renderCameraModeControls();
  }
}

function closeAllModals(): void {
  closeImageViewer({ restoreFocus: false });
  closeModal(newDmModal);
  closeModal(accountModal);
  closeModal(userEditModal);
  closeModal(adminModal);
  closeModal(sessionsModal);
  closeModal(searchModal);
  closeModal(uploadModal);
  closeModal(roomInfoModal);
  closeModal(notificationsModal);
  closeModal(filesModal);
  closeModal(filesConfirmModal);
  closeModal(pruneModal);
  closeModal(pruneConfirmModal);
  closeModal(pruneClearConfirmModal);
  closeModal(readByModal);
  closeModal(membersModal);
  closeModal(addMembersModal);
  closeModal(inviteModal);
  closeModal(rollbackModal);
  closeModal(updateHistoryModal);
  closeModal(communityShareModal);
  closeModal(communityRemoveModal);
  closeModal(imagePlaygroundPruneModal);
  closeModal(apertureSettingsModal);
  closeModal(apertureRoomActionsModal);
  if (!state.forcedPassword) closeModal(forcePasswordModal);
}

/* -------------------------------------------------------------------- account */

function accountInitial(name: string): string {
  return (name.trim() || '?').slice(0, 1).toUpperCase();
}

function clearAccountAvatarPreview(): void {
  if (!accountAvatarPreviewUrl) return;
  URL.revokeObjectURL(accountAvatarPreviewUrl);
  accountAvatarPreviewUrl = undefined;
}

function updateAccountPreview(): void {
  const name = accountDisplayName.value.trim() || state.user?.displayName || state.user?.username || '';
  const color = accountAvatarColor.value.toUpperCase();
  accountName.textContent = name || 'My Account';
  const avatarUrl = accountAvatarPreviewUrl ?? state.user?.avatarUrl ?? null;
  renderAvatar(accountAvatar, avatarUrl, accountInitial(name), color);
  accountColorValue.textContent = color;
}

function setAccountStatus(message: string, error = false): void {
  accountStatus.textContent = message;
  accountStatus.classList.toggle('error', error);
}

function setAccountPasswordStatus(message: string, error = false): void {
  accountPasswordStatus.textContent = message;
  accountPasswordStatus.classList.toggle('error', error);
}

function setRecoveryStatus(message: string, error = false): void {
  accountRecoveryStatus.textContent = message;
  accountRecoveryStatus.classList.toggle('error', error);
}

function renderRecoveryStatus(): void {
  const remaining = state.recoveryCodesRemaining;
  if (remaining > 0) {
    setRecoveryStatus(
      `${remaining} unused recovery code${remaining === 1 ? '' : 's'}. Generate a new set to replace them; any old code stops working.`,
    );
  } else {
    setRecoveryStatus(
      'No recovery codes saved. Generate a set so you can get back in if you forget your password.',
    );
  }
  accountRecoveryGenerate.textContent = remaining > 0 ? 'Replace codes' : 'Generate codes';
}

function setPasskeyStatus(message: string, error = false): void {
  accountPasskeyStatus.textContent = message;
  accountPasskeyStatus.classList.toggle('error', error);
}

function passkeyDateText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function renderAccountPasskeys(passkeys: PasskeyInfo[]): void {
  const supported = passkeysSupported();
  accountPasskeyAdd.disabled = !supported || accountPasskeyBusy;
  accountPasskeyHelp.textContent = supported
    ? 'Sign in with the fingerprint, face or security key on this device instead of typing your password. Your password keeps working, and your current password is required to add or remove a passkey.'
    : 'Passkeys need an HTTPS connection (or localhost) and a browser that supports them. Your password keeps working.';
  if (!supported && passkeys.length === 0) {
    setPasskeyStatus('Passkeys are unavailable on this connection.');
    accountPasskeyList.hidden = true;
    accountPasskeyList.replaceChildren();
    return;
  }
  if (passkeys.length === 0) {
    setPasskeyStatus('No passkeys yet. Add one to sign in without your password.');
    accountPasskeyList.hidden = true;
    accountPasskeyList.replaceChildren();
    return;
  }
  setPasskeyStatus(
    `${passkeys.length} passkey${passkeys.length === 1 ? '' : 's'} registered. Signing in with one does not need your password.`,
  );
  accountPasskeyList.hidden = false;
  accountPasskeyList.replaceChildren(
    ...passkeys.map((passkey) => {
      const copy = h('div', 'passkey-row-copy');
      copy.append(
        h('p', 'passkey-name', passkey.name),
        h(
          'p',
          'passkey-meta',
          passkey.lastUsedAt
            ? `Last used ${passkeyDateText(passkey.lastUsedAt)}`
            : `Added ${passkeyDateText(passkey.createdAt)}`,
        ),
      );
      const remove = h('button', 'account-photo-button secondary', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', () => void removeAccountPasskey(passkey));
      const row = h('li', 'passkey-row');
      row.append(copy, remove);
      return row;
    }),
  );
}

async function refreshAccountPasskeys(): Promise<void> {
  const user = state.user;
  if (!user) return;
  const request = ++accountPasskeyRequest;
  setPasskeyStatus('Loading passkeys…');
  try {
    const response = await api<{ passkeys: PasskeyInfo[] }>('/api/me/passkeys');
    if (request !== accountPasskeyRequest) return;
    renderAccountPasskeys(response.passkeys);
  } catch (error) {
    if (request !== accountPasskeyRequest) return;
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setPasskeyStatus(
      error instanceof Error ? error.message : 'Passkeys could not be loaded.',
      true,
    );
  }
}

async function addAccountPasskey(): Promise<void> {
  const user = state.user;
  if (!user || accountPasskeyBusy) return;
  if (!passkeysSupported()) {
    setPasskeyStatus('Passkeys need an HTTPS connection (or localhost) and a browser that supports them.', true);
    return;
  }
  const currentPassword = accountPasskeyPassword.value;
  if (!currentPassword) {
    setPasskeyStatus('Enter your current password to add a passkey.', true);
    accountPasskeyPassword.focus();
    return;
  }
  accountPasskeyBusy = true;
  accountPasskeyAdd.disabled = true;
  setPasskeyStatus('Waiting for your device…');
  try {
    const optionsResponse = await api<{ flowId: string; options: PasskeyCreationOptions }>(
      '/api/me/passkeys/options',
      { method: 'POST', body: JSON.stringify({ currentPassword }) },
    );
    const credential = await createPasskeyCredential(optionsResponse.options);
    setPasskeyStatus('Saving passkey…');
    const created = await api<{ passkey: PasskeyInfo; passkeys: PasskeyInfo[] }>(
      '/api/me/passkeys',
      {
        method: 'POST',
        body: JSON.stringify({
          flowId: optionsResponse.flowId,
          credential,
          name: accountPasskeyName.value,
        }),
      },
    );
    accountPasskeyPassword.value = '';
    accountPasskeyName.value = '';
    renderAccountPasskeys(created.passkeys);
    showToast('Passkey added.');
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        showLogin();
        return;
      }
      setPasskeyStatus(error.message, true);
    } else {
      setPasskeyStatus(passkeyErrorMessage(error, 'The passkey could not be added.'), true);
    }
  } finally {
    accountPasskeyBusy = false;
    accountPasskeyAdd.disabled = !passkeysSupported();
  }
}

async function removeAccountPasskey(passkey: PasskeyInfo): Promise<void> {
  const user = state.user;
  if (!user || accountPasskeyBusy) return;
  const currentPassword = accountPasskeyPassword.value;
  if (!currentPassword) {
    setPasskeyStatus('Enter your current password to remove a passkey.', true);
    accountPasskeyPassword.focus();
    return;
  }
  if (!window.confirm(`Remove the passkey "${passkey.name}"?`)) return;
  accountPasskeyBusy = true;
  setPasskeyStatus('Removing passkey…');
  try {
    const response = await api<{ ok: boolean; passkeys: PasskeyInfo[] }>(
      `/api/me/passkeys/${encodeURIComponent(passkey.id)}`,
      { method: 'DELETE', body: JSON.stringify({ currentPassword }) },
    );
    accountPasskeyPassword.value = '';
    renderAccountPasskeys(response.passkeys);
    showToast('Passkey removed.');
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        showLogin();
        return;
      }
      setPasskeyStatus(error.message, true);
    } else {
      setPasskeyStatus('The passkey could not be removed.', true);
    }
  } finally {
    accountPasskeyBusy = false;
    accountPasskeyAdd.disabled = !passkeysSupported();
  }
}

function applyAccountSecurity(security: AccountSecurity): void {
  state.mustChangePassword = security.mustChangePassword;
  state.recoveryCodesRemaining = security.recoveryCodesRemaining;
}

function switchAccountTab(tab: 'profile' | 'security' | 'display'): void {
  for (const button of accountTabs) {
    button.classList.toggle('active', button.dataset.accountTab === tab);
  }
  accountProfileSection.hidden = tab !== 'profile';
  accountSecuritySection.hidden = tab !== 'security';
  accountDisplaySection.hidden = tab !== 'display';
  accountSave.hidden = tab !== 'profile';
  if (tab === 'display') renderApertureDisplayControls();
  if (tab === 'security') void refreshAccountPasskeys();
}

function openAccount(): void {
  closeUserMenu();
  const user = state.user;
  if (!user) return;
  const userState = ownUserState();
  clearAccountAvatarPreview();
  accountAvatarBusy = false;
  accountDisplayName.value = user.displayName;
  accountStatusText.value = userState?.statusText ?? '';
  const color = /^#[0-9a-f]{6}$/i.test(user.avatarColor) ? user.avatarColor : '#1D74F5';
  accountAvatarColor.value = color;
  accountHandle.textContent = `@${user.username}`;
  accountRole.textContent = user.role;
  const manual = userState?.manualStatus ?? 'online';
  for (const input of accountStatusInputs) input.checked = input.value === manual;
  setAccountStatus('');
  setAccountPasswordStatus('');
  accountCurrentPassword.value = '';
  accountNewPassword.value = '';
  accountConfirmPassword.value = '';
  accountRecoveryPassword.value = '';
  accountRecoveryCodes.hidden = true;
  accountRecoveryList.replaceChildren();
  accountRecoveryActions.hidden = false;
  renderRecoveryStatus();
  accountPasskeyPassword.value = '';
  accountPasskeyName.value = '';
  accountPasskeyList.hidden = true;
  accountPasskeyList.replaceChildren();
  setPasskeyStatus('Loading passkeys…');
  switchAccountTab('profile');
  accountSave.disabled = false;
  accountPasswordSave.disabled = false;
  accountRecoveryGenerate.disabled = false;
  accountAvatarUpload.disabled = false;
  accountAvatarRemove.disabled = false;
  accountAvatarRemove.hidden = !user.avatarUrl;
  updateAccountPreview();
  openModal(accountModal);
  window.setTimeout(() => accountDisplayName.focus(), 0);
}

async function handleAccountAvatarFile(file: File): Promise<void> {
  const user = state.user;
  if (!user || accountAvatarBusy) return;
  if (!file.type.startsWith('image/')) {
    setAccountStatus('Choose an image file (PNG, JPG, WebP or GIF).', true);
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    setAccountStatus('That image is too large; choose one under 20 MB.', true);
    return;
  }
  accountAvatarBusy = true;
  accountAvatarUpload.disabled = true;
  accountAvatarRemove.disabled = true;
  accountSave.disabled = true;
  try {
    setAccountStatus('Resizing to 240 × 240…');
    const blob = await resizeSquareImage(file, 240);
    clearAccountAvatarPreview();
    accountAvatarPreviewUrl = URL.createObjectURL(blob);
    updateAccountPreview();
    setAccountStatus('Uploading…');
    const response = await fetch(`/api/users/${encodeURIComponent(user.id)}/avatar`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'image/png' },
      body: blob,
    });
    const payload = (await response.json().catch(() => ({}))) as {
      user?: PublicUser;
      state?: UserState;
      error?: string;
    };
    if (!response.ok || !payload.user) {
      throw new ApiError(response.status, payload.error ?? 'the avatar upload failed');
    }
    state.user = payload.user;
    if (payload.state) applyUserState(payload.state);
    updateUserPill(payload.user);
    clearAccountAvatarPreview();
    accountAvatarRemove.hidden = false;
    updateAccountPreview();
    setAccountStatus('');
    showToast('Avatar updated.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    clearAccountAvatarPreview();
    updateAccountPreview();
    setAccountStatus(error instanceof Error ? error.message : 'The avatar could not be uploaded.', true);
  } finally {
    accountAvatarBusy = false;
    accountAvatarUpload.disabled = false;
    accountAvatarRemove.disabled = false;
    accountSave.disabled = false;
    accountAvatarFile.value = '';
  }
}

async function removeAccountAvatar(): Promise<void> {
  const user = state.user;
  if (!user || !user.avatarUrl || accountAvatarBusy) return;
  accountAvatarBusy = true;
  accountAvatarUpload.disabled = true;
  accountAvatarRemove.disabled = true;
  accountSave.disabled = true;
  try {
    const response = await api<{ user: PublicUser; state?: UserState }>(
      `/api/users/${encodeURIComponent(user.id)}/avatar`,
      { method: 'DELETE' },
    );
    state.user = response.user;
    if (response.state) applyUserState(response.state);
    updateUserPill(response.user);
    clearAccountAvatarPreview();
    accountAvatarRemove.hidden = true;
    updateAccountPreview();
    setAccountStatus('');
    showToast('Avatar removed; your initial is back.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setAccountStatus(error instanceof Error ? error.message : 'The avatar could not be removed.', true);
  } finally {
    accountAvatarBusy = false;
    accountAvatarUpload.disabled = false;
    accountAvatarRemove.disabled = false;
    accountSave.disabled = false;
  }
}

async function saveAccount(): Promise<void> {
  const user = state.user;
  if (!user) return;
  const displayName = accountDisplayName.value.trim();
  if (!displayName) {
    accountStatus.textContent = 'A display name is required.';
    accountStatus.classList.add('error');
    accountDisplayName.focus();
    return;
  }
  const picked = accountStatusInputs.find((input) => input.checked)?.value;
  const status: PresenceStatus =
    picked === 'away' || picked === 'offline' ? picked : 'online';
  accountSave.disabled = true;
  accountStatus.classList.remove('error');
  setAccountStatus('Saving…');
  try {
    const response = await api<{ user: PublicUser; state?: UserState }>('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({
        displayName,
        avatarColor: accountAvatarColor.value.toUpperCase(),
        statusText: accountStatusText.value.trim(),
        status,
      }),
    });
    state.user = response.user;
    if (response.state) applyUserState(response.state);
    updateUserPill(response.user);
    closeModal(accountModal);
    showToast('Account updated.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setAccountStatus(error instanceof Error ? error.message : 'could not save the account', true);
  } finally {
    accountSave.disabled = false;
  }
}

function localNewPasswordProblem(
  password: string,
  confirm: string,
  target: { username: string; displayName: string },
): string | null {
  if (password !== confirm) return 'The two passwords do not match.';
  return passwordProblem(password, {
    username: target.username,
    displayName: target.displayName,
  });
}

async function changeOwnPassword(): Promise<void> {
  const user = state.user;
  if (!user) return;
  const currentPassword = accountCurrentPassword.value;
  const newPassword = accountNewPassword.value;
  if (!currentPassword) {
    setAccountPasswordStatus('Enter your current password.', true);
    accountCurrentPassword.focus();
    return;
  }
  const problem = localNewPasswordProblem(
    newPassword,
    accountConfirmPassword.value,
    user,
  );
  if (problem) {
    setAccountPasswordStatus(problem, true);
    return;
  }
  accountPasswordSave.disabled = true;
  setAccountPasswordStatus('Changing…');
  try {
    const response = await api<
      { user: PublicUser; sessionsRevoked: number } & AccountSecurity
    >('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    state.user = response.user;
    applyAccountSecurity(response);
    updateUserPill(response.user);
    accountCurrentPassword.value = '';
    accountNewPassword.value = '';
    accountConfirmPassword.value = '';
    setAccountPasswordStatus(
      response.sessionsRevoked > 0
        ? `Password changed. ${response.sessionsRevoked} other session${response.sessionsRevoked === 1 ? ' was' : 's were'} signed out.`
        : 'Password changed.',
    );
    renderRecoveryStatus();
    showToast('Password changed.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setAccountPasswordStatus(
      error instanceof Error ? error.message : 'The password could not be changed.',
      true,
    );
  } finally {
    accountPasswordSave.disabled = false;
  }
}

async function generateRecoveryCodes(): Promise<void> {
  const user = state.user;
  if (!user) return;
  const currentPassword = accountRecoveryPassword.value;
  if (!currentPassword) {
    setRecoveryStatus('Enter your current password to generate codes.', true);
    accountRecoveryPassword.focus();
    return;
  }
  accountRecoveryGenerate.disabled = true;
  setRecoveryStatus('Generating…');
  try {
    const response = await api<{ codes: string[] } & AccountSecurity>(
      '/api/me/recovery-codes',
      { method: 'POST', body: JSON.stringify({ currentPassword }) },
    );
    applyAccountSecurity(response);
    accountRecoveryList.replaceChildren(
      ...response.codes.map((code) => h('li', undefined, code)),
    );
    accountRecoveryPassword.value = '';
    accountRecoveryActions.hidden = true;
    accountRecoveryCodes.hidden = false;
    renderRecoveryStatus();
    showToast('Recovery codes generated. Save them now.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setRecoveryStatus(
      error instanceof Error ? error.message : 'Recovery codes could not be generated.',
      true,
    );
  } finally {
    accountRecoveryGenerate.disabled = false;
  }
}

async function copyRecoveryCodes(): Promise<void> {
  const codes = [...accountRecoveryList.querySelectorAll('li')].map(
    (item) => item.textContent ?? '',
  );
  if (codes.length === 0) return;
  try {
    await navigator.clipboard.writeText(codes.join('\n'));
    showToast('Recovery codes copied.');
  } catch {
    showToast('Copy failed; select the codes and copy them manually.');
  }
}

function finishRecoveryCodes(): void {
  accountRecoveryCodes.hidden = true;
  accountRecoveryList.replaceChildren();
  accountRecoveryActions.hidden = false;
  renderRecoveryStatus();
  showToast('Recovery codes saved. Keep them somewhere safe.');
}

function showForcedPasswordChange(): void {
  if (!state.user) return;
  state.forcedPassword = true;
  state.mustChangePassword = true;
  forcePasswordStatus.textContent = '';
  forcePasswordStatus.classList.remove('error');
  openModal(forcePasswordModal);
  window.setTimeout(() => forceCurrentPassword.focus(), 0);
}

async function submitForcedPassword(): Promise<void> {
  const user = state.user;
  if (!user) return;
  const currentPassword = forceCurrentPassword.value;
  const newPassword = forceNewPassword.value;
  if (!currentPassword) {
    forcePasswordStatus.textContent = 'Enter the temporary password you signed in with.';
    forcePasswordStatus.classList.add('error');
    forceCurrentPassword.focus();
    return;
  }
  const problem = localNewPasswordProblem(newPassword, forceConfirmPassword.value, user);
  if (problem) {
    forcePasswordStatus.textContent = problem;
    forcePasswordStatus.classList.add('error');
    return;
  }
  forcePasswordSave.disabled = true;
  forcePasswordStatus.textContent = 'Changing…';
  forcePasswordStatus.classList.remove('error');
  try {
    const response = await api<
      { user: PublicUser; sessionsRevoked: number } & AccountSecurity
    >('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    state.user = response.user;
    applyAccountSecurity(response);
    state.forcedPassword = false;
    closeModal(forcePasswordModal);
    showToast('Password changed. Set up recovery codes and add a passkey in My Account.');
    await startApp(response.user, [...state.userStates.values()], {
      mustChangePassword: response.mustChangePassword,
      recoveryCodesRemaining: response.recoveryCodesRemaining,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    forcePasswordStatus.textContent =
      error instanceof Error ? error.message : 'The password could not be changed.';
    forcePasswordStatus.classList.add('error');
  } finally {
    forcePasswordSave.disabled = false;
  }
}

function renderComposerAttachment(): void {
  composerAttachment.replaceChildren();
  const upload = state.pendingUpload;
  if (!upload) {
    composerAttachment.hidden = true;
    composer.classList.remove('has-attachment');
    return;
  }
  composerAttachment.hidden = false;
  composer.classList.add('has-attachment');
  if (isPreviewableImage(upload.mime)) {
    const image = document.createElement('img');
    image.src = safeRenderUrl(upload.url) ?? '';
    image.alt = '';
    composerAttachment.append(image);
  }
  composerAttachment.append(
    h('span', 'composer-attachment-name', `${upload.filename} (${formatBytes(upload.size)})`),
  );
  const remove = h('button', 'composer-attachment-remove', '×');
  remove.type = 'button';
  remove.title = 'Remove attachment';
  remove.addEventListener('click', () => {
    state.pendingUpload = undefined;
    composerFile.value = '';
    renderComposerAttachment();
  });
  composerAttachment.append(remove);
}

function uploadDraftStatusText(draft: UploadDraft): string {
  if (draft.posting) return 'Sending…';
  const total = draft.files.length;
  if (total === 1) return `Uploading ${draft.files[0]?.name ?? 'file'}…`;
  const current = Math.min(draft.uploadedCount + 1, total);
  return `Uploading ${current} of ${total} files…`;
}

function makeUploadDraftElement(draft: UploadDraft): HTMLDivElement {
  const element = h('div', 'message message-own message-upload-draft');
  const user = state.user;
  const displayName = user?.displayName?.trim() || user?.username || 'You';
  const avatar = h('div', 'message-avatar');
  if (user) {
    if (user.avatarUrl) {
      renderAvatar(avatar, user.avatarUrl, displayName.slice(0, 1).toUpperCase(), userColor(user));
    } else {
      renderUserAvatar(avatar, user, displayName);
    }
  } else {
    avatar.textContent = displayName.slice(0, 1).toUpperCase();
  }
  avatar.setAttribute('aria-hidden', 'true');

  const title = h('div', 'message-title');
  title.append(h('span', 'message-username', displayName));
  element.append(avatar, title);

  const media = h('div', 'upload-draft-media');
  for (const file of draft.files) {
    if (!file.previewUrl) continue;
    if (isPreviewableImage(file.mime)) {
      const image = document.createElement('img');
      image.className = 'upload-draft-preview';
      image.src = file.previewUrl;
      image.alt = file.name;
      image.draggable = false;
      media.append(image);
    } else if (isPreviewableVideo(file.mime)) {
      const video = document.createElement('video');
      video.className = 'upload-draft-preview upload-draft-video';
      video.src = file.previewUrl;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      media.append(video);
    }
  }
  if (media.childElementCount > 0) element.append(media);

  if (draft.caption) element.append(h('div', 'message-body upload-draft-caption', draft.caption));

  const status = h('div', 'upload-draft-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.title = uploadDraftStatusText(draft);
  status.append(
    h('span', 'upload-draft-spinner'),
    h('span', 'upload-draft-status-text', uploadDraftStatusText(draft)),
  );
  element.append(status);
  return element;
}

/** Draw (or refresh) the optimistic message only in the room its upload belongs to. */
function renderUploadDraft(): void {
  messageList.querySelector('.message-upload-draft')?.remove();
  const draft = state.uploadDraft;
  if (!draft || state.room?.id !== draft.roomId) return;
  messageList.querySelector('.empty-room')?.remove();
  messageList.append(makeUploadDraftElement(draft));
}

/**
 * End the optimistic message for one upload. Passing the draft avoids clearing a newer
 * upload if the old request settles after a workspace reset.
 */
function discardUploadDraft(target?: UploadDraft): void {
  const draft = state.uploadDraft;
  if (!draft || (target && draft !== target)) return;
  for (const file of draft.files) {
    if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }
  state.uploadDraft = undefined;
  messageList.querySelector('.message-upload-draft')?.remove();
}

function createUploadDraft(roomId: string, files: File[], caption: string): UploadDraft {
  return {
    roomId,
    caption,
    files: files.map((file) => ({
      name: file.name,
      mime: file.type,
      previewUrl:
        isPreviewableImage(file.type) || isPreviewableVideo(file.type)
          ? URL.createObjectURL(file)
          : undefined,
    })),
    uploadedCount: 0,
    posting: false,
  };
}

async function uploadFiles(files: File[], options: { camera?: boolean } = {}): Promise<void> {
  const room = state.room;
  if (!room || state.uploading || files.length === 0) return;
  if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    showToast(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files at once.`);
    return;
  }
  const caption = composerInput.value.trim();
  const captionProblem = messageLengthProblem(composerInput.value);
  if (captionProblem) {
    showToast(captionProblem);
    updateMessageCounter(composerCounter, composerInput.value);
    composerInput.focus();
    return;
  }
  const draft = createUploadDraft(room.id, files, caption);
  state.uploadDraft = draft;
  const following = isNearBottom();
  renderUploadDraft();
  if (following) scrollToBottom();
  state.uploading = true;
  composerAttach.disabled = true;
  const uploads: UploadInfo[] = [];
  try {
    for (const file of files) {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/uploads`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          ...(options.camera ? { 'X-Image-Origin': 'camera' } : {}),
        },
        body: file,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        upload?: UploadInfo;
        error?: string;
      };
      if (!response.ok || !payload.upload) {
        throw new ApiError(response.status, payload.error ?? 'upload failed');
      }
      uploads.push(payload.upload);
      draft.uploadedCount += 1;
      if (state.uploadDraft === draft) renderUploadDraft();
    }
    draft.posting = true;
    if (state.uploadDraft === draft) renderUploadDraft();
    const posted = await api<{ message: Message }>(
      `/api/rooms/${encodeURIComponent(room.id)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ body: caption, uploadIds: uploads.map((upload) => upload.id) }),
      },
    );
    composerInput.value = '';
    updateMessageCounter(composerCounter, '');
    autosizeComposerInput();
    discardUploadDraft(draft);
    appendMessage(posted.message);
    scrollToBottom();
  } catch (error) {
    discardUploadDraft(draft);
    renderMessages();
    // A failed upload or post must not leave a pending blob behind in channel storage.
    if (uploads.length > 0) {
      await api(`/api/rooms/${encodeURIComponent(room.id)}/files`, {
        method: 'DELETE',
        body: JSON.stringify({ ids: uploads.map((upload) => upload.id) }),
      }).catch(() => {
        // Best effort: the TTL cleanup will remove anything this misses.
      });
    }
    handleApiError(error, files.length === 1 ? 'could not upload the file' : 'could not upload the files');
  } finally {
    state.uploading = false;
    composerAttach.disabled = false;
    composerFile.value = '';
  }
}

function closeMobileNav(): void {
  appView.classList.remove('nav-open');
  mobileBackdrop.hidden = true;
  closeApertureRoomList();
}

function toggleMobileNav(): void {
  const open = !appView.classList.contains('nav-open');
  appView.classList.toggle('nav-open', open);
  mobileBackdrop.hidden = !open;
}

function highlightSearchText(text: string, query: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  let index = lower.indexOf(needle);
  if (index < 0) {
    fragment.append(text);
    return fragment;
  }
  let last = 0;
  while (index >= 0) {
    if (index > last) fragment.append(text.slice(last, index));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(index, index + query.length);
    fragment.append(mark);
    last = index + query.length;
    index = lower.indexOf(needle, last);
  }
  if (last < text.length) fragment.append(text.slice(last));
  return fragment;
}

function renderSearchResults(hits: SearchHit[], query: string): void {
  searchResults.replaceChildren();
  if (hits.length === 0) {
    searchResults.append(h('div', 'empty-room', 'No matches.'));
    return;
  }
  for (const hit of hits) {
    const button = h('button', 'search-hit');
    button.type = 'button';
    const room = h(
      'div',
      'search-hit-room',
      `${hit.room.kind === 'dm' ? '@' : '#'}${hit.room.displayName} · ${hit.message.author.username}`,
    );
    const body = h('div', 'search-hit-body');
    body.append(highlightSearchText(hit.message.body.replace(/\n/g, ' '), query));
    button.append(room, body);
    button.addEventListener('click', () => {
      closeModal(searchModal);
      state.pendingMessageFocus = { roomId: hit.room.id, messageId: hit.message.id };
      const target = state.rooms.find((entry) => entry.id === hit.room.id);
      if (target) void selectRoom(target, true);
      else void loadRooms().then(() => {
        const loaded = state.rooms.find((entry) => entry.id === hit.room.id);
        if (loaded) void selectRoom(loaded, true);
        else state.pendingMessageFocus = undefined;
      });
    });
    searchResults.append(button);
  }
}

function openSearchModal(): void {
  openModal(searchModal);
  searchInput.value = '';
  searchResults.replaceChildren(h('div', 'empty-room', 'Type at least two characters.'));
  window.setTimeout(() => searchInput.focus(), 0);
}

function scheduleSearch(): void {
  if (state.searchTimer !== undefined) window.clearTimeout(state.searchTimer);
  const query = searchInput.value.trim();
  if (query.length < 2) {
    searchResults.replaceChildren(h('div', 'empty-room', 'Type at least two characters.'));
    return;
  }
  state.searchTimer = window.setTimeout(() => {
    void (async () => {
      try {
        const response = await api<{ hits: SearchHit[] }>(
          `/api/search?q=${encodeURIComponent(query)}`,
        );
        renderSearchResults(response.hits, query);
      } catch (error) {
        handleApiError(error, 'search failed');
      }
    })();
  }, 200);
}

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

function sessionLabel(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(userAgent)
    ? 'Windows'
    : /Mac OS X/.test(userAgent)
      ? 'macOS'
      : /Android/.test(userAgent)
        ? 'Android'
        : /iPhone|iPad/.test(userAgent)
          ? 'iOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : 'Unknown OS';
  return `${browser} on ${os}`;
}

function renderSessions(sessions: SessionView[]): void {
  sessionList.replaceChildren();
  if (sessions.length === 0) {
    sessionList.append(h('div', 'empty-room', 'No active sessions.'));
    return;
  }
  for (const session of sessions) {
    const row = h('div', 'session-row');
    const main = h('div', 'session-main');
    main.append(
      h('div', 'session-device', sessionLabel(session.userAgent)),
      h(
        'div',
        'session-meta',
        `Signed in ${formatDateTime(session.createdAt)} · expires ${formatDateTime(session.expiresAt)}`,
      ),
    );
    const actions = h('div', 'admin-row-actions');
    if (session.current) actions.append(h('span', 'session-current', 'This device'));
    const revoke = h('button', 'admin-action danger', session.current ? 'Sign out' : 'Revoke');
    revoke.type = 'button';
    revoke.addEventListener('click', () => void revokeSession(session));
    actions.append(revoke);
    row.append(main, actions);
    sessionList.append(row);
  }
}

async function openSessions(): Promise<void> {
  closeUserMenu();
  openModal(sessionsModal);
  sessionList.replaceChildren(h('div', 'empty-room', 'Loading sessions…'));
  try {
    const response = await api<{ sessions: SessionView[] }>('/api/sessions');
    renderSessions(response.sessions);
  } catch (error) {
    handleApiError(error, 'could not load sessions');
  }
}

async function revokeSession(session: SessionView): Promise<void> {
  try {
    await api(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
    if (session.current) {
      showLogin();
      return;
    }
    showToast('Session revoked.');
    await openSessions();
  } catch (error) {
    handleApiError(error, 'could not revoke the session');
  }
}

/* ------------------------------------------------------------- notifications */

interface NotificationsPayload {
  settings: NotificationSettings;
  sounds: SoundDefinition[];
  rooms: RoomNotificationSetting[];
  unreadCount: number;
  recent: NotificationRecord[];
}

/** Everything the modal renders, from one server response. */
let notificationsData: NotificationsPayload | undefined;
/** Last visible result of the test-notification action, kept across modal re-renders. */
let notificationTestMessage = '';
let notificationTestError = false;
/** The unsaved edit the person is making; kept apart so a re-render cannot lose it. */
let notificationDraft: NotificationSettings | undefined;
let notificationsDirty = false;

/** One pooled element per sound file, so repeated tests do not re-decode. */
const soundPlayers = new Map<string, HTMLAudioElement>();

type PermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

function notificationPermission(): PermissionState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

const PERMISSION_TEXT: Record<PermissionState, string> = {
  granted: 'This browser may show notifications.',
  denied: 'Blocked. Allow notifications for this site in your browser settings.',
  default: 'Not asked yet. Press Enable to ask.',
  unsupported: 'This browser has no Notification API, or the page is not a secure context.',
};

function soundFileFor(id: string): string | undefined {
  return soundById(id)?.file;
}

/**
 * Play a catalogued sound. Autoplay policy can reject the first play before any user
 * gesture; that is expected and is not an error worth surfacing on every notification.
 */
function playSound(file: string, volume: number): void {
  let audio = soundPlayers.get(file);
  if (!audio) {
    audio = new Audio(file);
    audio.preload = 'auto';
    soundPlayers.set(file, audio);
  }
  audio.pause();
  audio.currentTime = 0;
  audio.volume = Math.min(1, Math.max(0, volume / 100));
  void audio.play().catch(() => {
    // Blocked until the person interacts with the page. The next gesture unlocks it.
  });
}

function showDesktopNotification(payload: NotificationPayload): void {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  const notification = new Notification(payload.authorName, {
    body: payload.excerpt,
    // Tagging by message id lets the browser replace a repeat instead of stacking.
    tag: payload.messageId,
  });
  notification.onclick = () => {
    window.focus();
    const room = state.rooms.find((entry) => entry.id === payload.roomId);
    if (room) void selectRoom(room, true);
    notification.close();
  };
}

function sectionHeading(body: HTMLElement, title: string, help?: string): HTMLElement {
  const section = h('div', 'notification-section');
  section.append(h('h3', 'notification-section-title', title));
  if (help) section.append(h('p', 'notification-section-help', help));
  body.append(section);
  return section;
}

function renderDesktopSection(body: HTMLElement): void {
  const draft = notificationDraft ?? state.notificationSettings;
  const section = sectionHeading(
    body,
    'Desktop notifications',
    'Raises a system notification and plays a sound when a message reaches you.',
  );

  const permission = notificationPermission();
  const statusRow = h('div', 'notification-permission');
  statusRow.append(h('span', 'notification-permission-state', PERMISSION_TEXT[permission]));
  if (permission === 'default') {
    const enable = h('button', 'admin-action', 'Enable');
    enable.type = 'button';
    enable.addEventListener('click', () => void requestNotificationPermission());
    statusRow.append(enable);
  }
  section.append(statusRow);

  const toggleRow = h('label', 'notification-toggle');
  const toggle = h('input', 'notification-toggle-input');
  toggle.type = 'checkbox';
  toggle.checked = draft.desktopEnabled;
  toggle.disabled = permission === 'unsupported';
  toggle.addEventListener('change', () => {
    if (!notificationDraft) notificationDraft = { ...state.notificationSettings };
    notificationDraft.desktopEnabled = toggle.checked;
    markNotificationsDirty();
  });
  toggleRow.append(toggle, h('span', 'notification-toggle-label', 'Show desktop notifications'));
  section.append(toggleRow);

  const test = h('button', 'admin-action secondary', 'Send a test notification');
  test.type = 'button';
  test.disabled = permission === 'unsupported';
  test.addEventListener('click', () => void sendTestNotification());
  section.append(test);
  const testStatus = h('p', 'notification-test-status', notificationTestMessage);
  testStatus.setAttribute('role', 'status');
  testStatus.classList.toggle('error', notificationTestError);
  testStatus.hidden = notificationTestMessage === '';
  section.append(testStatus);
}

function renderAlertSection(body: HTMLElement): void {
  const draft = notificationDraft ?? state.notificationSettings;
  const section = sectionHeading(
    body,
    'Alert level',
    'The default for rooms that have not overridden it below. Inumio calls this the desktop notification level.',
  );
  const group = h('div', 'notification-options');
  const options: Array<{ value: NotificationSettings['alertLevel']; label: string; help: string }> = [
    { value: 'all', label: 'All messages', help: 'Notify on every message in every room.' },
    { value: 'mentions', label: 'Mentions only', help: 'Notify only when someone writes your name.' },
    { value: 'none', label: 'Nothing', help: 'Silent. No desktop notification and no sound.' },
  ];
  for (const option of options) {
    const row = h('label', 'notification-option');
    const radio = h('input', 'notification-option-input');
    radio.type = 'radio';
    radio.name = 'notification-alert-level';
    radio.value = option.value;
    radio.checked = draft.alertLevel === option.value;
    radio.addEventListener('change', () => {
      if (!notificationDraft) notificationDraft = { ...state.notificationSettings };
      notificationDraft.alertLevel = option.value;
      markNotificationsDirty();
    });
    const text = h('span', 'notification-option-text');
    text.append(
      h('span', 'notification-option-label', option.label),
      h('span', 'notification-option-help', option.help),
    );
    row.append(radio, text);
    group.append(row);
  }
  section.append(group);
}

function renderSoundSection(body: HTMLElement): void {
  const draft = notificationDraft ?? state.notificationSettings;
  const section = sectionHeading(body, 'Sound', 'Choose one. Press Play to hear a sound before you choose it, or None for silence.');

  const table = h('table', 'notification-sound-table');
  const headRow = h('tr');
  for (const label of ['', 'Sound', 'Length', 'Size', '']) {
    const cell = h('th');
    cell.textContent = label;
    headRow.append(cell);
  }
  const thead = h('thead');
  thead.append(headRow);
  table.append(thead);

  const tbody = h('tbody');
  for (const sound of notificationsData?.sounds ?? []) {
    const row = h('tr');

    const selectCell = h('td', 'notification-sound-select');
    const radio = h('input', 'notification-sound-radio');
    radio.type = 'radio';
    radio.name = 'notification-sound';
    radio.value = sound.id;
    radio.checked = draft.sound === sound.id;
    radio.setAttribute('aria-label', `Use the ${sound.label} sound`);
    radio.addEventListener('change', () => {
      if (!notificationDraft) notificationDraft = { ...state.notificationSettings };
      notificationDraft.sound = sound.id;
      markNotificationsDirty();
    });
    selectCell.append(radio);

    const labelCell = h('td');
    labelCell.append(
      h('div', 'notification-sound-label', sound.label),
      h('div', 'notification-sound-description', sound.description),
    );

    const lengthCell = h('td', 'notification-sound-meta', formatDuration(sound.durationMs));
    const sizeCell = h('td', 'notification-sound-meta', formatBytes(sound.bytes));

    const actionCell = h('td', 'notification-sound-action');
    const play = h('button', 'admin-action', 'Play');
    play.type = 'button';
    play.addEventListener('click', () => {
      playSound(sound.file, (notificationDraft ?? state.notificationSettings).volume);
    });
    actionCell.append(play);

    row.append(selectCell, labelCell, lengthCell, sizeCell, actionCell);
    tbody.append(row);
  }

  // `none` is a selection, not a catalogued sound: it has no file, so no Play button and
  // no length or size. Playback is what stops.
  const noneRow = h('tr');
  const noneSelect = h('td', 'notification-sound-select');
  const noneRadio = h('input', 'notification-sound-radio');
  noneRadio.type = 'radio';
  noneRadio.name = 'notification-sound';
  noneRadio.value = SOUND_NONE;
  noneRadio.checked = draft.sound === SOUND_NONE;
  noneRadio.setAttribute('aria-label', 'Use no sound');
  noneRadio.addEventListener('change', () => {
    if (!notificationDraft) notificationDraft = { ...state.notificationSettings };
    notificationDraft.sound = SOUND_NONE;
    markNotificationsDirty();
  });
  noneSelect.append(noneRadio);

  const noneLabel = h('td');
  noneLabel.append(
    h('div', 'notification-sound-label', 'None'),
    h('div', 'notification-sound-description', 'Silent. No sound plays.'),
  );
  noneRow.append(
    noneSelect,
    noneLabel,
    h('td', 'notification-sound-meta', '—'),
    h('td', 'notification-sound-meta', '—'),
    h('td', 'notification-sound-action'),
  );
  tbody.append(noneRow);
  table.append(tbody);
  section.append(table);

  const volumeRow = h('div', 'notification-volume');
  const slider = h('input', 'notification-volume-input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '100';
  slider.step = '5';
  slider.value = String(draft.volume);
  slider.setAttribute('aria-label', 'Notification volume');
  const readout = h('span', 'notification-volume-value', `${draft.volume}%`);
  slider.addEventListener('input', () => {
    readout.textContent = `${slider.value}%`;
    if (!notificationDraft) notificationDraft = { ...state.notificationSettings };
    notificationDraft.volume = Number(slider.value);
    markNotificationsDirty();
  });
  const audition = h('button', 'admin-action secondary', 'Play selection');
  audition.type = 'button';
  audition.addEventListener('click', () => {
    const current = notificationDraft ?? state.notificationSettings;
    const file = soundFileFor(current.sound);
    if (file) playSound(file, current.volume);
  });
  volumeRow.append(h('span', 'notification-volume-label', 'Volume'), slider, readout, audition);
  section.append(volumeRow);
}

function renderRoomsSection(body: HTMLElement): void {
  const section = sectionHeading(
    body,
    'Rooms',
    'Override the alert level for one room. Muted rooms stay silent, direct messages included.',
  );
  const rooms = notificationsData?.rooms ?? [];
  if (rooms.length === 0) {
    section.append(h('div', 'empty-room', 'You are not in any rooms yet.'));
    return;
  }
  const list = h('div', 'notification-room-list');
  for (const room of rooms) {
    const row = h('div', 'notification-room-row');
    row.append(
      h(
        'span',
        'notification-room-name',
        `${room.kind === 'dm' ? 'Direct message' : 'Channel'} · ${room.displayName}`,
      ),
      h('span', 'notification-room-effective', `now: ${room.effective}`),
    );
    const select = h('select', 'notification-room-select');
    select.setAttribute('aria-label', `Notification level for ${room.displayName}`);
    const choices: Array<{ value: RoomNotificationSetting['level']; label: string }> = [
      { value: 'default', label: 'Default' },
      { value: 'all', label: 'All messages' },
      { value: 'mentions', label: 'Mentions only' },
      { value: 'mute', label: 'Muted' },
    ];
    for (const choice of choices) {
      const option = h('option', undefined, choice.label);
      option.value = choice.value;
      option.selected = room.level === choice.value;
      select.append(option);
    }
    select.addEventListener('change', () => void setRoomNotificationLevel(room.roomId, select.value));
    row.append(select);
    list.append(row);
  }
  section.append(list);
}

function renderNotifications(): void {
  notificationsBody.replaceChildren();
  renderDesktopSection(notificationsBody);
  renderAlertSection(notificationsBody);
  renderSoundSection(notificationsBody);
  renderRoomsSection(notificationsBody);
  notificationsSave.disabled = !notificationsDirty;
}

function markNotificationsDirty(): void {
  notificationsDirty = true;
  notificationsSave.disabled = false;
}

async function loadNotifications(preserveDraft = false): Promise<void> {
  const payload = await api<NotificationsPayload>('/api/notifications');
  notificationsData = payload;
  state.notificationSettings = payload.settings;
  if (!preserveDraft) {
    notificationDraft = { ...payload.settings };
    notificationsDirty = false;
  }
}

async function openNotifications(): Promise<void> {
  openModal(notificationsModal);
  notificationTestMessage = '';
  notificationTestError = false;
  notificationsBody.replaceChildren(h('div', 'empty-room', 'Loading notifications…'));
  try {
    await loadNotifications();
    renderNotifications();
  } catch (error) {
    handleApiError(error, 'could not load notifications');
  }
}

async function requestNotificationPermission(): Promise<void> {
  if (typeof Notification === 'undefined') return;
  try {
    await Notification.requestPermission();
  } catch {
    // Older browsers use the callback form; the re-render below reads the new state.
  }
  renderNotifications();
}

async function sendTestNotification(): Promise<void> {
  const draft = notificationDraft ?? state.notificationSettings;
  const permission = notificationPermission();
  if (permission === 'unsupported') {
    notificationTestMessage = PERMISSION_TEXT.unsupported;
    notificationTestError = true;
    renderNotifications();
    return;
  }
  if (permission === 'denied') {
    notificationTestMessage =
      'Notifications are blocked. Allow them for this site in your browser settings, then try again.';
    notificationTestError = true;
    renderNotifications();
    return;
  }
  let current: PermissionState = permission;
  if (current === 'default') {
    try {
      current = await Notification.requestPermission();
    } catch {
      current = notificationPermission();
    }
    if (current !== 'granted') {
      notificationTestMessage =
        current === 'denied'
          ? 'Notifications are blocked. Allow them for this site in your browser settings, then try again.'
          : 'Notifications are not enabled. Press Enable or allow them in your browser settings.';
      notificationTestError = true;
      renderNotifications();
      return;
    }
  }
  const payload: NotificationPayload = {
    id: `test-${Date.now()}`,
    roomId: state.room?.id ?? '',
    roomName: state.room?.displayName ?? 'Inumio',
    roomKind: state.room?.kind ?? 'channel',
    messageId: `test-message-${Date.now()}`,
    authorName: 'Inumio',
    excerpt: 'This is what a desktop notification looks like.',
    reason: 'all',
    createdAt: new Date().toISOString(),
  };
  showDesktopNotification(payload);
  const file = soundFileFor(draft.sound);
  if (file) playSound(file, draft.volume);
  notificationTestMessage =
    current === 'granted'
      ? 'Test notification sent. If nothing appears, check your operating system notification settings.'
      : 'Notifications are not enabled. Press Enable or allow them in your browser settings.';
  notificationTestError = current !== 'granted';
  renderNotifications();
}

async function saveNotifications(): Promise<void> {
  const draft = notificationDraft;
  if (!draft) return;
  notificationsSave.disabled = true;
  try {
    const response = await api<{ settings: NotificationSettings }>('/api/notifications', {
      method: 'PATCH',
      body: JSON.stringify(draft),
    });
    state.notificationSettings = response.settings;
    if (notificationsData) notificationsData.settings = response.settings;
    notificationDraft = { ...response.settings };
    notificationsDirty = false;
    notificationsSave.disabled = true;
    showToast('Notification settings saved.');
  } catch (error) {
    handleApiError(error, 'could not save notification settings');
    notificationsSave.disabled = false;
  }
}

async function setRoomNotificationLevel(roomId: string, level: string): Promise<void> {
  try {
    await api<{ level: RoomNotificationSetting['level'] }>(
      `/api/rooms/${encodeURIComponent(roomId)}/notifications`,
      { method: 'PATCH', body: JSON.stringify({ level }) },
    );
    await loadNotifications(true);
    renderNotifications();
  } catch (error) {
    handleApiError(error, 'could not update the room');
  }
}

/**
 * A notification arrived. The server has already decided this person should be told; the
 * client decides whether to raise anything: stay quiet when the tab is visible and the
 * person is already looking at that room.
 */
function handleIncomingNotification(notification: NotificationPayload): void {
  const settings = state.notificationSettings;
  if (!settings.desktopEnabled) return;
  if (document.visibilityState === 'visible' && state.room?.id === notification.roomId) return;
  showDesktopNotification(notification);
  const file = soundFileFor(settings.sound);
  if (file) playSound(file, settings.volume);
}

/* -------------------------------------------------------------- direct messages */

function renderDmDirectory(users: PublicUser[]): void {
  dmUserList.replaceChildren();
  if (users.length === 0) {
    dmUserList.append(h('div', 'empty-room', 'No other users yet.'));
    return;
  }
  const list = h('div', 'dm-list');
  for (const user of users) {
    const button = h('button', 'dm-person');
    button.type = 'button';
    const avatar = h('div', 'dm-person-avatar');
    renderUserAvatar(avatar, user);
    const userState = state.userStates.get(user.id);
    const statusDot = h('span', 'presence-dot presence-dot-avatar');
    statusDot.dataset.presenceUser = user.id;
    statusDot.dataset.presence = userState?.status ?? 'offline';
    statusDot.title = userState ? presenceLabel(userState.status) : 'Offline';
    avatar.append(statusDot);
    const main = h('div', 'dm-person-main');
    main.append(
      h('div', 'dm-person-name', user.displayName),
      h('div', 'dm-person-username', `@${user.username}`),
    );
    if (userState?.statusText) main.append(h('div', 'dm-person-status', userState.statusText));
    button.append(avatar, main);
    button.addEventListener('click', () => void startDm(user));
    list.append(button);
  }
  dmUserList.append(list);
}

async function openDmModal(): Promise<void> {
  openModal(newDmModal);
  dmUserList.replaceChildren(h('div', 'empty-room', 'Loading people…'));
  try {
    const response = await api<{ users: PublicUser[] }>('/api/users');
    renderDmDirectory(response.users);
  } catch (error) {
    handleApiError(error, 'could not load people');
  }
}

async function startDm(user: PublicUser): Promise<void> {
  try {
    const response = await api<{ room: Room }>('/api/dms', {
      method: 'POST',
      body: JSON.stringify({ userId: user.id }),
    });
    closeModal(newDmModal);
    await loadRooms();
    const room = state.rooms.find((entry) => entry.id === response.room.id) ?? response.room;
    await selectRoom(room, true);
    composerInput.focus();
  } catch (error) {
    handleApiError(error, 'could not open the direct message');
  }
}

/* ----------------------------------------------------------------- admin panel */

function registrationRequestedLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** The menu and tab badges are admin-only; non-admins never receive the count. */
function renderRegistrationBadges(): void {
  const isAdmin = state.user?.role === 'admin';
  const count = isAdmin ? state.pendingRegistrations : 0;
  const label = count > 99 ? '99+' : String(count);
  adminPendingBadge.hidden = count === 0;
  adminPendingBadge.textContent = label;
  adminPendingBadge.title =
    count === 0
      ? ''
      : `${count} registration${count === 1 ? '' : 's'} waiting for approval`;
  adminUsersPending.hidden = count === 0;
  adminUsersPending.textContent = label;
  adminUsersPending.title = adminPendingBadge.title;
  renderAdminMenuBadges();
}

/** Keep the Admin menu button's accessible summary in step with both badges. */
function renderAdminMenuBadges(): void {
  const isAdmin = state.user?.role === 'admin';
  const count = isAdmin ? state.pendingRegistrations : 0;
  const update = isAdmin ? state.availableUpdate : undefined;
  adminUpdateBadge.hidden = !update;
  adminUpdateBadge.textContent = 'Update';
  adminUpdateBadge.title = update ? `Inumio ${update.version} is available` : '';
  const labels = ['Admin'];
  if (count > 0) {
    labels.push(`${count} registration${count === 1 ? '' : 's'} waiting for approval`);
  }
  if (update) labels.push(`Inumio ${update.version} is available`);
  adminButton.setAttribute('aria-label', labels.join(', '));
}

function applyRegistrationAdminState(value: RegistrationAdminState): void {
  state.adminRegistrations = value;
  state.pendingRegistrations = value.pendingCount;
  renderRegistrationBadges();
  renderAdminRegistrations();
}

async function loadAdminRegistrations(): Promise<void> {
  try {
    const response = await api<RegistrationAdminState>('/api/admin/registrations');
    applyRegistrationAdminState(response);
  } catch (error) {
    handleApiError(error, 'could not load registrations');
  }
}

function renderAdminRegistrations(): void {
  const registrations = state.adminRegistrations;
  adminRegistrationsEnabled.checked = registrations.enabled;
  adminRegistrationsNote.textContent = registrations.enabled
    ? 'Registration is on. New requests wait below until you approve them. Turning it off stops new requests; this queue stays.'
    : 'Registration is off. The sign-in page has no Create an account link; pending requests still wait below.';
  adminRegistrationPendingCount.hidden = registrations.pending.length === 0;
  adminRegistrationPendingCount.textContent = String(registrations.pending.length);
  adminRegistrationPending.replaceChildren();
  if (registrations.pending.length === 0) {
    adminRegistrationPending.append(
      h('div', 'admin-registration-empty', 'No registrations are waiting for approval.'),
    );
  }
  for (const request of registrations.pending) {
    adminRegistrationPending.append(registrationRequestRow(request));
  }
  adminRegistrationDeclinedCount.textContent = String(registrations.declined.length);
  adminRegistrationDeclinedDetails.hidden = registrations.declined.length === 0;
  adminRegistrationDeclined.replaceChildren();
  for (const request of registrations.declined) {
    adminRegistrationDeclined.append(declinedRegistrationRow(request));
  }
}

function registrationRequestRow(request: PendingRegistration): HTMLElement {
  const row = h('div', 'admin-row');
  const main = h('div', 'admin-row-main');
  main.append(
    h('div', 'admin-row-title', request.displayName),
    h(
      'div',
      'admin-row-meta',
      `@${request.username} · requested ${registrationRequestedLabel(request.createdAt)}`,
    ),
  );

  const actions = h('div', 'admin-row-actions');
  const switchLabel = h('label', 'admin-registration-approval');
  switchLabel.append(h('span', undefined, 'Approve'));
  const switchWrap = h('span', 'setup-switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', `Approve @${request.username}`);
  const track = h('span', 'setup-switch-track');
  track.setAttribute('aria-hidden', 'true');
  track.append(h('span', 'setup-switch-thumb'));
  switchWrap.append(input, track);
  switchLabel.append(switchWrap);
  input.addEventListener('change', () => {
    if (!input.checked) return;
    const confirmed = window.confirm(
      `Approve ${request.displayName} (@${request.username})?

` +
        'This creates their account and cannot be undone from this switch. ' +
        'You can delete the account later under Users.',
    );
    if (!confirmed) {
      input.checked = false;
      return;
    }
    input.disabled = true;
    void decideRegistration(request, 'approve', input);
  });

  const decline = h('button', 'admin-action danger', 'Decline');
  decline.type = 'button';
  decline.addEventListener('click', () => {
    const confirmed = window.confirm(
      `Decline ${request.displayName} (@${request.username})?

` +
        'No account is created and their recovery codes and email are erased. ' +
        'The username stays reserved. This cannot be approved later.',
    );
    if (!confirmed) return;
    decline.disabled = true;
    void decideRegistration(request, 'decline', input, decline);
  });
  actions.append(switchLabel, decline);
  row.append(main, actions);
  return row;
}

async function decideRegistration(
  request: PendingRegistration,
  decision: 'approve' | 'decline',
  approvalSwitch: HTMLInputElement,
  declineButton?: HTMLButtonElement,
): Promise<void> {
  let response: RegistrationAdminState;
  try {
    response = await api<RegistrationAdminState>(
      `/api/admin/registrations/${encodeURIComponent(request.id)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision }) },
    );
  } catch (error) {
    approvalSwitch.checked = false;
    approvalSwitch.disabled = false;
    if (declineButton) declineButton.disabled = false;
    handleApiError(error, 'could not update the registration');
    return;
  }
  applyRegistrationAdminState(response);
  showToast(
    decision === 'approve'
      ? `${request.displayName} is approved and can sign in.`
      : `${request.displayName} was declined; no account was created.`,
  );
  // Approval adds a user row. The decision is already applied and announced; a failed
  // list refresh must not make it look as if the decision failed.
  try {
    await refreshAdmin();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showLogin();
  }
}

function declinedRegistrationRow(
  request: RegistrationAdminState['declined'][number],
): HTMLElement {
  const row = h('div', 'admin-row');
  const main = h('div', 'admin-row-main');
  main.append(
    h('div', 'admin-row-title', request.displayName),
    h(
      'div',
      'admin-row-meta',
      `@${request.username} · declined${request.decidedAt ? ` ${registrationRequestedLabel(request.decidedAt)}` : ''}`,
    ),
  );
  const actions = h('div', 'admin-row-actions');
  const release = h('button', 'admin-action', 'Release username');
  release.type = 'button';
  release.addEventListener('click', () => {
    const confirmed = window.confirm(
      `Release @${request.username}?

` +
        'The declined request is removed and the username can be submitted again. ' +
        'No account is created.',
    );
    if (!confirmed) return;
    release.disabled = true;
    void (async () => {
      try {
        const response = await api<RegistrationAdminState>(
          `/api/admin/registrations/${encodeURIComponent(request.id)}`,
          { method: 'DELETE' },
        );
        applyRegistrationAdminState(response);
        showToast(`@${request.username} can apply again.`);
      } catch (error) {
        release.disabled = false;
        handleApiError(error, 'could not release the username');
      }
    })();
  });
  actions.append(release);
  row.append(main, actions);
  return row;
}

async function loadServerInfo(): Promise<void> {
  try {
    const info = await api<ServerInfo>('/api/admin/health');
    state.serverInfo = info;
    adminVersion.textContent = `v${info.version}`;
    adminInstance.textContent = info.instanceId.slice(0, 8);
    adminInstance.title = info.instanceId;
    adminPid.textContent = String(info.pid);
    adminStarted.textContent = new Date(info.startedAt).toLocaleString('en-US');
    adminStarted.title = info.startedAt;
    adminRestartMode.textContent = info.restartMode;
  } catch {
    adminVersion.textContent = 'v—';
    adminInstance.textContent = 'unavailable';
    adminInstance.removeAttribute('title');
    adminPid.textContent = '—';
    adminStarted.textContent = '—';
    adminRestartMode.textContent = '—';
  }
}

let adminUpdateChecking = false;
let adminUpdateRequestError: string | undefined;
let adminUpdateSettingsBusy = false;
let announcedUpdateReleaseId: string | undefined;

function updateWhen(value: string): string {
  return new Date(value).toLocaleString('en-US');
}

function updateFormatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function updateStageLabel(stage: string | undefined): string {
  switch (stage) {
    case 'validate':
      return 'Validating the package';
    case 'install':
      return 'Installing the new release files';
    case 'preflight':
      return 'Checking the database';
    case 'hold-traffic':
      return 'Pausing new requests';
    case 'stop':
      return 'Stopping Inumio';
    case 'snapshot':
      return 'Saving a restore point';
    case 'safety-snapshot':
      return 'Saving a safety copy of the current version';
    case 'restore':
      return 'Restoring the previous data';
    case 'migrate':
      return 'Updating the database';
    case 'switch':
      return 'Switching releases';
    case 'start':
      return 'Starting Inumio';
    case 'health':
      return 'Waiting for Inumio to answer';
    case 'admit':
      return 'Restoring normal traffic';
    case 'rollback':
      return 'Restoring the previous version';
    case 'complete':
      return 'Finishing the update';
    default:
      return 'Preparing the update';
  }
}

function updateStageProgress(stage: string | undefined): number {
  const progress: Record<string, number> = {
    validate: 4,
    install: 12,
    preflight: 20,
    'hold-traffic': 28,
    stop: 34,
    snapshot: 42,
    'safety-snapshot': 32,
    restore: 52,
    migrate: 55,
    switch: 68,
    start: 76,
    health: 88,
    admit: 96,
    rollback: 45,
    complete: 100,
  };
  return progress[stage ?? ''] ?? 2;
}

function updateJobIsActive(job: UpdateJobView): boolean {
  return job.state === 'queued' || job.state === 'running';
}

function renderAdminUpdateControl(): void {
  const control = state.adminUpdateControl;
  const canOpen = Boolean(control?.available && control.canStart);
  adminUpdateOpen.hidden = !canOpen;
  adminUpdateHistory.hidden = !control?.available;
  adminUpdateOpen.disabled = !canOpen;
  adminUpdateOpen.textContent = state.availableUpdate
    ? `Update to v${state.availableUpdate.version}…`
    : 'Update Inumio…';

  let note = '';
  let tone = '';
  if (!control) {
    note = 'Browser installation status is unavailable.';
  } else if (!control.available) {
    note = control.reason ?? 'Browser installation is not enabled on this installation.';
  } else if (control.recoveryRequired) {
    note = 'An earlier update needs operator recovery. Another update is disabled until it is resolved.';
    tone = 'error';
  } else if (control.status?.activeJob) {
    note = 'An update is already in progress.';
  } else {
    note = 'Signed releases can be installed from this page.';
  }
  adminUpdateInstall.textContent = note;
  if (tone) adminUpdateInstall.dataset.tone = tone;
  else delete adminUpdateInstall.dataset.tone;

  const job = control?.status?.activeJob ?? control?.blockingJob ?? control?.status?.jobs?.[0];
  if (!job) {
    adminUpdateJob.hidden = true;
    adminUpdateJob.textContent = '';
    delete adminUpdateJob.dataset.tone;
    adminUpdateRollback.hidden = true;
    delete adminUpdateRollback.dataset.snapshotJobId;
    adminUpdateReinstate.hidden = true;
    delete adminUpdateReinstate.dataset.snapshotJobId;
    return;
  }
  let message: string;
  let jobTone = '';
  const rollback = job.kind === 'rollback';
  const action = rollback ? 'restore' : 'update';
  if (updateJobIsActive(job)) {
    message = `${rollback ? 'Restore' : 'Update'} in progress${job.stage ? `: ${updateStageLabel(job.stage)}.` : '.'}`;
  } else if (job.state === 'succeeded') {
    message = job.fromVersion && job.toVersion
      ? `The last ${action} completed: v${job.fromVersion} → v${job.toVersion} (${updateWhen(job.updatedAt)}).`
      : `The last ${action} completed (${updateWhen(job.updatedAt)}).`;
    jobTone = 'ok';
  } else if (job.state === 'rolled_back') {
    message = `The last ${action} was rolled back: ${job.message ?? 'the previous version was restored.'}`;
    jobTone = 'warn';
  } else if (job.state === 'interrupted') {
    message = job.recoveredAt
      ? `The last ${action} was interrupted and recovered by ${job.recoveredBy ?? 'an operator'} at ${updateWhen(job.recoveredAt)}.`
      : `The last ${action} was interrupted. ${job.message ?? 'Inspect the installation before trying again.'}`;
    jobTone = job.recoveredAt ? 'warn' : 'error';
  } else {
    message = `The last ${action} failed${job.recoveryRequired ? ' and needs operator recovery' : ''}: ${job.message ?? 'no detail was recorded.'}${job.rollbackError ? ` Rollback: ${job.rollbackError}` : ''}`;
    jobTone = 'error';
  }
  adminUpdateJob.hidden = false;
  adminUpdateJob.textContent = message;
  if (jobTone) adminUpdateJob.dataset.tone = jobTone;
  else delete adminUpdateJob.dataset.tone;

  const latest = control?.status?.jobs?.[0];
  const usable = (candidate: UpdateJobView): boolean =>
    (candidate.kind ?? 'update') === 'update' &&
    candidate.state === 'succeeded' &&
    Boolean(candidate.snapshotId) &&
    candidate.restoreAvailable !== false &&
    Boolean(candidate.fromVersion) &&
    Boolean(candidate.toVersion);
  // Prefer the latest completed update as before. After a restore, the latest job is
  // the rollback itself, so fall back to the most recent completed update whose target
  // is the currently running version. That makes older retained restore points
  // reachable one step at a time.
  const currentVersion = state.adminUpdates?.currentVersion;
  const restorable =
    control?.available &&
    control.canStart &&
    !control.recoveryRequired &&
    !control.status?.activeJob &&
    (latest && usable(latest)
      ? latest
      : currentVersion
        ? control.status?.jobs.find(
            (candidate) => usable(candidate) && candidate.toVersion === currentVersion,
          )
        : undefined);
  adminUpdateRollback.hidden = !restorable;
  if (restorable) {
    adminUpdateRollback.textContent =
      restorable.fromReleaseAvailable === false
        ? `Get v${restorable.fromVersion} to restore`
        : `Restore v${restorable.fromVersion}`;
    adminUpdateRollback.dataset.snapshotJobId = restorable.id;
  } else {
    delete adminUpdateRollback.dataset.snapshotJobId;
  }
  const reinstatable =
    control?.available &&
    control.canStart &&
    !control.recoveryRequired &&
    !control.status?.activeJob &&
    currentVersion
      ? control.status?.jobs.find(
          (candidate) =>
            candidate.kind === 'rollback' &&
            candidate.state === 'succeeded' &&
            Boolean(candidate.safetySnapshotId) &&
            candidate.reinstatementAvailable !== false &&
            Boolean(candidate.fromVersion) &&
            Boolean(candidate.toVersion) &&
            candidate.toVersion === currentVersion,
        )
      : undefined;
  adminUpdateReinstate.hidden = !reinstatable;
  if (reinstatable) {
    adminUpdateReinstate.textContent =
      reinstatable.fromReleaseAvailable === false
        ? `Get v${reinstatable.fromVersion} to reinstate`
        : `Reinstate v${reinstatable.fromVersion}`;
    adminUpdateReinstate.dataset.snapshotJobId = reinstatable.id;
  } else {
    delete adminUpdateReinstate.dataset.snapshotJobId;
  }
}

let updateHistoryRequest = 0;

function renderUpdateHistory(jobs: UpdateJobView[]): void {
  updateHistoryList.replaceChildren();
  updateHistoryEmpty.hidden = jobs.length > 0;
  const control = state.adminUpdateControl;
  const currentVersion = state.adminUpdates?.currentVersion;
  const canAct = Boolean(control?.available && control.canStart && !control.recoveryRequired);
  for (const job of jobs) {
    const row = document.createElement('article');
    row.className = 'update-history-row';
    row.dataset.state = job.state;
    const main = document.createElement('div');
    main.className = 'update-history-main';
    const title = document.createElement('strong');
    const kind = job.kind === 'rollback' ? 'Restore' : 'Update';
    title.textContent = job.fromVersion || job.toVersion
      ? `${kind} v${job.fromVersion ?? '?'} → v${job.toVersion ?? '?'}`
      : `${kind} job`;
    main.append(title);
    const meta = document.createElement('span');
    meta.className = 'update-history-meta';
    meta.textContent = `${updateWhen(job.updatedAt)} · ${job.state.replace(/_/g, ' ')}${job.recoveryRequired ? ' · recovery required' : ''}${job.recoveredAt ? ' · recovered by operator' : ''}`;
    main.append(meta);
    if (job.message) {
      const message = document.createElement('p');
      message.className = 'update-history-message';
      message.textContent = job.message;
      main.append(message);
    }
    row.append(main);
    let action: { label: string; mode: 'restore' | 'reinstate' } | undefined;
    if (
      canAct &&
      currentVersion &&
      job.state === 'succeeded' &&
      job.toVersion === currentVersion &&
      job.fromVersion
    ) {
      if ((job.kind ?? 'update') === 'update' && job.snapshotId && job.restoreAvailable !== false) {
        action = {
          label:
            job.fromReleaseAvailable === false
              ? `Get v${job.fromVersion} to restore`
              : `Restore v${job.fromVersion}`,
          mode: 'restore',
        };
      } else if (job.kind === 'rollback' && job.safetySnapshotId && job.reinstatementAvailable !== false) {
        action = {
          label:
            job.fromReleaseAvailable === false
              ? `Get v${job.fromVersion} to reinstate`
              : `Reinstate v${job.fromVersion}`,
          mode: 'reinstate',
        };
      }
    }
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'admin-update-link update-history-action';
      button.textContent = action.label;
      button.addEventListener('click', () => {
        closeModal(updateHistoryModal);
        if (job.fromReleaseAvailable === false) {
          openRestoreAcquisitionWizard(job, action!.mode);
        } else {
          openRollbackModal(job, action!.mode);
        }
      });
      row.append(button);
    }
    updateHistoryList.append(row);
  }
}

async function openUpdateHistory(): Promise<void> {
  if (!state.adminUpdateControl?.available) return;
  const request = ++updateHistoryRequest;
  updateHistoryError.hidden = true;
  updateHistoryEmpty.hidden = true;
  updateHistoryList.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'update-history-empty';
  loading.textContent = 'Loading history…';
  updateHistoryList.append(loading);
  openModal(updateHistoryModal);
  updateHistoryTitle.focus();
  try {
    const history = await api<UpdateHistoryView>('/api/admin/updates/history');
    if (request !== updateHistoryRequest || updateHistoryModal.hidden) return;
    renderUpdateHistory(history.jobs);
  } catch (error) {
    if (request !== updateHistoryRequest || updateHistoryModal.hidden) return;
    updateHistoryList.replaceChildren();
    updateHistoryError.textContent = error instanceof Error ? error.message : 'The update history could not be loaded.';
    updateHistoryError.hidden = false;
  }
}

function announceAvailableUpdate(version: string, releaseId: string): void {
  if (announcedUpdateReleaseId === releaseId) return;
  announcedUpdateReleaseId = releaseId;
  showToast(`Inumio ${version} is available. Open Admin → Server to install it.`);
}

function checkedFeedUpdate(view: AdminUpdatesView | undefined) {
  const attempt = view?.lastAttempt;
  if (!attempt || !view) return undefined;
  const release = attempt.release;
  if (!release || !checkedUpgradePath(attempt, view.currentVersion)) return undefined;
  return { attempt, release };
}

function renderAdminUpdates(): void {
  const view = state.adminUpdates;
  adminUpdateCheck.textContent = adminUpdateChecking ? 'Checking…' : 'Check for new versions';
  if (!view) {
    adminUpdateCheck.disabled = true;
    adminUpdateAuto.checked = false;
    adminUpdateAuto.disabled = true;
    adminUpdateAuto.title = 'Update information is unavailable.';
    adminUpdateStatus.dataset.tone = adminUpdateRequestError ? 'error' : '';
    adminUpdateStatus.textContent = adminUpdateRequestError ?? 'Update information is unavailable.';
    adminUpdateFeed.textContent = '';
    renderAdminUpdateControl();
    return;
  }
  adminUpdateCheck.disabled = adminUpdateChecking || !view.checkAvailable;
  adminUpdateAuto.checked = view.autoCheck;
  adminUpdateAuto.disabled = adminUpdateSettingsBusy || !view.checkAvailable;
  if (!view.checkAvailable) {
    adminUpdateAuto.title =
      view.unavailableReason ?? 'This installation cannot check for new versions.';
  } else {
    adminUpdateAuto.removeAttribute('title');
  }
  const attempt = view.lastAttempt;
  const feedUpdate = checkedFeedUpdate(view);
  state.availableUpdate = feedUpdate
    ? { version: feedUpdate.release.version, releaseId: feedUpdate.release.releaseId }
    : undefined;
  renderAdminMenuBadges();
  if (feedUpdate) {
    announceAvailableUpdate(feedUpdate.release.version, feedUpdate.release.releaseId);
  }
  adminUpdateFeed.textContent = view.feedUrl
    ? `${
        view.feedSource === 'development'
          ? 'Local development feed'
          : view.feedSource === 'official'
            ? 'Official update feed'
            : 'Update feed'
      }: ${view.feedUrl}`
    : '';

  adminUpdateStatus.dataset.tone = '';
  if (adminUpdateChecking) {
    adminUpdateStatus.textContent = 'Checking for a new version…';
  } else if (adminUpdateRequestError) {
    adminUpdateStatus.dataset.tone = 'error';
    adminUpdateStatus.textContent = adminUpdateRequestError;
  } else if (!view.checkAvailable) {
    adminUpdateStatus.textContent =
      view.unavailableReason ?? 'This installation cannot check for new versions.';
  } else {
    if (!attempt) {
      adminUpdateStatus.textContent = view.autoCheck
        ? 'No check has been run yet. Automatic checks are on.'
        : 'No check has been run yet. Automatic checks are off.';
    } else if (attempt.outcome === 'available' && attempt.release) {
      if (feedUpdate) {
        adminUpdateStatus.textContent = `Inumio ${attempt.release.version} is available (checked ${updateWhen(attempt.at)}).`;
      } else if (!attempt.path || attempt.path.length === 0) {
        adminUpdateStatus.dataset.tone = 'error';
        adminUpdateStatus.textContent = `Inumio ${attempt.release.version} is available, but there is no signed upgrade path from v${view.currentVersion} to v${attempt.release.version}. Restore an earlier release first.`;
      } else {
        adminUpdateStatus.textContent = `Inumio ${attempt.release.version} is available, but it has no downloadable package. Upload a package instead.`;
      }
    } else if (attempt.outcome === 'up-to-date') {
      adminUpdateStatus.textContent = `Inumio is up to date (checked ${updateWhen(attempt.at)}).`;
    } else {
      const lastSuccess = view.lastSuccessful
        ? ` Last successful check: ${updateWhen(view.lastSuccessful.at)}.`
        : '';
      adminUpdateStatus.dataset.tone = 'error';
      adminUpdateStatus.textContent = `Couldn’t check for updates: ${attempt.message ?? 'the check failed.'}${lastSuccess}`;
    }
  }
  renderAdminUpdateControl();
}

async function loadAdminUpdates(): Promise<void> {
  if (!state.user || state.user.role !== 'admin') return;
  try {
    state.adminUpdates = await api<AdminUpdatesView>('/api/admin/updates');
    adminUpdateRequestError = undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    state.adminUpdates = undefined;
    adminUpdateRequestError = error instanceof Error ? error.message : 'Update information is unavailable.';
  }
  try {
    state.adminUpdateControl = await api<UpdateControllerView>('/api/admin/updates/controller');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    state.adminUpdateControl = undefined;
  }
  renderAdminUpdates();
}

async function checkForUpdates(): Promise<void> {
  if (adminUpdateChecking || !state.adminUpdates?.checkAvailable) return;
  adminUpdateChecking = true;
  adminUpdateRequestError = undefined;
  renderAdminUpdates();
  try {
    state.adminUpdates = await api<AdminUpdatesView>('/api/admin/updates/check', { method: 'POST' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      adminUpdateChecking = false;
      showLogin();
      return;
    }
    adminUpdateRequestError = error instanceof Error ? error.message : 'The update check could not be started.';
  } finally {
    adminUpdateChecking = false;
  }
  renderAdminUpdates();
}

async function setAutomaticUpdateChecks(enabled: boolean): Promise<void> {
  const current = state.adminUpdates;
  if (!current || adminUpdateSettingsBusy) {
    if (!current) adminUpdateAuto.checked = false;
    return;
  }
  if (enabled && !current.checkAvailable) {
    adminUpdateAuto.checked = current.autoCheck;
    showToast(current.unavailableReason ?? 'Update checking is unavailable on this installation.');
    return;
  }
  adminUpdateSettingsBusy = true;
  adminUpdateRequestError = undefined;
  if (enabled) adminUpdateChecking = true;
  renderAdminUpdates();
  try {
    state.adminUpdates = await api<AdminUpdatesView>('/api/admin/updates/settings', {
      method: 'PATCH',
      body: JSON.stringify({ autoCheck: enabled }),
    });
    if (!enabled) {
      showToast('Automatic update checks disabled.');
    } else if (state.adminUpdates.lastAttempt?.outcome !== 'available') {
      // When the immediate check finds a version, renderAdminUpdates announces it;
      // a generic "enabled" toast must not overwrite that more useful message.
      showToast('Automatic update checks enabled. Inumio will check periodically.');
    }
  } catch (error) {
    adminUpdateAuto.checked = current.autoCheck;
    if (error instanceof ApiError && error.status === 401) {
      adminUpdateSettingsBusy = false;
      adminUpdateChecking = false;
      showLogin();
      return;
    }
    handleApiError(error, 'Could not save the automatic update check setting.');
  } finally {
    adminUpdateSettingsBusy = false;
    adminUpdateChecking = false;
  }
  renderAdminUpdates();
}

type UpdateWizardStep = 'choose' | 'upload' | 'review' | 'start';
const UPDATE_WIZARD_STEPS: UpdateWizardStep[] = ['choose', 'upload', 'review', 'start'];
let updateWizardStep: UpdateWizardStep = 'choose';
let updateWizardOpen = false;
let updateWizardFile: File | undefined;
let updateWizardUploadSession: UpdateUploadView | undefined;
let updateWizardPreparation: UpdatePreparationView | undefined;
let updateWizardPathSteps: UpdatePreparationView[] = [];
let updateWizardJob: UpdateJobView | undefined;
let updateWizardAbort: AbortController | undefined;
let updateWizardPollTimer: number | undefined;
let updateWizardBusy = false;
let updateWizardStarting = false;
let updateWizardSource: 'upload' | 'feed' = 'upload';
let updateWizardFeedRelease: UpdateRelease | undefined;
let updateWizardRestoreJob: UpdateJobView | undefined;
let updateWizardRestoreMode: 'restore' | 'reinstate' = 'restore';
let rollbackSourceJob: UpdateJobView | undefined;
let rollbackJob: UpdateJobView | undefined;
let rollbackMode: 'restore' | 'reinstate' = 'restore';
let rollbackPreparation: { preparationId: string; manifestSha256: string } | undefined;
let rollbackPollTimer: number | undefined;
let rollbackBusy = false;

function updateWizardSetStep(step: UpdateWizardStep, focus = true): void {
  updateWizardStep = step;
  const sections: Record<UpdateWizardStep, HTMLElement> = {
    choose: updateWizardChoose,
    upload: updateWizardUpload,
    review: updateWizardReview,
    start: updateWizardStart,
  };
  const titles: Record<UpdateWizardStep, HTMLHeadingElement> = {
    choose: updateChooseTitle,
    upload: updateUploadTitle,
    review: updateReviewTitle,
    start: updateStartTitle,
  };
  for (const name of UPDATE_WIZARD_STEPS) sections[name].hidden = name !== step;
  const active = UPDATE_WIZARD_STEPS.indexOf(step);
  const items = updateWizard.querySelectorAll<HTMLElement>('#update-wizard-steps [data-update-step]');
  items.forEach((item, index) => {
    item.classList.toggle('active', index === active);
    item.classList.toggle('done', index < active);
  });
  if (focus) titles[step].focus();
}

function renderUpdateWizardMode(): void {
  const restore = updateWizardRestoreJob;
  const restoring = Boolean(restore);
  updateWizardCrumb.textContent = restoring ? 'Restore' : 'Update';
  updateChooseEyebrow.textContent = restoring ? 'Restore release' : 'Install update';
  updateChooseTitle.textContent = restoring
    ? `Get v${restore?.fromVersion ?? 'release'}`
    : 'Choose a package';
  updateChooseLead.textContent = restoring
    ? 'This release is no longer on the server. Download the signed release from the update feed or upload its package, then continue to restore the saved data.'
    : 'Install the release the update feed offers, or upload a signed Inumio release package. Nothing is installed until you review the release and confirm it with your password.';
  updateUploadEyebrow.textContent = restoring ? 'Verify restore release' : 'Verify package';
  updateReviewEyebrow.textContent = restoring ? 'Review restore' : 'Review update';
  updateReviewLead.textContent = restoring
    ? 'Check the release details, then continue to the restore confirmation. Inumio will briefly stop serving requests while it restores the saved data.'
    : 'Check the release details, then confirm with your current password. Inumio will briefly stop serving requests while it installs the update.';
  updateStartEyebrow.textContent = restoring ? 'Restore' : 'Install update';
  updateReviewFromLabel.textContent = restoring ? 'Current release' : 'Installed';
  updateReviewToLabel.textContent = restoring ? 'Restore release' : 'New release';
  updateReviewDatabaseLabel.textContent = restoring ? 'Data' : 'Database';
  updateReviewBridgeLabel.textContent = restoring ? 'Restore point' : 'Bridge';
  updateReviewTitle.textContent = restoring ? 'Release ready to restore' : 'Review update';
  const labels: Record<UpdateWizardStep, string> = {
    choose: restoring ? 'Release' : 'Package',
    upload: 'Verify',
    review: 'Review',
    start: restoring ? 'Restore' : 'Install',
  };
  const items = updateWizard.querySelectorAll<HTMLElement>('#update-wizard-steps [data-update-step]');
  items.forEach((item, index) => {
    const step = UPDATE_WIZARD_STEPS[index];
    if (!step) return;
    const label = item.querySelector('span:last-child');
    if (label) label.textContent = labels[step];
  });
}

function resetUpdateWizardState(): void {
  updateWizardStep = 'choose';
  updateWizardFile = undefined;
  updateWizardUploadSession = undefined;
  updateWizardPreparation = undefined;
  updateWizardPathSteps = [];
  updateWizardJob = undefined;
  updateWizardAbort = undefined;
  updateWizardBusy = false;
  updateWizardStarting = false;
  updateWizardSource = 'upload';
  updateWizardFeedRelease = undefined;
  updateWizardRestoreJob = undefined;
  updateWizardRestoreMode = 'restore';
  updateUploadTitle.textContent = 'Uploading and verifying';
  updateUploadLead.textContent = 'The package is uploaded in small pieces, then every file is checked against its signed release manifest before installation can start.';
  updateUploadCancel.textContent = 'Cancel upload';
  updateFile.value = '';
  updateFileCard.hidden = true;
  updateChooseError.hidden = true;
  updateChooseContinue.disabled = true;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadStatus.textContent = '';
  updateUploadName.textContent = '';
  updateUploadBytes.textContent = '';
  updateUploadProgress.classList.remove('is-verifying', 'is-success', 'is-warning', 'is-error');
  updateUploadBar.style.width = '0%';
  updatePassword.value = '';
  updateReviewConfirm.hidden = false;
  updateReviewError.hidden = true;
  updateReviewNotes.hidden = true;
  updateReviewWarnings.hidden = true;
  updateReviewBlockers.hidden = true;
  updateStartError.hidden = true;
  updateStartTitle.textContent = 'Updating Inumio';
  updateStartVersion.textContent = '';
  updateStartJob.textContent = '';
  updateStartStatus.textContent = '';
  updateStartHint.textContent = '';
  updateStartProgress.classList.remove('is-verifying', 'is-success', 'is-warning', 'is-error');
  updateStartBar.style.width = '0%';
  updateStartProgress.setAttribute('aria-valuenow', '0');
  updateStartClose.hidden = true;
  updateStartReload.hidden = true;
  updateWizardClose.disabled = false;
  updateStartSubmit.disabled = false;
  updateStartSubmit.textContent = 'Install update';
  renderUpdateWizardMode();
}

function renderUpdateFeedChoice(): void {
  const restore = updateWizardRestoreJob;
  if (restore) {
    updateFeedChoice.hidden = false;
    updateUploadDivider.hidden = false;
    updateFeedHint.hidden = true;
    updateFeedVersion.textContent = `v${restore.fromVersion ?? ''}`;
    updateFeedMeta.textContent = `Release ${restore.fromReleaseId ?? ''} · restore point ${restore.id.slice(0, 8)}`;
    updateFeedDownload.disabled = false;
    return;
  }
  const view = state.adminUpdates;
  const attempt = view?.lastAttempt;
  const release = attempt?.outcome === 'available' ? attempt.release : undefined;
  const usable = Boolean(checkedFeedUpdate(view));
  updateFeedChoice.hidden = !usable;
  updateUploadDivider.hidden = !usable;
  updateFeedHint.hidden = usable;
  if (usable && release && attempt) {
    updateFeedVersion.textContent = `v${release.version}`;
    updateFeedMeta.textContent = `Release ${release.releaseId} · checked ${updateWhen(attempt.at)}`;
    updateFeedDownload.disabled = false;
    return;
  }
  if (!view) {
    updateFeedHint.textContent = 'Update information is unavailable. You can still upload a package.';
  } else if (!view.checkAvailable) {
    updateFeedHint.textContent = 'Update checking is unavailable on this installation. You can still upload a package.';
  } else if (attempt?.outcome === 'available' && attempt.release && !attempt.release.package) {
    updateFeedHint.textContent = 'The checked release has no downloadable package. Upload a package instead.';
  } else if (attempt?.outcome === 'available' && attempt.release) {
    updateFeedHint.textContent = `There is no signed upgrade path from v${view.currentVersion} to v${attempt.release.version}. Restore an earlier release first, or upload a package.`;
  } else {
    updateFeedHint.textContent = 'No feed release is ready. Run Check for new versions, or upload a package.';
  }
}

function openUpdateWizard(): void {
  if (updateWizardOpen) return;
  const control = state.adminUpdateControl;
  if (!control?.available) {
    showToast(control?.reason ?? 'Browser updates are not available on this installation.');
    return;
  }
  if (!control.canStart) {
    showToast('An update cannot start right now. Check the update status for details.');
    return;
  }
  resetUpdateWizardState();
  renderUpdateFeedChoice();
  updateWizardOpen = true;
  appView.setAttribute('inert', '');
  document.body.classList.add('update-wizard-open');
  updateWizard.hidden = false;
  updateWizardSetStep('choose');
}

function openRestoreAcquisitionWizard(job: UpdateJobView, mode: 'restore' | 'reinstate'): void {
  if (updateWizardOpen) return;
  const control = state.adminUpdateControl;
  if (!control?.available) {
    showToast(control?.reason ?? 'Browser updates are not available on this installation.');
    return;
  }
  if (!control.canStart) {
    showToast('A restore cannot start right now. Check the update status for details.');
    return;
  }
  resetUpdateWizardState();
  updateWizardRestoreJob = job;
  updateWizardRestoreMode = mode;
  renderUpdateWizardMode();
  renderUpdateFeedChoice();
  updateWizardOpen = true;
  appView.setAttribute('inert', '');
  document.body.classList.add('update-wizard-open');
  updateWizard.hidden = false;
  updateWizardSetStep('choose');
}

function closeUpdateWizard(force = false): void {
  if (!updateWizardOpen) return;
  if (!force && (updateWizardStarting || (updateWizardJob && updateJobIsActive(updateWizardJob)))) return;
  if (updateWizardPollTimer !== undefined) {
    window.clearTimeout(updateWizardPollTimer);
    updateWizardPollTimer = undefined;
  }
  if (updateWizardAbort) {
    updateWizardAbort.abort();
    updateWizardAbort = undefined;
  }
  const uploadId = updateWizardUploadSession?.uploadId;
  updateWizardUploadSession = undefined;
  if (uploadId) {
    void fetch(`/api/admin/updates/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    }).catch(() => undefined);
  }
  updateWizardOpen = false;
  updateWizard.hidden = true;
  appView.removeAttribute('inert');
  document.body.classList.remove('update-wizard-open');
  resetUpdateWizardState();
  updateWizardChoose.hidden = false;
  updateWizardUpload.hidden = true;
  updateWizardReview.hidden = true;
  updateWizardStart.hidden = true;
  updateChooseTitle.focus();
  void loadAdminUpdates();
}

function setUpdateChooseError(message: string): void {
  updateChooseError.textContent = message;
  updateChooseError.hidden = message.length === 0;
}

function renderUpdateChooseFile(): void {
  if (!updateWizardFile) {
    updateFileCard.hidden = true;
    updateChooseContinue.disabled = true;
    return;
  }
  updateFileCard.hidden = false;
  updateFileName.textContent = updateWizardFile.name;
  updateFileSize.textContent = updateFormatBytes(updateWizardFile.size);
  updateChooseContinue.disabled = false;
}

function selectUpdateFile(file: File | undefined): void {
  updateWizardFile = undefined;
  updateWizardUploadSession = undefined;
  updateWizardPreparation = undefined;
  updateWizardPathSteps = [];
  setUpdateChooseError('');
  if (file) {
    if (!/\.(?:tar\.gz|tgz)$/i.test(file.name)) {
      setUpdateChooseError('Choose an Inumio .tar.gz release package.');
    } else if (file.size <= 0) {
      setUpdateChooseError('The package is empty.');
    } else {
      updateWizardFile = file;
    }
  }
  updateFile.value = '';
  renderUpdateChooseFile();
}

function deleteUpdateUploadSession(uploadId: string): void {
  void fetch(`/api/admin/updates/uploads/${encodeURIComponent(uploadId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  }).catch(() => undefined);
}

function abortUpdateUpload(): void {
  if (updateWizardAbort) {
    updateWizardAbort.abort();
    updateWizardAbort = undefined;
  }
  const uploadId = updateWizardUploadSession?.uploadId;
  updateWizardUploadSession = undefined;
  if (uploadId) deleteUpdateUploadSession(uploadId);
  updateWizardBusy = false;
}

function updateSetProgress(
  progress: HTMLElement,
  bar: HTMLElement,
  percent: number,
  tone?: 'success' | 'warning' | 'error',
): void {
  progress.classList.remove('is-verifying', 'is-success', 'is-warning', 'is-error');
  if (tone === 'success') progress.classList.add('is-success');
  if (tone === 'warning') progress.classList.add('is-warning');
  if (tone === 'error') progress.classList.add('is-error');
  bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progress.setAttribute('aria-valuenow', String(Math.round(Math.max(0, Math.min(100, percent)))));
}

function renderUpdateUploadSession(): void {
  const session = updateWizardUploadSession;
  if (!session) return;
  updateUploadName.textContent = session.name;
  updateUploadBytes.textContent = `${updateFormatBytes(session.received)} of ${updateFormatBytes(session.size)}`;
  updateSetProgress(updateUploadProgress, updateUploadBar, (session.received / session.size) * 100);
}

async function updateUploadErrorFromResponse(response: Response): Promise<ApiError> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : undefined;
  return new ApiError(
    response.status,
    typeof body?.error === 'string' ? body.error : `The upload failed (${response.status}).`,
    typeof body?.code === 'string' ? body.code : undefined,
  );
}

async function continueUpdateUpload(resume: boolean): Promise<void> {
  const file = updateWizardFile;
  if (!file || updateWizardBusy) return;
  updateWizardBusy = true;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadCancel.disabled = false;
  updateUploadProgress.classList.remove('is-verifying', 'is-success', 'is-warning', 'is-error');
  const abort = new AbortController();
  updateWizardAbort = abort;
  try {
    let session = updateWizardUploadSession;
    if (session && resume) {
      try {
        session = await api<UpdateUploadView>(
          `/api/admin/updates/uploads/${encodeURIComponent(session.uploadId)}`,
          { signal: abort.signal },
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          session = undefined;
          updateWizardUploadSession = undefined;
        } else {
          throw error;
        }
      }
    }
    if (!session) {
      updateUploadStatus.textContent = 'Preparing the upload…';
      session = await api<UpdateUploadView>('/api/admin/updates/uploads', {
        method: 'POST',
        body: JSON.stringify({ name: file.name, size: file.size }),
        signal: abort.signal,
      });
    }
    if (session.size !== file.size) {
      throw new Error('The upload does not match the selected package size.');
    }
    updateWizardUploadSession = session;
    renderUpdateUploadSession();
    while (session.received < session.size) {
      const start = session.received;
      const end = Math.min(start + session.chunkSize, session.size);
      updateUploadStatus.textContent = `Uploading ${updateFormatBytes(start)} of ${updateFormatBytes(session.size)}…`;
      const response = await fetch(
        `/api/admin/updates/uploads/${encodeURIComponent(session.uploadId)}/chunk?offset=${start}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file.slice(start, end),
          credentials: 'same-origin',
          signal: abort.signal,
        },
      );
      if (!response.ok) throw await updateUploadErrorFromResponse(response);
      session = await response.json() as UpdateUploadView;
      updateWizardUploadSession = session;
      renderUpdateUploadSession();
    }
    updateUploadStatus.textContent = 'Verifying the package signature and contents…';
    updateUploadBytes.textContent = `${updateFormatBytes(file.size)} · finishing`;
    updateUploadProgress.classList.add('is-verifying');
    updateUploadProgress.setAttribute('aria-valuenow', '100');
    const restoreJob = updateWizardRestoreJob;
    const prepared = await api<UpdatePreparationView>(
      `/api/admin/updates/uploads/${encodeURIComponent(session.uploadId)}/complete${
        restoreJob ? `?snapshotJobId=${encodeURIComponent(restoreJob.id)}` : ''
      }`,
      { method: 'POST', signal: abort.signal },
    );
    updateWizardUploadSession = undefined;
    updateWizardPreparation = prepared;
    updateWizardPathSteps = [];
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    renderUpdateReview();
    updateWizardSetStep('review');
  } catch (error) {
    if (abort.signal.aborted) return;
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    updateUploadProgress.classList.remove('is-verifying');
    updateUploadStatus.textContent = 'The upload did not finish.';
    updateUploadError.textContent = error instanceof Error ? error.message : 'The upload did not finish.';
    updateUploadError.hidden = false;
    updateUploadRetry.hidden = false;
    updateUploadOther.hidden = false;
    updateUploadOther.textContent = 'Choose another package';
    updateUploadCancel.hidden = false;
    if (error instanceof ApiError && error.status === 401) {
      closeUpdateWizard(true);
      showLogin();
    }
  } finally {
    if (updateWizardAbort === abort) updateWizardAbort = undefined;
    updateWizardBusy = false;
  }
}

function renderUpdateReview(): void {
  const plan = updateWizardPreparation;
  if (!plan) return;
  const restore = updateWizardRestoreJob;
  const restoring = Boolean(restore);
  updateReviewFrom.textContent = `v${plan.fromVersion}`;
  updateReviewTo.textContent = `v${plan.version}`;
  updateReviewChannel.textContent = plan.channel;
  updateReviewRelease.textContent = plan.releaseId;
  const published = new Date(plan.publishedAt);
  updateReviewPublished.textContent = Number.isNaN(published.getTime())
    ? plan.publishedAt
    : published.toLocaleString('en-US');
  updateReviewMigrations.textContent = restoring
    ? 'The saved data snapshot is restored; no migrations run'
    : plan.pendingMigrations.length === 0
      ? 'No schema migrations'
      : `${plan.pendingMigrations.length} pending: ${plan.pendingMigrations.join(', ')}`;
  updateReviewBridge.textContent = restoring
    ? `Restore point ${restore?.id.slice(0, 8) ?? ''}`
    : updateWizardPathSteps.length > 1
      ? `${updateWizardPathSteps.length} signed releases: ${updateWizardPathSteps.map((step) => `v${step.version}`).join(' → ')}`
      : 'Direct update';
  updateReviewNotes.hidden = !plan.notes;
  updateReviewNotesText.textContent = plan.notes ?? '';
  updateReviewWarnings.hidden = plan.warnings.length === 0;
  updateReviewWarningsList.replaceChildren(
    ...plan.warnings.map((item) => {
      const entry = document.createElement('li');
      entry.textContent = item;
      return entry;
    }),
  );
  updateReviewBlockers.hidden = plan.blockers.length === 0;
  updateReviewBlockersList.replaceChildren(
    ...plan.blockers.map((item) => {
      const entry = document.createElement('li');
      entry.textContent = item;
      return entry;
    }),
  );
  updateReviewTitle.textContent = plan.canStart
    ? restoring
      ? 'Release ready to restore'
      : 'Review update'
    : restoring
      ? 'This release cannot be used to restore'
      : 'This package cannot be installed';
  updateReviewConfirm.hidden = restoring || !plan.canStart;
  updateStartSubmit.hidden = !plan.canStart;
  updateStartSubmit.disabled = false;
  updateStartSubmit.textContent = restoring ? 'Continue to restore' : 'Install update';
  updateReviewError.hidden = true;
  updatePassword.value = '';
  updateWizardClose.disabled = false;
}

function cancelUpdateUpload(keepFile: boolean): void {
  abortUpdateUpload();
  updateWizardSource = 'upload';
  updateWizardFeedRelease = undefined;
  updateWizardPreparation = undefined;
  if (!keepFile) {
    updateWizardFile = undefined;
    updateFile.value = '';
    renderUpdateChooseFile();
  }
  setUpdateChooseError('');
  renderUpdateFeedChoice();
  updateWizardSetStep('choose');
  renderUpdateChooseFile();
}

function startUpdateUpload(): void {
  if (!updateWizardFile || updateWizardBusy) return;
  updateWizardSource = 'upload';
  updateUploadTitle.textContent = 'Uploading and verifying';
  updateUploadLead.textContent = 'The package is uploaded in small pieces, then every file is checked against its signed release manifest before installation can start.';
  updateUploadCancel.textContent = 'Cancel upload';
  updateWizardPreparation = undefined;
  updateWizardPathSteps = [];
  updateWizardJob = undefined;
  updateWizardUploadSession = undefined;
  setUpdateChooseError('');
  updateUploadName.textContent = updateWizardFile.name;
  updateUploadBytes.textContent = `${updateFormatBytes(updateWizardFile.size)}`;
  updateUploadStatus.textContent = 'Preparing the upload…';
  updateSetProgress(updateUploadProgress, updateUploadBar, 0);
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadOther.textContent = 'Choose another package';
  updateUploadCancel.hidden = false;
  updateUploadCancel.disabled = false;
  updateWizardClose.disabled = false;
  updateWizardSetStep('upload');
  void continueUpdateUpload(false);
}

function startUpdateFeedDownload(): void {
  if (updateWizardRestoreJob) {
    startRestoreFeedDownload();
    return;
  }
  const update = checkedFeedUpdate(state.adminUpdates);
  if (!update || updateWizardBusy) return;
  const release = update.release;
  updateWizardSource = 'feed';
  updateWizardFeedRelease = release;
  updateWizardPreparation = undefined;
  updateWizardPathSteps = [];
  updateWizardJob = undefined;
  updateUploadTitle.textContent = 'Downloading and verifying';
  updateUploadLead.textContent = 'The signed package is downloaded from the checked release URL, then every file is verified against its signed manifest before installation can start.';
  updateUploadName.textContent = `Inumio v${release.version}`;
  updateUploadBytes.textContent = `Release ${release.releaseId} · ${release.channel}`;
  updateUploadStatus.textContent = `Downloading and verifying v${release.version}…`;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadCancel.hidden = false;
  updateUploadCancel.disabled = false;
  updateUploadCancel.textContent = 'Cancel download';
  updateUploadProgress.classList.remove('is-success', 'is-warning', 'is-error');
  updateUploadProgress.classList.add('is-verifying');
  updateUploadProgress.setAttribute('aria-valuenow', '0');
  updateWizardClose.disabled = false;
  updateWizardSetStep('upload');
  void continueUpdateFeedDownload();
}

async function continueUpdateFeedDownload(): Promise<void> {
  const release = updateWizardFeedRelease;
  if (!release || updateWizardBusy) return;
  updateWizardBusy = true;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadCancel.hidden = false;
  updateUploadCancel.disabled = false;
  updateUploadCancel.textContent = 'Cancel download';
  updateUploadProgress.classList.add('is-verifying');
  const abort = new AbortController();
  updateWizardAbort = abort;
  try {
    const path = await api<UpdatePathPreparationView>('/api/admin/updates/preparations/feed-path', {
      method: 'POST',
      body: JSON.stringify({ version: release.version, releaseId: release.releaseId }),
      signal: abort.signal,
    });
    const finalPrepared = path.steps[path.steps.length - 1];
    if (!finalPrepared) throw new Error('The bridge path did not return a target release.');
    updateWizardPathSteps = path.steps;
    updateWizardPreparation = {
      ...finalPrepared,
      fromVersion: path.fromVersion,
      pendingMigrations: path.pendingMigrations,
      blockers: path.blockers,
      warnings: path.warnings,
      canStart: path.canStart,
    };
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    renderUpdateReview();
    updateWizardSetStep('review');
  } catch (error) {
    if (abort.signal.aborted) return;
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    updateUploadProgress.classList.remove('is-verifying');
    updateUploadStatus.textContent = 'The feed download did not finish.';
    updateUploadError.textContent = error instanceof Error ? error.message : 'The feed download did not finish.';
    updateUploadError.hidden = false;
    updateUploadRetry.hidden = false;
    updateUploadOther.hidden = false;
    updateUploadOther.textContent = 'Upload a package';
    updateUploadCancel.hidden = false;
    if (error instanceof ApiError && error.status === 401) {
      closeUpdateWizard(true);
      showLogin();
    }
  } finally {
    if (updateWizardAbort === abort) updateWizardAbort = undefined;
    updateWizardBusy = false;
  }
}

function startRestoreFeedDownload(): void {
  const source = updateWizardRestoreJob;
  if (!source || updateWizardBusy) return;
  updateWizardSource = 'feed';
  updateWizardFeedRelease = undefined;
  updateWizardPreparation = undefined;
  updateWizardPathSteps = [];
  updateWizardJob = undefined;
  updateUploadTitle.textContent = 'Downloading and verifying';
  updateUploadLead.textContent = 'The signed release named by the restore point is downloaded from the update feed, then every file is verified against its signed manifest before the restore can start.';
  updateUploadName.textContent = `Inumio v${source.fromVersion ?? ''}`;
  updateUploadBytes.textContent = `Release ${source.fromReleaseId ?? ''} · restore point ${source.id.slice(0, 8)}`;
  updateUploadStatus.textContent = `Downloading and verifying v${source.fromVersion ?? ''}…`;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadCancel.hidden = false;
  updateUploadCancel.disabled = false;
  updateUploadCancel.textContent = 'Cancel download';
  updateUploadProgress.classList.remove('is-success', 'is-warning', 'is-error');
  updateUploadProgress.classList.add('is-verifying');
  updateUploadProgress.setAttribute('aria-valuenow', '0');
  updateWizardClose.disabled = false;
  updateWizardSetStep('upload');
  void continueRestoreFeedDownload();
}

async function continueRestoreFeedDownload(): Promise<void> {
  const source = updateWizardRestoreJob;
  if (!source || updateWizardBusy) return;
  updateWizardBusy = true;
  updateUploadError.hidden = true;
  updateUploadRetry.hidden = true;
  updateUploadOther.hidden = true;
  updateUploadCancel.hidden = false;
  updateUploadCancel.disabled = false;
  updateUploadCancel.textContent = 'Cancel download';
  updateUploadProgress.classList.add('is-verifying');
  const abort = new AbortController();
  updateWizardAbort = abort;
  try {
    const prepared = await api<UpdatePreparationView>(
      '/api/admin/updates/preparations/restore/feed',
      {
        method: 'POST',
        body: JSON.stringify({ snapshotJobId: source.id }),
        signal: abort.signal,
      },
    );
    updateWizardPreparation = prepared;
    updateWizardPathSteps = [];
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    renderUpdateReview();
    updateWizardSetStep('review');
  } catch (error) {
    if (abort.signal.aborted) return;
    updateWizardBusy = false;
    updateWizardAbort = undefined;
    updateUploadProgress.classList.remove('is-verifying');
    updateUploadStatus.textContent = 'The restore download did not finish.';
    updateUploadError.textContent = error instanceof Error ? error.message : 'The restore download did not finish.';
    updateUploadError.hidden = false;
    updateUploadRetry.hidden = false;
    updateUploadOther.hidden = false;
    updateUploadOther.textContent = 'Upload a package';
    updateUploadCancel.hidden = false;
    if (error instanceof ApiError && error.status === 401) {
      closeUpdateWizard(true);
      showLogin();
    }
  } finally {
    if (updateWizardAbort === abort) updateWizardAbort = undefined;
    updateWizardBusy = false;
  }
}

function continueToRestore(): void {
  const source = updateWizardRestoreJob;
  const plan = updateWizardPreparation;
  if (!source || !plan || !plan.canStart) return;
  const mode = updateWizardRestoreMode;
  const preparation = {
    preparationId: plan.preparationId,
    manifestSha256: plan.manifestSha256,
  };
  closeUpdateWizard(true);
  rollbackPreparation = preparation;
  openRollbackModal(source, mode, preparation);
}

async function startUpdateJob(): Promise<void> {
  if (updateWizardRestoreJob) {
    continueToRestore();
    return;
  }
  const plan = updateWizardPreparation;
  if (!plan || !plan.canStart || updateWizardStarting) return;
  if (!updatePassword.value) {
    updateReviewError.textContent = 'Enter your current password to start the update.';
    updateReviewError.hidden = false;
    updatePassword.focus();
    return;
  }
  updateWizardStarting = true;
  updateStartSubmit.disabled = true;
  updateStartSubmit.textContent = 'Starting…';
  updateWizardClose.disabled = true;
  updateReviewError.hidden = true;
  try {
    const { job } = await api<{ job: UpdateJobView }>('/api/admin/updates/jobs', {
      method: 'POST',
      body: JSON.stringify({
        preparationId: plan.preparationId,
        expectedManifestSha256: plan.manifestSha256,
        ...(updateWizardPathSteps.length > 1
          ? {
              intermediate: updateWizardPathSteps.slice(0, -1).map((step) => ({
                preparationId: step.preparationId,
                expectedManifestSha256: step.manifestSha256,
              })),
            }
          : {}),
        currentPassword: updatePassword.value,
      }),
    });
    updateWizardJob = job;
    updateWizardStarting = false;
    updatePassword.value = '';
    updateStartSubmit.disabled = false;
    updateStartSubmit.textContent = 'Install update';
    updateWizardClose.disabled = true;
    renderUpdateStart();
    updateWizardSetStep('start');
    scheduleUpdateJobPoll(500);
  } catch (error) {
    updateWizardStarting = false;
    updateStartSubmit.disabled = false;
    updateStartSubmit.textContent = 'Install update';
    updateWizardClose.disabled = false;
    if (error instanceof ApiError && error.status === 401) {
      closeUpdateWizard(true);
      showLogin();
      return;
    }
    updateReviewError.textContent = error instanceof Error ? error.message : 'The update could not be started.';
    updateReviewError.hidden = false;
    if (error instanceof ApiError && error.status === 403) {
      updatePassword.value = '';
      updatePassword.focus();
    }
  }
}

function renderUpdateStart(): void {
  const job = updateWizardJob;
  const plan = updateWizardPreparation;
  if (plan) updateStartVersion.textContent = `v${plan.fromVersion} → v${plan.version}`;
  if (!job) {
    updateStartJob.textContent = 'Starting update';
    updateStartStatus.textContent = 'Waiting for the update controller…';
    updateStartHint.textContent = '';
    return;
  }
  updateStartJob.textContent = `Update ${job.id.slice(0, 8)}`;
  const active = updateJobIsActive(job);
  let title = 'Updating Inumio';
  let lead = 'Inumio is preparing the update. This page will be replaced by a short maintenance message while the application restarts.';
  let status = updateStageLabel(job.stage);
  let hint = 'Inumio may stop responding briefly. This page will return on its own.';
  let percent = updateStageProgress(job.stage);
  let tone: 'success' | 'warning' | 'error' | undefined;
  let error = '';
  let terminal = false;
  if (active) {
    if (job.state === 'queued') {
      status = 'Waiting for the update controller…';
      percent = 2;
      hint = 'The update starts as soon as the controller is ready.';
    }
  } else if (job.state === 'succeeded') {
    terminal = true;
    title = 'Update complete';
    lead = `Inumio is now running v${job.toVersion ?? plan?.version ?? 'the new version'}.`;
    status = 'The update completed successfully.';
    hint = 'Reload to use the new version.';
    percent = 100;
    tone = 'success';
  } else if (job.state === 'rolled_back') {
    terminal = true;
    title = 'Update rolled back';
    lead = `Inumio restored v${job.fromVersion ?? plan?.fromVersion ?? 'the previous version'} and is running the previous version.`;
    status = job.message ?? 'The update did not complete, and the previous version was restored.';
    hint = 'Reload to continue.';
    percent = 100;
    tone = 'warning';
    if (job.rollbackError) error = `Rollback: ${job.rollbackError}`;
  } else if (job.state === 'interrupted') {
    terminal = true;
    title = 'Update interrupted';
    lead = 'The update controller stopped while the update was running. Inumio needs an operator to inspect the installation.';
    status = job.message ?? 'The update was interrupted.';
    hint = 'Reload to inspect the current state.';
    tone = 'error';
    error = job.message ?? 'The update controller interrupted the job.';
    percent = updateStageProgress(job.stage);
  } else {
    terminal = true;
    title = job.recoveryRequired ? 'Update needs attention' : 'Update did not complete';
    lead = job.recoveryRequired
      ? 'The update failed and the installation needs operator recovery before another update can start.'
      : 'The update stopped before it could finish.';
    status = job.message ?? 'The update did not complete.';
    hint = 'Reload to inspect the current state.';
    tone = 'error';
    error = job.message ?? 'The update did not complete.';
    percent = updateStageProgress(job.stage);
    if (job.rollbackError) error += ` Rollback: ${job.rollbackError}`;
  }
  updateStartTitle.textContent = title;
  updateStartLead.textContent = lead;
  updateStartStatus.textContent = status;
  updateStartHint.textContent = hint;
  updateStartError.hidden = !error;
  updateStartError.textContent = error;
  updateSetProgress(updateStartProgress, updateStartBar, percent, tone);
  const running = active;
  updateWizardClose.disabled = running;
  updateStartClose.hidden = !terminal;
  updateStartReload.hidden = !terminal;
}

function scheduleUpdateJobPoll(delay = 900): void {
  if (updateWizardPollTimer !== undefined) {
    window.clearTimeout(updateWizardPollTimer);
    updateWizardPollTimer = undefined;
  }
  if (
    !updateWizardOpen ||
    updateWizardStep !== 'start' ||
    !updateWizardJob ||
    !updateJobIsActive(updateWizardJob)
  ) {
    return;
  }
  updateWizardPollTimer = window.setTimeout(() => {
    updateWizardPollTimer = undefined;
    void pollUpdateJob();
  }, delay);
}

async function pollUpdateJob(): Promise<void> {
  const jobId = updateWizardJob?.id;
  if (!jobId || !updateWizardOpen) return;
  try {
    const { job } = await api<{ job: UpdateJobView }>(
      `/api/admin/updates/controller/jobs/${encodeURIComponent(jobId)}`,
    );
    if (!updateWizardOpen) return;
    updateWizardJob = job;
    renderUpdateStart();
    scheduleUpdateJobPoll();
  } catch (error) {
    if (!updateWizardOpen) return;
    if (error instanceof ApiError && error.status === 401) {
      closeUpdateWizard(true);
      showLogin();
      return;
    }
    if (error instanceof ApiError && error.status === 404) {
      updateStartStatus.textContent = 'The update job could not be found.';
      updateStartHint.textContent = 'Reload to inspect the current state.';
      return;
    }
    if (error instanceof ApiError && error.status === 503 && error.code === 'updating') {
      updateStartStatus.textContent = 'Inumio is in maintenance while it updates.';
      updateStartHint.textContent = 'The page will return on its own when Inumio is ready.';
      scheduleUpdateJobPoll(1_200);
      return;
    }
    updateStartStatus.textContent = 'Waiting for Inumio to return…';
    updateStartHint.textContent = 'The application is restarting. This page will reconnect.';
    scheduleUpdateJobPoll(1_500);
  }
}

function updateWizardFocusables(): HTMLElement[] {
  return [
    ...updateWizard.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => element.getClientRects().length > 0);
}

function updateWizardTrapTab(event: KeyboardEvent): void {
  if (!updateWizardOpen || event.key !== 'Tab') return;
  const elements = updateWizardFocusables();
  if (elements.length === 0) return;
  const first = elements[0]!;
  const last = elements[elements.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey) {
    if (!active || !updateWizard.contains(active) || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus();
  }
}

function rollbackSourceFrom(id: string): UpdateJobView | undefined {
  return state.adminUpdateControl?.status?.jobs.find((job) => job.id === id);
}

function openRollbackModal(
  job: UpdateJobView,
  mode: 'restore' | 'reinstate' = 'restore',
  preparation?: { preparationId: string; manifestSha256: string },
): void {
  if (!job.fromVersion || !job.toVersion) return;
  rollbackSourceJob = job;
  rollbackMode = mode;
  rollbackPreparation = preparation;
  rollbackJob = undefined;
  rollbackBusy = false;
  if (rollbackPollTimer !== undefined) {
    window.clearTimeout(rollbackPollTimer);
    rollbackPollTimer = undefined;
  }
  rollbackModalClose.disabled = false;
  const reinstating = mode === 'reinstate';
  rollbackTitle.textContent = reinstating ? 'Reinstate safety copy?' : 'Restore previous version?';
  rollbackFrom.textContent = `v${job.toVersion}`;
  rollbackTo.textContent = `v${job.fromVersion}`;
  rollbackWarningText.textContent = reinstating
    ? `This restores the safety copy saved before the rollback that completed at ${updateWhen(job.updatedAt)}. Messages, files and settings changed since that copy will not be present. Inumio saves the current version and data as a safety copy before it replaces anything.`
    : `This restores the data snapshot saved before the update that completed at ${updateWhen(job.updatedAt)}. Messages, files and settings changed since then will not be present. Inumio saves the current version and data as a safety copy before it replaces anything.`;
  if (preparation) {
    rollbackWarningText.textContent += ` Release v${job.fromVersion} has been verified and will be installed before the restore.`;
  }
  rollbackConfirm.hidden = false;
  rollbackProgress.hidden = true;
  rollbackError.hidden = true;
  rollbackPassword.value = '';
  rollbackSubmit.disabled = false;
  rollbackSubmit.textContent = reinstating ? 'Reinstate safety copy' : 'Restore previous version';
  rollbackProgressLead.textContent = reinstating
    ? 'Inumio is reinstating the safety copy. This page will be replaced by the maintenance page while it restarts.'
    : 'Inumio is restoring the previous version. This page will be replaced by the maintenance page while it restarts.';
  rollbackProgressVersion.textContent = '';
  rollbackProgressJob.textContent = '';
  rollbackStatus.textContent = '';
  rollbackHint.textContent = '';
  rollbackProgressError.hidden = true;
  rollbackProgressBar.classList.remove('is-verifying', 'is-success', 'is-warning', 'is-error');
  rollbackProgressFill.style.width = '0%';
  rollbackProgressBar.setAttribute('aria-valuenow', '0');
  rollbackCloseProgress.hidden = true;
  rollbackReload.hidden = true;
  openModal(rollbackModal);
  rollbackTitle.focus();
}

async function startRollback(): Promise<void> {
  const source = rollbackSourceJob;
  if (!source || rollbackBusy) return;
  if (!rollbackPassword.value) {
    rollbackError.textContent = 'Enter your current password to restore the previous version.';
    rollbackError.hidden = false;
    rollbackPassword.focus();
    return;
  }
  rollbackBusy = true;
  rollbackSubmit.disabled = true;
  rollbackSubmit.textContent = 'Restoring…';
  rollbackModalClose.disabled = true;
  rollbackError.hidden = true;
  try {
    const { job } = await api<{ job: UpdateJobView }>('/api/admin/updates/rollbacks', {
      method: 'POST',
      body: JSON.stringify({
        snapshotJobId: source.id,
        currentPassword: rollbackPassword.value,
        ...(rollbackPreparation
          ? {
              preparationId: rollbackPreparation.preparationId,
              expectedManifestSha256: rollbackPreparation.manifestSha256,
            }
          : {}),
      }),
    });
    rollbackJob = job;
    rollbackPreparation = undefined;
    rollbackBusy = false;
    rollbackPassword.value = '';
    rollbackConfirm.hidden = true;
    rollbackProgress.hidden = false;
    renderRollbackProgress();
    scheduleRollbackPoll(500);
  } catch (error) {
    rollbackBusy = false;
    rollbackSubmit.disabled = false;
    rollbackSubmit.textContent = rollbackMode === 'reinstate' ? 'Reinstate safety copy' : 'Restore previous version';
    rollbackModalClose.disabled = false;
    if (error instanceof ApiError && error.status === 401) {
      rollbackJob = undefined;
      closeModal(rollbackModal);
      showLogin();
      return;
    }
    rollbackError.textContent = error instanceof Error ? error.message : 'The restore could not be started.';
    rollbackError.hidden = false;
    if (error instanceof ApiError && error.status === 403) {
      rollbackPassword.value = '';
      rollbackPassword.focus();
    }
  }
}

function renderRollbackProgress(): void {
  const job = rollbackJob;
  const source = rollbackSourceJob;
  if (!job) return;
  const active = updateJobIsActive(job);
  const reinstating = rollbackMode === 'reinstate';
  const fromVersion = job.fromVersion ?? source?.toVersion;
  const toVersion = job.toVersion ?? source?.fromVersion;
  rollbackProgressVersion.textContent = fromVersion && toVersion ? `v${fromVersion} → v${toVersion}` : '';
  rollbackProgressJob.textContent = `${reinstating ? 'Reinstate' : 'Restore'} ${job.id.slice(0, 8)}`;
  let title = reinstating ? 'Reinstating safety copy' : 'Restoring previous version';
  let lead = 'Inumio is following the restore plan. This page will be replaced by a short maintenance message while the application restarts.';
  let status = updateStageLabel(job.stage);
  let hint = 'No need to keep this page open. Inumio will return on its own.';
  let percent = updateStageProgress(job.stage);
  let tone: 'success' | 'warning' | 'error' | undefined;
  let error = '';
  let terminal = false;
  if (active) {
    if (job.state === 'queued') {
      status = 'Waiting for the update controller…';
      percent = 2;
      hint = 'The restore starts as soon as the controller is ready.';
    }
  } else if (job.state === 'succeeded') {
    terminal = true;
    title = reinstating ? 'Reinstate complete' : 'Restore complete';
    lead = `Inumio is now running v${toVersion ?? 'the previous version'}.`;
    status = reinstating ? 'The safety copy and its data are restored.' : 'The previous version and its data are restored.';
    hint = 'A safety copy of the replaced version and data was kept. Reload to use the restored version.';
    percent = 100;
    tone = 'success';
  } else if (job.state === 'interrupted') {
    terminal = true;
    title = reinstating ? 'Reinstate interrupted' : 'Restore interrupted';
    lead = reinstating
      ? 'The update controller stopped while reinstating. Inumio needs an operator to inspect the installation.'
      : 'The restore controller stopped while restoring. Inumio needs an operator to inspect the installation.';
    status = job.message ?? 'The restore was interrupted.';
    hint = 'Reload to inspect the current state.';
    tone = 'error';
    error = job.message ?? 'The restore was interrupted.';
    percent = updateStageProgress(job.stage);
  } else {
    terminal = true;
    title = job.recoveryRequired
      ? (reinstating ? 'Reinstate needs attention' : 'Restore needs attention')
      : (reinstating ? 'Reinstate did not complete' : 'Restore did not complete');
    lead = job.recoveryRequired
      ? 'The restore failed and the installation needs operator recovery before another operation can start.'
      : 'The restore stopped before it could finish. Read the message below.';
    status = job.message ?? 'The restore did not complete.';
    hint = 'Reload to inspect the current state.';
    tone = 'error';
    error = job.message ?? 'The restore did not complete.';
    percent = updateStageProgress(job.stage);
    if (job.rollbackError) error += ` Recovery: ${job.rollbackError}`;
  }
  rollbackTitle.textContent = title;
  rollbackProgressLead.textContent = lead;
  rollbackStatus.textContent = status;
  rollbackHint.textContent = hint;
  rollbackProgressError.hidden = !error;
  rollbackProgressError.textContent = error;
  updateSetProgress(rollbackProgressBar, rollbackProgressFill, percent, tone);
  rollbackModalClose.disabled = active;
  rollbackCloseProgress.hidden = !terminal;
  rollbackReload.hidden = !terminal;
}

function scheduleRollbackPoll(delay = 800): void {
  if (rollbackPollTimer !== undefined) {
    window.clearTimeout(rollbackPollTimer);
    rollbackPollTimer = undefined;
  }
  if (
    rollbackModal.hidden ||
    !rollbackJob ||
    !updateJobIsActive(rollbackJob)
  ) {
    return;
  }
  rollbackPollTimer = window.setTimeout(() => {
    rollbackPollTimer = undefined;
    void pollRollbackJob();
  }, delay);
}

async function pollRollbackJob(): Promise<void> {
  const jobId = rollbackJob?.id;
  if (!jobId || rollbackModal.hidden) return;
  try {
    const { job } = await api<{ job: UpdateJobView }>(
      `/api/admin/updates/controller/jobs/${encodeURIComponent(jobId)}`,
    );
    if (rollbackModal.hidden) return;
    rollbackJob = job;
    renderRollbackProgress();
    scheduleRollbackPoll();
  } catch (error) {
    if (rollbackModal.hidden) return;
    if (error instanceof ApiError && error.status === 401) {
      rollbackJob = undefined;
      rollbackBusy = false;
      closeModal(rollbackModal);
      showLogin();
      return;
    }
    if (error instanceof ApiError && error.status === 404) {
      rollbackStatus.textContent = 'The restore job could not be found.';
      rollbackHint.textContent = 'Reload to inspect the current state.';
      return;
    }
    if (error instanceof ApiError && error.status === 503 && error.code === 'updating') {
      rollbackStatus.textContent = 'Inumio is in maintenance while it restores.';
      rollbackHint.textContent = 'The page will return on its own when Inumio is ready.';
      scheduleRollbackPoll(1_200);
      return;
    }
    rollbackStatus.textContent = 'Waiting for Inumio to return…';
    rollbackHint.textContent = 'The application is restarting. This page will reconnect.';
    scheduleRollbackPoll(1_500);
  }
}

adminUpdateHistory.addEventListener('click', () => void openUpdateHistory());
updateHistoryClose.addEventListener('click', () => closeModal(updateHistoryModal));
adminUpdateRollback.addEventListener('click', () => {
  const id = adminUpdateRollback.dataset.snapshotJobId;
  const job = id ? rollbackSourceFrom(id) : undefined;
  if (!job) return;
  if (job.fromReleaseAvailable === false) openRestoreAcquisitionWizard(job, 'restore');
  else openRollbackModal(job, 'restore');
});
adminUpdateReinstate.addEventListener('click', () => {
  const id = adminUpdateReinstate.dataset.snapshotJobId;
  const job = id ? rollbackSourceFrom(id) : undefined;
  if (!job) return;
  if (job.fromReleaseAvailable === false) openRestoreAcquisitionWizard(job, 'reinstate');
  else openRollbackModal(job, 'reinstate');
});
rollbackSubmit.addEventListener('click', () => void startRollback());
rollbackPassword.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void startRollback();
  }
});
rollbackCancel.addEventListener('click', () => {
  rollbackPreparation = undefined;
  closeModal(rollbackModal);
});
rollbackCloseProgress.addEventListener('click', () => {
  rollbackPreparation = undefined;
  closeModal(rollbackModal);
});
rollbackModalClose.addEventListener('click', () => {
  rollbackPreparation = undefined;
});
rollbackReload.addEventListener('click', () => window.location.reload());

adminUpdateOpen.addEventListener('click', openUpdateWizard);
updateWizardClose.addEventListener('click', () => closeUpdateWizard());
updateChooseCancel.addEventListener('click', () => closeUpdateWizard());
updateFile.addEventListener('change', () => {
  const file = updateFile.files?.[0];
  selectUpdateFile(file);
});
updateFileRemove.addEventListener('click', () => selectUpdateFile(undefined));
for (const eventName of ['dragenter', 'dragover'] as const) {
  updateDropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    updateDropzone.classList.add('is-dragging');
  });
}
updateDropzone.addEventListener('dragleave', () => {
  updateDropzone.classList.remove('is-dragging');
});
updateDropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  updateDropzone.classList.remove('is-dragging');
  selectUpdateFile(event.dataTransfer?.files?.[0]);
});
updateChooseContinue.addEventListener('click', startUpdateUpload);
updateFeedDownload.addEventListener('click', startUpdateFeedDownload);
updateUploadCancel.addEventListener('click', () => cancelUpdateUpload(true));
updateUploadRetry.addEventListener('click', () => {
  if (updateWizardSource === 'feed') {
    if (updateWizardRestoreJob) void continueRestoreFeedDownload();
    else void continueUpdateFeedDownload();
  }
  else void continueUpdateUpload(true);
});
updateUploadOther.addEventListener('click', () => cancelUpdateUpload(false));
updateReviewBack.addEventListener('click', () => cancelUpdateUpload(false));
updateStartSubmit.addEventListener('click', () => void startUpdateJob());
updatePassword.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void startUpdateJob();
  }
});
updateStartClose.addEventListener('click', () => closeUpdateWizard());
updateStartReload.addEventListener('click', () => window.location.reload());
document.addEventListener('keydown', updateWizardTrapTab);

function switchAdminTab(tab: 'rooms' | 'users' | 'ai' | 'image-playground' | 'chat' | 'emoji' | 'server'): void {
  adminRoomsSection.hidden = tab !== 'rooms';
  adminUsersSection.hidden = tab !== 'users';
  adminAiSection.hidden = tab !== 'ai';
  adminImagePlaygroundSection.hidden = tab !== 'image-playground';
  adminChatSection.hidden = tab !== 'chat';
  adminEmojiSection.hidden = tab !== 'emoji';
  adminServerSection.hidden = tab !== 'server';
  for (const button of document.querySelectorAll<HTMLButtonElement>('.admin-tab')) {
    button.classList.toggle('active', button.dataset.adminTab === tab);
  }
  if (tab === 'ai' && !state.adminAi) void loadAdminAi();
  if (tab === 'image-playground' && !state.adminImagePlayground) {
    void loadAdminImagePlayground();
  }
  if (tab === 'image-playground') void loadAdminCommunityGallery();
  if (tab === 'chat' && !state.adminChatMedia) void loadAdminChatMedia();
  if (tab === 'chat') void loadAdminTimezone();
  if (tab === 'chat') void loadAdminReadReceipts();
  if (tab === 'chat') void loadAdminMarkdown();
  if (tab === 'emoji') void loadAdminEmoji();
  if (tab === 'server') {
    void loadServerInfo();
    void loadAdminUpdates();
  }
}

function renderAdminTimezone(): void {
  const payload = state.adminTimezone;
  if (!payload) return;
  chatTimezone.replaceChildren();
  for (const zone of payload.zones) {
    const option = document.createElement('option');
    option.value = zone;
    option.textContent = zone;
    chatTimezone.append(option);
  }
  if (!payload.zones.includes(payload.timezone)) {
    const current = document.createElement('option');
    current.value = payload.timezone;
    current.textContent = `${payload.timezone} (not in list)`;
    chatTimezone.append(current);
  }
  chatTimezone.value = payload.timezone;
  chatTimezoneNote.textContent = `Workspace timezone: ${payload.timezone}. The AI agent's clock and quiet hours use it, and Admin → AI shows it as AI_Timezone.`;
}

async function loadAdminTimezone(): Promise<void> {
  try {
    state.adminTimezone = await api<WorkspaceTimezone>('/api/admin/timezone');
    renderAdminTimezone();
  } catch (error) {
    handleApiError(error, 'could not load the workspace timezone');
  }
}

async function saveAdminTimezone(): Promise<void> {
  try {
    const response = await api<WorkspaceTimezone>('/api/admin/timezone', {
      method: 'PATCH',
      body: JSON.stringify({ timezone: chatTimezone.value }),
    });
    state.adminTimezone = response;
    renderAdminTimezone();
    // The AI page mirrors the workspace timezone, so reload it next time it opens.
    state.adminAi = undefined;
    showToast('Workspace timezone saved.');
  } catch (error) {
    handleApiError(error, 'could not save the workspace timezone');
  }
}

async function loadAdminChatMedia(): Promise<void> {
  try {
    state.adminChatMedia = await api<{ settings: ChatMediaSettings; maxUploadBytes: number }>('/api/admin/chat/media');
    const settings = state.adminChatMedia.settings;
    chatAllowImages.checked = settings.allowImages;
    chatAllowVideo.checked = settings.allowVideo;
    chatAllowText.checked = settings.allowText;
    chatOptimizeImages.checked = settings.optimizeImages;
    chatMaxUpload.value = String(settings.maxUploadBytes / (1024 * 1024));
    chatMaxEmbed.value = String(settings.maxEmbedBytes / (1024 * 1024));
    setChatMediaNote(
      chatMediaUploadNote(settings, state.adminChatMedia.maxUploadBytes),
    );
  } catch (error) {
    handleApiError(error, 'could not load chat media settings');
  }
}

function chatMediaUploadNote(settings: ChatMediaSettings, maxUploadCeilingBytes: number): string {
  const inline =
    settings.maxEmbedBytes === 0
      ? 'Inline embeds are disabled.'
      : `Images and video up to ${formatBytes(settings.maxEmbedBytes)} render inline; larger files remain downloadable cards.`;
  return (
    `Files up to ${formatBytes(settings.maxUploadBytes)} can be uploaded. ${inline}` +
    ` Server upload ceiling: ${formatBytes(maxUploadCeilingBytes)}.`
  );
}

function setChatMediaNote(message: string, error = false): void {
  chatMediaNote.textContent = message;
  chatMediaNote.classList.toggle('error', error);
}

async function saveAdminChatMedia(): Promise<void> {
  const ceiling = state.adminChatMedia?.maxUploadBytes ?? 100 * 1024 * 1024;
  const uploadRaw = chatMaxUpload.value.trim();
  const uploadMegabytes = uploadRaw === '' ? Number.NaN : Number(uploadRaw);
  const maxUploadBytes = Math.round(uploadMegabytes * 1024 * 1024);
  if (
    !Number.isFinite(uploadMegabytes) ||
    uploadMegabytes < 0 ||
    maxUploadBytes > ceiling
  ) {
    setChatMediaNote(
      `Enter a Max upload size from 0 to ${formatBytes(ceiling)}. Enter 0 to refuse uploads.`,
      true,
    );
    chatMaxUpload.focus();
    return;
  }
  const raw = chatMaxEmbed.value.trim();
  const megabytes = raw === '' ? Number.NaN : Number(raw);
  if (!Number.isFinite(megabytes) || megabytes < 0 || megabytes > 100) {
    setChatMediaNote(
      'Enter a Max embed size from 0 to 100 MB. Clear the field only by typing a value; enter 0 to disable inline embeds.',
      true,
    );
    chatMaxEmbed.focus();
    return;
  }
  const maxEmbedBytes = Math.round(megabytes * 1024 * 1024);
  if (maxEmbedBytes > maxUploadBytes) {
    setChatMediaNote('Max embed size cannot exceed Max upload size.', true);
    chatMaxEmbed.focus();
    return;
  }
  try {
    const response = await api<{ settings: ChatMediaSettings; maxUploadBytes: number }>('/api/admin/chat/media', {
      method: 'PATCH',
      body: JSON.stringify({
        allowImages: chatAllowImages.checked,
        allowVideo: chatAllowVideo.checked,
        allowText: chatAllowText.checked,
        optimizeImages: chatOptimizeImages.checked,
        maxEmbedBytes,
        maxUploadBytes,
      }),
    });
    state.adminChatMedia = response;
    state.media = response.settings;
    const accepts: string[] = [];
    if (state.media.allowImages) accepts.push('image/*');
    if (state.media.allowVideo) accepts.push('video/*');
    if (state.media.allowText) accepts.push('text/*', '.txt', '.md', '.json', '.csv', '.log', '.xml', '.yaml', '.yml');
    composerFile.accept = accepts.join(',');
    setChatMediaNote(chatMediaUploadNote(response.settings, response.maxUploadBytes), false);
    showToast(
      response.settings.maxEmbedBytes === 0
        ? 'Chat media settings saved. Inline embeds are disabled.'
        : 'Chat media settings saved.',
    );
  } catch (error) {
    handleApiError(error, 'could not save chat media settings');
  }
}

async function loadAdminReadReceipts(): Promise<void> {
  try {
    const response = await api<{ detailed: boolean }>('/api/admin/chat/read-receipts');
    state.adminDetailedReadReceipts = response.detailed;
    chatDetailedReadReceipts.checked = response.detailed;
    chatReadReceiptsNote.textContent = response.detailed
      ? 'Detailed Read Receipts are on: message menus show Info and the Read by list.'
      : 'Detailed Read Receipts are off: Info and the Read by list are hidden; stored receipts are kept.';
  } catch (error) {
    handleApiError(error, 'could not load read receipt settings');
  }
}

async function saveAdminReadReceipts(): Promise<void> {
  try {
    const detailed = chatDetailedReadReceipts.checked;
    const response = await api<{ detailed: boolean }>('/api/admin/chat/read-receipts', {
      method: 'PATCH',
      body: JSON.stringify({ detailed }),
    });
    state.adminDetailedReadReceipts = response.detailed;
    applyDetailedReadReceipts(response.detailed);
    chatReadReceiptsNote.textContent = response.detailed
      ? 'Detailed Read Receipts are on: message menus show Info and the Read by list.'
      : 'Detailed Read Receipts are off: Info and the Read by list are hidden; stored receipts are kept.';
    showToast('Read receipt settings saved.');
  } catch (error) {
    handleApiError(error, 'could not save read receipt settings');
  }
}

function renderChatMarkdownNote(enabled: boolean): void {
  chatMarkdownNote.textContent = enabled
    ? 'Markdown is on: headings, emphasis, lists, tables, code and safe links render in messages from people and the assistant.'
    : 'Markdown is off: messages show their literal text. Bare web addresses still become links.';
}

async function loadAdminMarkdown(): Promise<void> {
  try {
    const response = await api<{ enabled: boolean }>('/api/admin/chat/markdown');
    state.adminMarkdownEnabled = response.enabled;
    chatMarkdownEnabled.checked = response.enabled;
    renderChatMarkdownNote(response.enabled);
  } catch (error) {
    handleApiError(error, 'could not load markdown settings');
  }
}

async function saveAdminMarkdown(): Promise<void> {
  try {
    const enabled = chatMarkdownEnabled.checked;
    const response = await api<{ enabled: boolean }>('/api/admin/chat/markdown', {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    state.adminMarkdownEnabled = response.enabled;
    applyMarkdownEnabled(response.enabled);
    renderChatMarkdownNote(response.enabled);
    showToast('Markdown settings saved.');
  } catch (error) {
    handleApiError(error, 'could not save markdown settings');
  }
}

/* --------------------------------------------------------- admin custom emoji */

let adminEmojiSelectedFile: File | undefined;
let adminEmojiPreviewUrl: string | undefined;

function setAdminEmojiStatus(message: string, error = false): void {
  adminEmojiStatus.textContent = message;
  adminEmojiStatus.classList.toggle('error', error);
}

function renderAdminEmojiPreview(): void {
  adminEmojiPreview.replaceChildren();
  const previewUrl = safeRenderUrl(adminEmojiPreviewUrl);
  if (adminEmojiSelectedFile && previewUrl) {
    const image = document.createElement('img');
    image.className = 'emoji';
    image.src = previewUrl;
    image.alt = 'Selected emoji preview';
    adminEmojiPreview.append(image);
    return;
  }
  const editing = state.adminEditingEmoji;
  const editingUrl = safeRenderUrl(editing?.url);
  if (editing && editingUrl) {
    const image = document.createElement('img');
    image.className = 'emoji';
    image.src = editingUrl;
    image.alt = `:${editing.name}:`;
    adminEmojiPreview.append(image);
    return;
  }
  adminEmojiPreview.append(h('span', 'admin-emoji-preview-empty', 'No image yet'));
}

function clearAdminEmojiPreview(): void {
  if (adminEmojiPreviewUrl) {
    URL.revokeObjectURL(adminEmojiPreviewUrl);
    adminEmojiPreviewUrl = undefined;
  }
}

function resetAdminEmojiEditor(): void {
  clearAdminEmojiPreview();
  adminEmojiSelectedFile = undefined;
  state.adminEditingEmoji = undefined;
  adminEmojiEditor.hidden = true;
  adminEmojiName.value = '';
  adminEmojiAliases.value = '';
  adminEmojiFile.value = '';
  adminEmojiSave.disabled = false;
  adminEmojiSave.textContent = 'Save emoji';
  setAdminEmojiStatus('');
  renderAdminEmojiPreview();
}

function openAdminEmojiEditor(emoji?: CustomEmoji): void {
  resetAdminEmojiEditor();
  state.adminEditingEmoji = emoji;
  adminEmojiEditor.hidden = false;
  adminEmojiName.value = emoji?.name ?? '';
  adminEmojiAliases.value = emoji?.aliases.join(', ') ?? '';
  adminEmojiSave.textContent = emoji ? 'Save changes' : 'Add emoji';
  renderAdminEmojiPreview();
  setAdminEmojiStatus('');
  adminEmojiName.focus();
}

function previewAdminEmojiFile(file: File): void {
  clearAdminEmojiPreview();
  adminEmojiSelectedFile = file;
  adminEmojiPreviewUrl = URL.createObjectURL(file);
  renderAdminEmojiPreview();
  setAdminEmojiStatus(`${file.name} selected (${formatBytes(file.size)}).`);
}

async function uploadEmojiImage(
  route: string,
  file: File,
  headers: Record<string, string> = {},
): Promise<{ emoji: CustomEmoji }> {
  const response = await fetch(route, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { ...headers, 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const payload = (await response.json().catch(() => ({}))) as {
    emoji?: CustomEmoji;
    error?: string;
  };
  if (!response.ok || !payload.emoji) {
    throw new ApiError(response.status, payload.error ?? `request failed (${response.status})`);
  }
  return { emoji: payload.emoji };
}

function renderAdminEmoji(): void {
  adminEmojiList.replaceChildren();
  const needle = state.adminEmojiFilter.trim().toLowerCase();
  const emojis = state.adminEmojis.filter((emoji) => {
    if (!needle) return true;
    return (
      emoji.name.includes(needle) ||
      emoji.aliases.some((alias) => alias.includes(needle))
    );
  });
  if (emojis.length === 0) {
    adminEmojiList.append(
      h(
        'div',
        'empty-room',
        state.adminEmojis.length === 0
          ? 'No custom emojis yet. Add one and anyone can type its shortcode.'
          : 'No custom emoji matches that search.',
      ),
    );
  }
  for (const emoji of emojis) {
    const row = h('div', 'admin-row admin-emoji-row');
    const preview = h('div', 'admin-emoji-row-preview');
    const entry = state.emojiIndex.get(emoji.name);
    if (entry) {
      preview.append(makeEmojiElement(entry));
    } else {
      const image = document.createElement('img');
      image.className = 'emoji';
      image.src = safeRenderUrl(emoji.url) ?? '';
      image.alt = `:${emoji.name}:`;
      preview.append(image);
    }
    const main = h('div', 'admin-row-main admin-emoji-row-main');
    const title = h('div', 'admin-row-title', `:${emoji.name}:`);
    if (emoji.animated) title.append(h('span', 'admin-user-flag', 'animated'));
    if (emoji.standardConflicts && emoji.standardConflicts.length > 0) {
      const conflict = h(
        'span',
        'admin-user-flag warn',
        `shadows standard ${emoji.standardConflicts.map((name) => `:${name}:`).join(' ')}`,
      );
      title.append(conflict);
    }
    main.append(title);
    const meta = h('div', 'admin-row-meta');
    meta.textContent =
      `${emoji.aliases.length > 0 ? `aliases ${emoji.aliases.map((alias) => `:${alias}:`).join(' ')} · ` : ''}` +
      `${emoji.width ?? '?'} × ${emoji.height ?? '?'} · ${formatBytes(emoji.size)} · ${emoji.mime.replace('image/', '').toUpperCase()}`;
    main.append(meta);
    const actions = h('div', 'admin-row-actions');
    const edit = h('button', 'admin-action', 'Edit');
    edit.type = 'button';
    edit.addEventListener('click', () => openAdminEmojiEditor(emoji));
    const remove = h('button', 'admin-action danger', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', () => void deleteAdminEmoji(emoji));
    actions.append(edit, remove);
    row.append(preview, main, actions);
    adminEmojiList.append(row);
  }
  const limits = state.emojiLimits;
  adminEmojiFoot.textContent = limits
    ? `${state.adminEmojis.length} custom emoji · up to ${formatBytes(limits.maxBytes)} each, ${limits.maxDimension} px per side, ${limits.maxAliases} aliases.`
    : `${state.adminEmojis.length} custom emoji.`;
}

async function loadAdminEmoji(): Promise<void> {
  try {
    const [payload, display] = await Promise.all([
      api<{
        emojis: CustomEmoji[];
        limits: { maxBytes: number; maxDimension: number; maxAliases: number };
        count: number;
      }>('/api/admin/emoji'),
      api<{
        display: EmojiDisplaySize;
        presets: EmojiSizePresetDefinition[];
        limits: { min: number; max: number };
      }>('/api/admin/chat/emoji'),
    ]);
    state.adminEmojis = payload.emojis;
    state.customEmojis = payload.emojis;
    state.emojiLimits = payload.limits;
    state.emojiDisplayPresets = display.presets;
    state.emojiDisplayLimits = display.limits;
    applyEmojiDisplay(display.display);
    setEmojiSizeStatus('');
    setCustomEmojiSizeStatus('');
    setPickerCustomEmojiSizeStatus('');
    rebuildEmojiIndex();
    renderAdminEmoji();
    renderEmojiSizeSection();
  } catch (error) {
    handleApiError(error, 'could not load custom emojis');
  }
}

async function saveAdminEmoji(): Promise<void> {
  const editing = state.adminEditingEmoji;
  const name = normalizeEmojiName(adminEmojiName.value);
  const aliases = splitAliasInput(adminEmojiAliases.value).map(normalizeEmojiName);
  if (!name) {
    setAdminEmojiStatus('A name is required.', true);
    adminEmojiName.focus();
    return;
  }
  if (aliases.includes(name)) {
    setAdminEmojiStatus('An alias cannot be the same as the name.', true);
    return;
  }
  if (!editing && !adminEmojiSelectedFile) {
    setAdminEmojiStatus('Choose an image for the new emoji.', true);
    return;
  }
  adminEmojiSave.disabled = true;
  setAdminEmojiStatus('Saving…');
  try {
    if (editing) {
      await api(`/api/admin/emoji/${encodeURIComponent(editing.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, aliases }),
      });
      if (adminEmojiSelectedFile) {
        await uploadEmojiImage(
          `/api/admin/emoji/${encodeURIComponent(editing.id)}/image`,
          adminEmojiSelectedFile,
        );
      }
    } else {
      await uploadEmojiImage('/api/admin/emoji', adminEmojiSelectedFile!, {
        'X-Inumio-Emoji-Name': name,
        'X-Inumio-Emoji-Aliases': aliases.join(','),
      });
    }
    resetAdminEmojiEditor();
    showToast(editing ? 'Custom emoji saved.' : 'Custom emoji added.');
    await loadAdminEmoji();
  } catch (error) {
    setAdminEmojiStatus(
      error instanceof Error ? error.message : 'The custom emoji could not be saved.',
      true,
    );
  } finally {
    adminEmojiSave.disabled = false;
  }
}

async function deleteAdminEmoji(emoji: CustomEmoji): Promise<void> {
  if (!window.confirm(`Delete :${emoji.name}:? Messages that use it will show the text.`)) return;
  try {
    await api(`/api/admin/emoji/${encodeURIComponent(emoji.id)}`, { method: 'DELETE' });
    if (state.adminEditingEmoji?.id === emoji.id) resetAdminEmojiEditor();
    showToast('Custom emoji deleted.');
    await loadAdminEmoji();
  } catch (error) {
    handleApiError(error, 'could not delete the custom emoji');
  }
}

function applyEmojiChange(payload: { emoji?: CustomEmoji; emojiId?: string }): void {
  let list = [...state.customEmojis];
  if (payload.emoji) {
    const index = list.findIndex((emoji) => emoji.id === payload.emoji?.id);
    if (index >= 0) list[index] = payload.emoji;
    else list.push(payload.emoji);
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else if (payload.emojiId) {
    list = list.filter((emoji) => emoji.id !== payload.emojiId);
    if (state.adminEditingEmoji?.id === payload.emojiId) resetAdminEmojiEditor();
  }
  state.customEmojis = list;
  state.adminEmojis = list;
  rebuildEmojiIndex();
  if (!adminEmojiSection.hidden) renderAdminEmoji();
  if (state.room) rerenderPreservingScroll();
}

let restartPending = false;

function restartFailed(error: unknown): void {
  restartPending = false;
  adminRestartButton.disabled = false;
  adminRestartButton.textContent = 'Restart server';
  adminRestartNote.textContent =
    error instanceof Error ? error.message : 'the restart did not complete';
  handleApiError(error, 'could not restart the server');
}

/** Poll until a different process (new instanceId) answers; the old listener may still reply briefly. */
async function waitForNewServer(previousId: string | undefined, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await new Promise((resolve) => setTimeout(resolve, 500));
  while (Date.now() < deadline) {
    try {
      const response = await fetch('/api/admin/health', { cache: 'no-store', credentials: 'same-origin' });
      if (response.ok) {
        const payload = (await response.json()) as { instanceId?: string };
        if (payload.instanceId && payload.instanceId !== previousId) return;
      }
    } catch {
      // The listener is still closed.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('the server did not come back in time');
}

/** Reload the room list and current room in place, so a restart does not need a page reload. */
async function refreshAfterRestart(): Promise<void> {
  try {
    await loadRooms();
    if (state.room) {
      const current = state.rooms.find((room) => room.id === state.room?.id) ?? state.rooms[0];
      if (current) await selectRoom(current, false);
    }
    await loadServerInfo();
    showToast('Server restarted.');
  } catch (error) {
    handleApiError(error, 'the server restarted, but this page could not refresh');
  } finally {
    restartPending = false;
    adminRestartButton.disabled = false;
    adminRestartButton.textContent = 'Restart server';
    adminRestartNote.textContent = 'Server is back.';
  }
}

async function restartServer(): Promise<void> {
  if (state.user?.role !== 'admin' || restartPending) return;
  if (
    !window.confirm(
      'Restart the Inumio server? Everyone stays signed in and open tabs reconnect when it is back.',
    )
  ) {
    return;
  }
  restartPending = true;
  adminRestartButton.disabled = true;
  adminRestartButton.textContent = 'Restarting…';
  adminRestartNote.textContent = 'Stopping the server…';

  let previousId: string | undefined;
  try {
    const health = await api<{ instanceId?: string }>('/api/admin/health');
    previousId = health.instanceId;
  } catch (error) {
    restartFailed(error);
    return;
  }

  try {
    const response = await api<{ instanceId?: string }>('/api/admin/restart', { method: 'POST' });
    previousId = response.instanceId ?? previousId;
    adminRestartNote.textContent = 'Waiting for the server to come back…';
    showToast('The server will restart in a few seconds.');
  } catch (error) {
    if (error instanceof ApiError) {
      restartFailed(error);
      return;
    }
    // The listener can close before the browser reads the 202; treat it as a restart.
    adminRestartNote.textContent = 'Waiting for the server to come back…';
  }

  try {
    await waitForNewServer(previousId);
  } catch (error) {
    restartFailed(error);
    return;
  }
  adminRestartNote.textContent = 'Server is back. Refreshing…';
  await refreshAfterRestart();
}

function setAdminImageStatus(message: string, error = false): void {
  adminImageStatus.textContent = message;
  adminImageStatus.classList.toggle('error', error);
}

function updateAdminImageCapabilityState(): void {
  const on = adminImageEnabled.checked;
  adminImageCapability.classList.toggle('is-on', on);
  adminImageState.classList.toggle('is-on', on);
  adminImageState.classList.toggle('is-off', !on);
  adminImageState.textContent = on ? 'On' : 'Off';
  adminImageState.title = on
    ? 'Image generation is switched on.'
    : 'Image generation is switched off.';
}

function updateAdminImageBadge(): void {
  const check = state.adminImageCheck;
  if (!check) {
    adminImageUrlBadge.className = 'ai-badge empty';
    adminImageUrlBadge.textContent = 'Not checked';
    adminImageUrlBadge.title = 'Check the connection to test this ComfyUI URL.';
    return;
  }
  const words: Record<ImageServiceCheck['verdict'], string> = {
    valid: 'Valid',
    invalid: 'Invalid',
    unknown: 'Unknown',
    empty: 'Empty',
  };
  adminImageUrlBadge.className = `ai-badge ${check.verdict}`;
  adminImageUrlBadge.textContent = words[check.verdict];
  adminImageUrlBadge.title = check.detail;
}

/* ------------------------------------------------- admin workflow editor */

/** What the server answers when asked what one checkpoint is. */
interface AdminCheckpointInspect {
  shape: CheckpointShape;
  recommended: RecommendedSettings;
  limits: ImageWorkflowLimits;
  resolutions: ImageResolutionPreset[];
  suggestedLabel: string;
}

/** The form's values as typed, so a rejected number is never quietly rewritten. */
interface WorkflowDraft {
  label: string;
  templateId: string;
  checkpoint: string;
  vae: string;
  width: string;
  height: string;
  steps: string;
  cfg: string;
  denoise: string;
  clipSkip: string;
  timeoutSeconds: string;
  samplerName: string;
  scheduler: string;
  negativePrompt: string;
}

/** What the last checkpoint read learned. Lost on reload, because it belongs to the form, not the save. */
let wfShape: CheckpointShape | null = null;
let wfRecommended: RecommendedSettings | null = null;
let wfLimits: ImageWorkflowLimits | null = null;
let wfResolutions: ImageResolutionPreset[] | null = null;
let wfSuggestedLabel = '';
let wfDirty = false;
let wfBusy = false;
let wfTesting = false;
let wfErrors: string[] = [];
let wfCheckpointMatches: string[] = [];
let wfCheckpointActive = -1;
/** Only what the administrator has typed since the list opened. The saved name sitting in the box is not a filter. */
let wfCheckpointQuery = '';

const adminImageWorkflowFields: Array<HTMLInputElement | HTMLTextAreaElement> = [
  adminImageWorkflowName,
  adminImageCheckpoint,
  adminImageWidth,
  adminImageHeight,
  adminImageSteps,
  adminImageCfg,
  adminImageDenoise,
  adminImageClipSkip,
  adminImageTimeout,
  adminImageNegative,
];

function setAdminImageWorkflowStatus(message: string, error = false): void {
  adminImageWorkflowStatus.textContent = message;
  adminImageWorkflowStatus.classList.toggle('error', error);
}

function workflowEditorLimits(): ImageWorkflowLimits | null {
  return wfLimits ?? state.adminImagePlayground?.limits ?? null;
}

/** Put the current bounds on every box so a wrong value is caught before it is sent. */
function applyWorkflowBounds(): void {
  const limits = workflowEditorLimits();
  if (!limits) return;
  const ranges = state.adminImagePlayground?.resources?.ranges ?? {};
  setNumberBounds(adminImageWidth, limits.width.min, limits.width.max, 8);
  setNumberBounds(adminImageHeight, limits.height.min, limits.height.max, 8);
  setNumberBounds(adminImageSteps, limits.steps.min, limits.steps.max, ranges.steps?.step ?? 1);
  setNumberBounds(adminImageCfg, limits.cfg.min, limits.cfg.max, ranges.cfg?.step ?? 0.1);
  setNumberBounds(
    adminImageDenoise,
    limits.denoise.min,
    limits.denoise.max,
    ranges.denoise?.step ?? 0.01,
  );
  setNumberBounds(adminImageClipSkip, limits.clipSkip.min, limits.clipSkip.max, 1);
  setNumberBounds(adminImageTimeout, limits.timeoutSeconds.min, limits.timeoutSeconds.max, 1);
  adminImageNegative.maxLength = limits.negativePromptMax;
  syncNumberSlider(adminImageSteps, adminImageStepsRange);
  syncNumberSlider(adminImageCfg, adminImageCfgRange);
  syncNumberSlider(adminImageDenoise, adminImageDenoiseRange);
  adminImageSizeNote.textContent =
    `${limits.width.min}–${limits.width.max} wide by ${limits.height.min}–${limits.height.max} tall, ` +
    `in multiples of 8, and at most ${limits.maxPixels.toLocaleString()} pixels in all.`;
}

function renderWorkflowChips(): void {
  const presets = wfResolutions ?? state.adminImagePlayground?.options.resolutions ?? [];
  renderResolutionChips(adminImageResolutions, presets, adminImageWidth, adminImageHeight, () => {
    markWorkflowDirty();
    renderWorkflowChips();
  });
}

/** The form no longer matches what is saved. Test runs the saved values, so it must wait. */
function markWorkflowDirty(): void {
  wfDirty = true;
  updateAdminImageWorkflowActions();
}

function updateAdminImageWorkflowActions(): void {
  const blocked = !state.adminImagePlayground || wfBusy || wfTesting;
  adminImageRefreshModels.disabled = blocked;
  adminImageWorkflowSave.disabled = blocked || !wfDirty;
  adminImageTestButton.disabled = blocked || wfDirty;
  adminImageTestButton.title = wfDirty
    ? 'Save first: Test generation runs the saved configuration, not what is on screen.'
    : 'Run one generation with the saved configuration and store nothing.';
  adminImageShapeReread.disabled = blocked || adminImageCheckpoint.value.trim() === '';
  adminImageRecommendApply.disabled = blocked || !wfRecommended || wfShape?.supported === false;
}

function renderWorkflowShape(): void {
  const shape = wfShape;
  if (!shape) {
    adminImageShapeBadge.className = 'ai-badge empty';
    adminImageShapeBadge.textContent = 'Shape unknown';
    adminImageShapeBadge.title = 'Choose a checkpoint, or press Re-read shape, to learn its shape.';
    adminImageClipSkipHelp.textContent = 'SD 1.5 models are usually sampled with a clip skip of 2. SDXL models are usually left alone.';
    adminImageRecommend.hidden = true;
    return;
  }
  const family = WORKFLOW_FAMILY_LABELS[shape.family];
  if (shape.supported) {
    adminImageShapeBadge.className = `ai-badge ${shape.source === 'metadata' ? 'valid' : 'unknown'}`;
    adminImageShapeBadge.textContent = `${family} · ${shape.width} × ${shape.height}`;
  } else {
    adminImageShapeBadge.className = 'ai-badge invalid';
    adminImageShapeBadge.textContent = `${family} — no graph for this`;
  }
  adminImageShapeBadge.title =
    shape.source === 'metadata'
      ? 'Read out of the checkpoint file’s own metadata.'
      : shape.source === 'filename'
        ? 'Guessed from the file name; the metadata inside was not readable.'
        : 'This build could not tell what this checkpoint is.';
  adminImageClipSkipHelp.textContent =
    shape.family === 'sd15' || shape.family === 'sd2'
      ? `${family} models are usually sampled with a clip skip of 2.`
      : `${family} models are usually left alone, which is 0.`;
  renderWorkflowRecommend();
}

function renderWorkflowRecommend(): void {
  const recommended = wfRecommended;
  if (!recommended || !wfShape || !wfShape.supported) {
    adminImageRecommend.hidden = true;
    return;
  }
  adminImageRecommendText.textContent =
    `${WORKFLOW_FAMILY_LABELS[wfShape.family]} is normally sampled at ${recommended.width} × ${recommended.height}, ` +
    `${recommended.steps} steps, CFG ${recommended.cfg}, ${recommended.samplerName} with ${recommended.scheduler}, ` +
    `clip skip ${recommended.clipSkip}.`;
  adminImageRecommend.hidden = false;
}

/** Everything wrong with this configuration, said out loud instead of worked around. */
function renderWorkflowIssues(): void {
  const payload = state.adminImagePlayground;
  if (!payload) {
    adminImageWorkflowIssues.hidden = true;
    return;
  }
  const problems = new Set<string>(wfErrors);
  for (const issue of payload.issues) problems.add(issue);
  if (wfShape && !wfShape.supported) {
    problems.add(
      `${wfShape.name} reads as ${WORKFLOW_FAMILY_LABELS[wfShape.family]}, which this build has no graph for. ` +
        'Generating with it stops with an explanation. Choose an SDXL, SD 1.5 or SD 2.x checkpoint.',
    );
  }
  const notes = new Set<string>();
  for (const warning of wfShape?.warnings ?? []) notes.add(warning);
  for (const warning of wfRecommended?.warnings ?? []) notes.add(warning);
  if (!payload.resourcesStatus.ok) notes.add(payload.resourcesStatus.detail);
  const items = [...problems, ...notes];
  if (items.length === 0) {
    adminImageWorkflowIssues.hidden = true;
    return;
  }
  adminImageWorkflowIssues.hidden = false;
  adminImageWorkflowIssues.classList.toggle('is-info', problems.size === 0);
  const list = h('ul');
  for (const item of items) list.append(h('li', undefined, item));
  adminImageWorkflowIssues.replaceChildren(list);
}

function readWorkflowDraft(): WorkflowDraft {
  return {
    label: adminImageWorkflowName.value,
    templateId: adminImageGraph.value,
    checkpoint: adminImageCheckpoint.value,
    vae: adminImageVae.value,
    width: adminImageWidth.value,
    height: adminImageHeight.value,
    steps: adminImageSteps.value,
    cfg: adminImageCfg.value,
    denoise: adminImageDenoise.value,
    clipSkip: adminImageClipSkip.value,
    timeoutSeconds: adminImageTimeout.value,
    samplerName: adminImageSampler.value,
    scheduler: adminImageScheduler.value,
    negativePrompt: adminImageNegative.value,
  };
}

function writeWorkflowDraft(draft: WorkflowDraft): void {
  adminImageWorkflowName.value = draft.label;
  adminImageGraph.value = draft.templateId;
  adminImageCheckpoint.value = draft.checkpoint;
  adminImageVae.value = draft.vae;
  adminImageWidth.value = draft.width;
  adminImageHeight.value = draft.height;
  adminImageSteps.value = draft.steps;
  adminImageCfg.value = draft.cfg;
  adminImageDenoise.value = draft.denoise;
  adminImageClipSkip.value = draft.clipSkip;
  adminImageTimeout.value = draft.timeoutSeconds;
  adminImageSampler.value = draft.samplerName;
  adminImageScheduler.value = draft.scheduler;
  adminImageNegative.value = draft.negativePrompt;
  syncNumberSlider(adminImageSteps, adminImageStepsRange);
  syncNumberSlider(adminImageCfg, adminImageCfgRange);
  syncNumberSlider(adminImageDenoise, adminImageDenoiseRange);
}

function profileDraft(profile: ImageWorkflowProfile): WorkflowDraft {
  return {
    label: profile.label,
    templateId: profile.templateId,
    checkpoint: profile.checkpoint,
    vae: profile.vae,
    width: String(profile.width),
    height: String(profile.height),
    steps: String(profile.steps),
    cfg: String(profile.cfg),
    denoise: String(profile.denoise),
    clipSkip: String(profile.clipSkip),
    timeoutSeconds: String(profile.timeoutSeconds),
    samplerName: profile.samplerName,
    scheduler: profile.scheduler,
    negativePrompt: profile.negativePrompt,
  };
}

/** Draw the editor from the saved payload, keeping any edits the admin has already typed. */
function renderAdminImageWorkflow(): void {
  const payload = state.adminImagePlayground;
  if (!payload) {
    resetAdminImageWorkflowEditor();
    return;
  }
  const typed = wfDirty ? readWorkflowDraft() : null;
  wfShape = payload.shape;
  wfRecommended = payload.recommended;
  wfLimits = payload.limits;
  wfResolutions = null;
  wfSuggestedLabel = payload.profile.label;
  adminImageGraph.replaceChildren();
  for (const template of payload.templates) {
    const option = document.createElement('option');
    option.value = template.id;
    option.textContent = template.label;
    adminImageGraph.append(option);
  }
  fillWorkflowSelect(adminImageSampler, payload.options.samplers, payload.profile.samplerName);
  fillWorkflowSelect(adminImageScheduler, payload.options.schedulers, payload.profile.scheduler);
  fillWorkflowSelect(adminImageVae, payload.resources?.vaes ?? [], payload.profile.vae, {
    value: '',
    label: WORKFLOW_VAE_DEFAULT,
  });
  applyWorkflowBounds();
  writeWorkflowDraft(typed ?? profileDraft(payload.profile));
  renderWorkflowChips();
  renderWorkflowShape();
  renderWorkflowIssues();
  renderAdminWorkflowFacts();
  updateAdminImageWorkflowActions();
}

/** The parts of a generation this build fixes, shown so nobody hunts for a missing control. */
function renderAdminWorkflowFacts(): void {
  const payload = state.adminImagePlayground;
  adminImageWorkflow.replaceChildren();
  if (!payload) return;
  const workflow = payload.workflow;
  const graph = payload.templates.find((entry) => entry.id === workflow.templateId);
  const rows: Array<[string, string]> = [
    ['Graph', `${graph?.label ?? workflow.templateId} (${workflow.templateId})`],
    ['Seed range', `${workflow.seedMin}–${workflow.seedMax}`],
    ['Output', `${workflow.outputFormat}, kept until the gallery expires it`],
    [
      'Model list',
      payload.resources
        ? `${payload.resourcesStatus.detail} Read ${formatDateTime(payload.resources.fetchedAt)}.`
        : payload.resourcesStatus.detail,
    ],
  ];
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    adminImageWorkflow.append(term, detail);
  }
}

/** The checkpoint box is a combobox: it offers the server's own list and still accepts a typed name. */
function renderCheckpointOptions(open: boolean): void {
  const payload = state.adminImagePlayground;
  const list = payload?.resources?.checkpoints ?? [];
  const typed = adminImageCheckpoint.value.trim();
  const query = wfCheckpointQuery.trim().toLowerCase();
  wfCheckpointMatches = list
    .filter((name) => query === '' || name.toLowerCase().includes(query))
    .slice(0, 80);
  if (wfCheckpointActive >= wfCheckpointMatches.length) wfCheckpointActive = wfCheckpointMatches.length - 1;
  adminImageCheckpointMenu.replaceChildren();
  wfCheckpointMatches.forEach((name, index) => {
    const option = h('button', 'wf-combo-option');
    option.type = 'button';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', index === wfCheckpointActive ? 'true' : 'false');
    if (index === wfCheckpointActive) option.classList.add('is-active');
    if (name === typed) option.classList.add('is-current');
    const copy = h('span', 'wf-combo-copy');
    copy.append(h('span', 'wf-combo-name', name));
    if (name === typed) copy.append(h('span', 'wf-combo-meta', 'in use'));
    option.append(copy);
    option.addEventListener('mousedown', (event) => event.preventDefault());
    option.addEventListener('click', (event) => {
      event.stopPropagation();
      void chooseAdminCheckpoint(name);
    });
    adminImageCheckpointMenu.append(option);
  });
  if (open && wfCheckpointMatches.length === 0) {
    adminImageCheckpointMenu.append(
      h(
        'p',
        'wf-combo-empty',
        list.length === 0
          ? 'No checkpoints were read from this ComfyUI yet. Press Refresh models.'
          : `Nothing in models/checkpoints matches “${typed}”.`,
      ),
    );
  }
  adminImageCheckpointMenu.hidden = !open;
  adminImageCheckpoint.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** Opening the list shows every checkpoint this ComfyUI offers; only typing narrows it. */
function openCheckpointList(): void {
  wfCheckpointQuery = '';
  wfCheckpointActive = -1;
  renderCheckpointOptions(true);
}

function closeCheckpointList(): void {
  wfCheckpointQuery = '';
  wfCheckpointActive = -1;
  renderCheckpointOptions(false);
}

function moveCheckpointSelection(direction: number): void {
  if (wfCheckpointMatches.length === 0) return;
  const next = wfCheckpointActive + direction;
  wfCheckpointActive =
    next < 0 ? wfCheckpointMatches.length - 1 : next >= wfCheckpointMatches.length ? 0 : next;
  renderCheckpointOptions(true);
  const option = adminImageCheckpointMenu.children[wfCheckpointActive];
  if (option instanceof HTMLElement) option.scrollIntoView({ block: 'nearest' });
}

async function chooseAdminCheckpoint(name: string): Promise<void> {
  adminImageCheckpoint.value = name;
  closeCheckpointList();
  markWorkflowDirty();
  await inspectAdminCheckpoint(name);
}

/**
 * Ask the server what shape one checkpoint has. Nothing is written into the knobs here: the
 * admin reads the recommendation and decides, because quietly rewriting a working
 * configuration is the failure this screen exists to avoid.
 */
async function inspectAdminCheckpoint(name: string, refresh = false): Promise<void> {
  const checkpoint = name.trim();
  if (!checkpoint) {
    wfShape = null;
    wfRecommended = null;
    wfLimits = null;
    wfResolutions = null;
    adminImageCheckpointNote.textContent = '';
    renderWorkflowShape();
    applyWorkflowBounds();
    renderWorkflowChips();
    renderWorkflowIssues();
    updateAdminImageWorkflowActions();
    return;
  }
  wfBusy = true;
  updateAdminImageWorkflowActions();
  adminImageCheckpointNote.textContent = `Reading ${checkpoint}…`;
  try {
    const response = await api<AdminCheckpointInspect>('/api/admin/image-playground/inspect', {
      method: 'POST',
      body: JSON.stringify({ checkpoint, ...(refresh ? { refresh: true } : {}) }),
    });
    wfShape = response.shape;
    wfRecommended = response.recommended;
    wfLimits = response.limits;
    wfResolutions = response.resolutions;
    const typed = adminImageWorkflowName.value.trim();
    const saved = state.adminImagePlayground?.profile.label ?? '';
    if (typed === '' || typed === saved || typed === wfSuggestedLabel) {
      adminImageWorkflowName.value = response.suggestedLabel;
    }
    wfSuggestedLabel = response.suggestedLabel;
    adminImageCheckpointNote.textContent =
      response.shape.source === 'metadata'
        ? 'Shape read out of the checkpoint file’s own metadata.'
        : response.shape.source === 'filename'
          ? 'Shape guessed from the file name; the metadata inside was not readable.'
          : 'This build could not tell what this checkpoint is.';
    applyWorkflowBounds();
    renderWorkflowChips();
    renderWorkflowShape();
    renderWorkflowIssues();
    setAdminImageWorkflowStatus(
      response.shape.supported
        ? `${checkpoint} reads as ${WORKFLOW_FAMILY_LABELS[response.shape.family]} at ${response.shape.width} × ${response.shape.height}. Press Save workflow to make it live.`
        : `${checkpoint} reads as ${WORKFLOW_FAMILY_LABELS[response.shape.family]}, which this build cannot run.`,
      !response.shape.supported,
    );
  } catch (error) {
    wfShape = null;
    wfRecommended = null;
    adminImageCheckpointNote.textContent =
      'Shape unknown, so the bounds stay as they are. You can still save; generation will report the real reason.';
    renderWorkflowShape();
    renderWorkflowIssues();
    setAdminImageWorkflowStatus(
      error instanceof Error ? error.message : 'the checkpoint shape could not be read',
      true,
    );
  } finally {
    wfBusy = false;
    updateAdminImageWorkflowActions();
  }
}

function applyRecommendedWorkflowSettings(): void {
  const recommended = wfRecommended;
  if (!recommended) return;
  adminImageWidth.value = String(recommended.width);
  adminImageHeight.value = String(recommended.height);
  adminImageSteps.value = String(recommended.steps);
  adminImageCfg.value = String(recommended.cfg);
  adminImageClipSkip.value = String(recommended.clipSkip);
  adminImageNegative.value = recommended.negativePrompt;
  const options = state.adminImagePlayground?.options;
  if (options?.samplers.includes(recommended.samplerName)) {
    adminImageSampler.value = recommended.samplerName;
  }
  if (options?.schedulers.includes(recommended.scheduler)) {
    adminImageScheduler.value = recommended.scheduler;
  }
  syncNumberSlider(adminImageSteps, adminImageStepsRange);
  syncNumberSlider(adminImageCfg, adminImageCfgRange);
  renderWorkflowChips();
  renderWorkflowIssues();
  markWorkflowDirty();
  setAdminImageWorkflowStatus(
    'The recommended values are in the form. Press Save workflow to make them live.',
  );
}

function resetAdminNegativePrompt(): void {
  adminImageNegative.value = state.adminImagePlayground?.options.negativeDefault ?? '';
  markWorkflowDirty();
  setAdminImageWorkflowStatus('The usual negative prompt is back in the box. Press Save workflow to keep it.');
}

function clearWorkflowFieldErrors(): void {
  for (const field of adminImageWorkflowFields) field.classList.remove('wf-field-error');
}

/**
 * The checks the server will run, done here too so the offending box can be marked. The
 * server still has the last word; this only saves a round trip and points at the box.
 */
function validateWorkflowDraft(): string[] {
  const limits = workflowEditorLimits();
  if (!limits) return [];
  const errors: string[] = [];
  const marks: Array<[HTMLInputElement | HTMLTextAreaElement, string]> = [];
  const whole = (
    input: HTMLInputElement,
    field: string,
    bounds: { min: number; max: number },
    multiple = 1,
  ): void => {
    const raw = input.value.trim();
    if (raw === '' || !Number.isInteger(Number(raw))) {
      errors.push(`${field} must be a whole number`);
      marks.push([input, field]);
      return;
    }
    const value = Number(raw);
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      marks.push([input, field]);
      return;
    }
    if (multiple > 1 && value % multiple !== 0) {
      errors.push(`${field} must be a multiple of ${multiple}`);
      marks.push([input, field]);
    }
  };
  const decimal = (
    input: HTMLInputElement,
    field: string,
    bounds: { min: number; max: number },
  ): void => {
    const raw = input.value.trim();
    if (raw === '' || !Number.isFinite(Number(raw))) {
      errors.push(`${field} must be a number`);
      marks.push([input, field]);
      return;
    }
    const value = Number(raw);
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      marks.push([input, field]);
    }
  };
  if (adminImageWorkflowName.value.trim() === '') {
    errors.push('a name is required');
    marks.push([adminImageWorkflowName, 'label']);
  }
  if (adminImageCheckpoint.value.trim() === '') {
    errors.push('a checkpoint is required');
    marks.push([adminImageCheckpoint, 'checkpoint']);
  }
  whole(adminImageWidth, 'width', limits.width, 8);
  whole(adminImageHeight, 'height', limits.height, 8);
  const width = Number(adminImageWidth.value);
  const height = Number(adminImageHeight.value);
  if (Number.isInteger(width) && Number.isInteger(height) && width * height > limits.maxPixels) {
    errors.push(
      `${width} × ${height} is more pixels than this model can take (${limits.maxPixels.toLocaleString()} at most)`,
    );
    marks.push([adminImageWidth, 'width']);
  }
  whole(adminImageSteps, 'steps', limits.steps);
  decimal(adminImageCfg, 'cfg', limits.cfg);
  decimal(adminImageDenoise, 'denoise', limits.denoise);
  whole(adminImageClipSkip, 'clipSkip', limits.clipSkip);
  whole(adminImageTimeout, 'timeoutSeconds', limits.timeoutSeconds);
  if (adminImageNegative.value.length > limits.negativePromptMax) {
    errors.push(`negativePrompt must be ${limits.negativePromptMax} characters or fewer`);
    marks.push([adminImageNegative, 'negativePrompt']);
  }
  clearWorkflowFieldErrors();
  for (const [input] of marks) input.classList.add('wf-field-error');
  return errors;
}

async function saveAdminImageWorkflow(): Promise<void> {
  if (wfBusy || wfTesting) return;
  const local = validateWorkflowDraft();
  if (local.length > 0) {
    wfErrors = local;
    renderWorkflowIssues();
    setAdminImageWorkflowStatus(local[0] ?? 'the form needs fixing', true);
    return;
  }
  const draft = readWorkflowDraft();
  wfBusy = true;
  wfErrors = [];
  clearWorkflowFieldErrors();
  updateAdminImageWorkflowActions();
  setAdminImageWorkflowStatus('Saving the workflow…');
  try {
    const response = await api<ImagePlaygroundAdminPayload & { warnings?: string[] }>(
      '/api/admin/image-playground/workflow',
      {
        method: 'PATCH',
        body: JSON.stringify({
          label: draft.label,
          templateId: draft.templateId,
          checkpoint: draft.checkpoint,
          vae: draft.vae,
          width: Number(draft.width),
          height: Number(draft.height),
          steps: Number(draft.steps),
          cfg: Number(draft.cfg),
          denoise: Number(draft.denoise),
          clipSkip: Number(draft.clipSkip),
          timeoutSeconds: Number(draft.timeoutSeconds),
          samplerName: draft.samplerName,
          scheduler: draft.scheduler,
          negativePrompt: draft.negativePrompt,
        }),
      },
    );
    state.adminImagePlayground = response;
    wfDirty = false;
    wfShape = response.shape;
    wfRecommended = response.recommended;
    wfLimits = response.limits;
    renderAdminImageWorkflow();
    const warnings = response.warnings ?? [];
    setAdminImageWorkflowStatus(
      warnings.length > 0
        ? `Saved. ${warnings[0] ?? ''} Read the list above before generating.`
        : 'Saved. Every generation now runs with these values.',
      warnings.length > 0,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      wfErrors = workflowErrorList(error.payload, error.message);
      renderWorkflowIssues();
      setAdminImageWorkflowStatus(wfErrors[0] ?? 'the server refused this workflow', true);
    } else {
      setAdminImageWorkflowStatus(
        error instanceof Error ? error.message : 'the workflow could not be saved',
        true,
      );
    }
    handleApiError(error, 'could not save the image workflow');
  } finally {
    wfBusy = false;
    updateAdminImageWorkflowActions();
  }
}

/**
 * The server refuses a workflow with every problem at once, joined into one sentence. Split
 * it back up so each one gets its own line, and fall back to the message when the body says
 * nothing more.
 */
function workflowErrorList(body: unknown, message: string): string[] {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.errors)) {
      const list = record.errors.filter((entry): entry is string => typeof entry === 'string');
      if (list.length > 0) return list;
    }
  }
  return message
    .split('; ')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

async function refreshAdminImageModels(): Promise<void> {
  if (wfBusy || wfTesting) return;
  wfBusy = true;
  updateAdminImageWorkflowActions();
  setAdminImageWorkflowStatus('Reading the models and samplers this ComfyUI offers…');
  try {
    const response = await api<ImagePlaygroundAdminPayload>('/api/admin/image-playground/resources', {
      method: 'POST',
      body: JSON.stringify({ refresh: true }),
    });
    state.adminImagePlayground = response;
    renderAdminImageWorkflow();
    const resources = response.resources;
    setAdminImageWorkflowStatus(
      resources
        ? `Read ${resources.checkpoints.length} checkpoint${resources.checkpoints.length === 1 ? '' : 's'}, ` +
            `${resources.samplers.length} samplers and ${resources.schedulers.length} schedulers.` +
            (resources.issues.length > 0 ? ` ${resources.issues[0] ?? ''}` : '')
        : 'This ComfyUI still will not say what it offers.',
      !response.resourcesStatus.ok,
    );
  } catch (error) {
    setAdminImageWorkflowStatus(
      error instanceof Error ? error.message : 'the model list could not be read',
      true,
    );
    handleApiError(error, 'could not read the model list');
  } finally {
    wfBusy = false;
    updateAdminImageWorkflowActions();
  }
}

/** One real generation through the saved configuration, with nothing stored. */
async function testAdminImageWorkflow(): Promise<void> {
  if (wfBusy || wfTesting || wfDirty) return;
  wfTesting = true;
  updateAdminImageWorkflowActions();
  adminImageTestButton.textContent = 'Testing…';
  setAdminImageWorkflowStatus('Generating a test image… this can take a minute.');
  try {
    const response = await api<{ test: ImageWorkflowTestResult }>(
      '/api/admin/image-playground/test',
      { method: 'POST', body: JSON.stringify({}) },
    );
    const test = response.test;
    const seconds = (test.ms / 1000).toFixed(1);
    setAdminImageWorkflowStatus(
      test.ok
        ? `${test.detail} (${seconds}s${test.width && test.height ? `, ${test.width} × ${test.height}` : ''})`
        : `${test.detail} (${seconds}s)`,
      !test.ok,
    );
  } catch (error) {
    setAdminImageWorkflowStatus(
      error instanceof Error ? error.message : 'the test generation could not run',
      true,
    );
    handleApiError(error, 'the test generation could not run');
  } finally {
    wfTesting = false;
    adminImageTestButton.textContent = 'Test generation';
    updateAdminImageWorkflowActions();
  }
}

/** Drop everything the editor learned, so a signed-out admin never sees another installation. */
function resetAdminImageWorkflowEditor(): void {
  wfShape = null;
  wfRecommended = null;
  wfLimits = null;
  wfResolutions = null;
  wfSuggestedLabel = '';
  wfDirty = false;
  wfBusy = false;
  wfTesting = false;
  wfErrors = [];
  wfCheckpointMatches = [];
  wfCheckpointActive = -1;
  wfCheckpointQuery = '';
  adminImageWorkflow.replaceChildren();
  adminImageWorkflowName.value = '';
  adminImageCheckpoint.value = '';
  adminImageCheckpointNote.textContent = '';
  adminImageNegative.value = '';
  adminImageResolutions.replaceChildren();
  adminImageGraph.replaceChildren();
  adminImageSampler.replaceChildren();
  adminImageScheduler.replaceChildren();
  adminImageVae.replaceChildren();
  adminImageCheckpointMenu.replaceChildren();
  adminImageCheckpointMenu.hidden = true;
  adminImageRecommend.hidden = true;
  adminImageWorkflowIssues.hidden = true;
  adminImageWorkflowStatus.textContent = '';
  adminImageShapeBadge.className = 'ai-badge empty';
  adminImageShapeBadge.textContent = 'Shape unknown';
  adminImageTestButton.textContent = 'Test generation';
  clearWorkflowFieldErrors();
  updateAdminImageWorkflowActions();
}

function renderAdminImagePlayground(): void {
  const payload = state.adminImagePlayground;
  if (!payload) return;
  adminImageEnabled.checked = payload.settings.enabled;
  adminImageUrl.value = payload.settings.comfyUrl;
  adminImageGalleryMax.max = String(payload.galleryMaxLimit);
  adminImageGalleryMax.value = String(payload.settings.galleryMax);
  updateAdminImageCapabilityState();
  updateAdminImageBadge();
  renderAdminImageWorkflow();
}

async function loadAdminImagePlayground(): Promise<void> {
  try {
    const payload = await api<ImagePlaygroundAdminPayload>('/api/admin/image-playground');
    state.adminImagePlayground = payload;
    state.adminImageCheck = undefined;
    renderAdminImagePlayground();
  } catch (error) {
    setAdminImageStatus(
      error instanceof Error ? error.message : 'could not load image-playground settings',
      true,
    );
    handleApiError(error, 'could not load the Image Playground settings');
  }
}

async function checkAdminImageService(): Promise<void> {
  adminImageCheckButton.disabled = true;
  adminImageCheckButton.textContent = 'Checking…';
  state.adminImageCheck = {
    verdict: 'unknown',
    detail: 'The ComfyUI connection is being checked.',
    ms: 0,
  };
  updateAdminImageBadge();
  setAdminImageStatus('Checking the ComfyUI connection…');
  try {
    const response = await api<{ check: ImageServiceCheck }>(
      '/api/admin/image-playground/check',
      {
        method: 'POST',
        body: JSON.stringify({ comfyUrl: adminImageUrl.value.trim() }),
      },
    );
    state.adminImageCheck = response.check;
    updateAdminImageBadge();
    setAdminImageStatus(
      response.check.detail,
      response.check.verdict === 'invalid' || response.check.verdict === 'empty',
    );
  } catch (error) {
    setAdminImageStatus(
      error instanceof Error ? error.message : 'could not check the connection',
      true,
    );
    handleApiError(error, 'could not check the ComfyUI connection');
  } finally {
    adminImageCheckButton.disabled = false;
    adminImageCheckButton.textContent = 'Check connection';
  }
}

async function saveAdminImagePlayground(): Promise<void> {
  const payload = state.adminImagePlayground;
  if (!payload) return;
  const rawMax = adminImageGalleryMax.value.trim();
  if (rawMax === '' || !/^\d+$/.test(rawMax)) {
    setAdminImageStatus(
      `Gallery limit must be a whole number from 0 to ${payload.galleryMaxLimit}.`,
      true,
    );
    adminImageGalleryMax.focus();
    return;
  }
  const max = Number(rawMax);
  if (!Number.isSafeInteger(max) || max < 0 || max > payload.galleryMaxLimit) {
    setAdminImageStatus(
      `Gallery limit must be a whole number from 0 to ${payload.galleryMaxLimit}.`,
      true,
    );
    adminImageGalleryMax.focus();
    return;
  }
  adminImageSave.disabled = true;
  setAdminImageStatus('Saving image settings…');
  try {
    const response = await api<ImagePlaygroundAdminPayload>('/api/admin/image-playground', {
      method: 'PATCH',
      body: JSON.stringify({
        enabled: adminImageEnabled.checked,
        comfyUrl: adminImageUrl.value.trim(),
        galleryMax: max,
      }),
    });
    state.adminImagePlayground = response;
    state.adminImageCheck = undefined;
    renderAdminImagePlayground();
    setAdminImageStatus(
      response.unavailableReason === 'not-configured'
        ? 'Saved. Generation stays unavailable until a ComfyUI URL is set.'
        : response.unavailableReason === 'disabled'
          ? 'Saved. Image generation is off; the private galleries remain available.'
          : 'Image settings saved.',
    );
    showToast('Image settings saved.');
  } catch (error) {
    setAdminImageStatus(
      error instanceof Error ? error.message : 'could not save image settings',
      true,
    );
    handleApiError(error, 'could not save image settings');
  } finally {
    adminImageSave.disabled = false;
  }
}

async function loadAdminAi(): Promise<void> {
  try {
    const [settings, models] = await Promise.all([
      api<AiSettingsPayload>('/api/admin/ai/settings'),
      api<AdminModelState>('/api/admin/ai/models'),
    ]);
    state.adminAi = settings;
    state.adminModels = models;
    renderAdminAi();
  } catch (error) {
    handleApiError(error, 'could not load AI settings');
  }
}

function aiValues(): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const element of adminAiSettings.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-ai-id]')) {
    if (element.disabled) continue;
    const id = element.dataset.aiId;
    if (!id) continue;
    if (element instanceof HTMLInputElement && element.type === 'checkbox') values[id] = element.checked;
    else if (element instanceof HTMLInputElement && element.type === 'number') values[id] = Number(element.value);
    else values[id] = element.value;
  }
  return values;
}

function renderAiBadge(id: string): void {
  const badge = adminAiSettings.querySelector<HTMLElement>(`[data-ai-badge="${id}"]`);
  if (!badge) return;
  const check = state.adminAiChecks[id];
  if (!check) {
    badge.className = 'ai-badge checking';
    badge.textContent = '… Checking';
    badge.title = 'The field is being checked.';
    badge.setAttribute('aria-label', 'Checking');
    return;
  }
  badge.className = `ai-badge ${check.verdict}`;
  badge.textContent = `${AI_BADGE_GLYPHS[check.verdict]} ${AI_BADGE_WORDS[check.verdict]}`;
  badge.title = `${check.detail}\n\n${AI_BADGE_MEANING[check.verdict]}`;
  badge.setAttribute('aria-label', `${AI_BADGE_WORDS[check.verdict]} — ${check.detail}`);
}

async function checkAiField(id: string): Promise<FieldCheck> {
  const values = aiValues();
  state.adminAiChecks[id] = { verdict: 'unknown', detail: 'The field is being checked.', ms: 0 };
  renderAiBadge(id);
  let check: FieldCheck;
  try {
    const result = await api<{ check: FieldCheck }>('/api/admin/ai/validate', {
      method: 'POST',
      body: JSON.stringify({
        field: id,
        value:
          id === 'AI_Model'
            ? state.adminModels?.selection || state.adminModels?.effectiveModel || 'default'
            : typeof values[id] === 'string'
              ? values[id]
              : '',
        baseUrl: values.AI_Base_URL,
        apiKey: values.AI_API_Key,
      }),
    });
    check = result.check;
  } catch (error) {
    check = {
      verdict: 'unknown',
      detail: error instanceof Error ? error.message : 'the check could not run',
      ms: 0,
    };
  }
  state.adminAiChecks[id] = check;
  renderAiBadge(id);
  return check;
}

function scheduleAiCheck(id: string): void {
  const previous = state.adminAiTimers[id];
  if (previous) window.clearTimeout(previous);
  state.adminAiChecks[id] = { verdict: 'unknown', detail: 'The field is being checked.', ms: 0 };
  renderAiBadge(id);
  state.adminAiTimers[id] = window.setTimeout(() => {
    delete state.adminAiTimers[id];
    void checkAiField(id);
  }, 650);
}

function makeAiControl(setting: AiSettingDef, payload: AiSettingsPayload): HTMLElement {
  if (setting.id === 'AI_Model' && state.adminModels) {
    const models = state.adminModels;
    const select = document.createElement('select');
    const fallback = document.createElement('option');
    fallback.value = '__default__';
    fallback.textContent = `Environment default — ${models.configuredModel || 'not set'}${
      models.effectiveModel && models.effectiveModel !== models.configuredModel
        ? ` → ${models.effectiveModel}`
        : ''
    }`;
    select.append(fallback);
    for (const id of models.models) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = id === models.engineModel ? `${id} (loaded)` : id;
      select.append(option);
    }
    if (models.selection && !models.models.includes(models.selection)) {
      const stale = document.createElement('option');
      stale.value = models.selection;
      stale.textContent = `${models.selection} (no longer advertised)`;
      select.append(stale);
    }
    select.value = models.selection || '__default__';
    select.dataset.aiId = setting.id;
    select.addEventListener('change', () => void chooseAiModel(select.value));
    return select;
  }
  if (setting.id === 'AI_API_Key') {
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'new-password';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.dataset.aiId = setting.id;
    const source = payload.secretSources?.[setting.id] ?? 'none';
    input.placeholder =
      source === 'stored'
        ? 'Saved key is set — paste a new key to replace'
        : source === 'env'
          ? 'Environment key in use — save a key to override'
          : 'Paste the engine API key';
    return input;
  }
  if (setting.id === 'AI_Search_API_Key') {
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.dataset.aiId = setting.id;
    const source = payload.secretSources?.[setting.id] ?? 'none';
    input.placeholder =
      source === 'env'
        ? 'Env key set — save a fallback key'
        : source === 'stored'
          ? 'Saved key is set — paste a new key to replace'
          : 'Paste your search provider key';
    return input;
  }
  if (setting.secret) {
    const input = document.createElement('input');
    input.type = 'text';
    input.disabled = true;
    input.className = 'ai-secret';
    input.dataset.aiId = setting.id;
    input.value = payload.secrets[setting.id] ? 'configured in state/ai.env' : 'not set';
    return input;
  }
  const value = payload.values[setting.id] ?? setting.defaultValue;
  if (setting.type === 'boolean') {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = value === true || value === 'true';
    input.dataset.aiId = setting.id;
    return input;
  }
  if (setting.type === 'select') {
    const select = document.createElement('select');
    const choices = setting.values ?? [];
    const current = String(value ?? '');
    for (const option of choices) {
      const element = document.createElement('option');
      element.value = option;
      element.textContent = option;
      if (option === current) element.selected = true;
      select.append(element);
    }
    if (current && !choices.includes(current)) {
      const stale = document.createElement('option');
      stale.value = current;
      stale.textContent = `${current} (not in list)`;
      select.append(stale);
    }
    select.value = current;
    select.dataset.aiId = setting.id;
    return select;
  }
  const input = document.createElement('input');
  input.type = setting.type === 'number' ? 'number' : 'text';
  input.value = String(value ?? '');
  if (setting.type === 'number') input.step = '1';
  input.dataset.aiId = setting.id;
  return input;
}

function aiCapabilityIcon(paths: ReadonlyArray<string>): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * Read the readiness of both capability switches from the form as it stands now.
 * This uses the same evaluator as the server, with the environment URL as the
 * fallback when the saved override is empty.
 */
function currentAiCapabilityStates(): Record<string, AiCapabilityState> | undefined {
  const payload = state.adminAi;
  if (!payload) return undefined;
  const baseInput = adminAiSettings.querySelector<HTMLInputElement>('[data-ai-id="AI_Base_URL"]');
  const keyInput = adminAiSettings.querySelector<HTMLInputElement>(
    '[data-ai-id="AI_Search_API_Key"]',
  );
  const aiControl = adminAiSettings.querySelector<HTMLInputElement>('[data-ai-id="AI_Enabled"]');
  const searchControl = adminAiSettings.querySelector<HTMLInputElement>(
    '[data-ai-id="AI_Web_Search_Enabled"]',
  );
  return evaluateAiCapabilities({
    engineBaseUrl: baseInput?.value.trim() || payload.environment?.engineBaseUrl || '',
    searchKeyConfigured:
      (keyInput?.value.trim().length ?? 0) > 0 || payload.secrets?.AI_Search_API_Key === true,
    aiSwitchRequested: aiControl?.checked === true,
    searchSwitchRequested: searchControl?.checked === true,
  });
}

/** Repaint both cards from the current form without re-rendering the settings page. */
function refreshAiCapabilityUi(): void {
  const states = currentAiCapabilityStates();
  if (!states) return;
  for (const meta of AI_CAPABILITIES) {
    const state = states[meta.id];
    const card = adminAiSettings.querySelector<HTMLElement>(
      `[data-ai-capability="${meta.id}"]`,
    );
    if (!state || !card) continue;
    const control = card.querySelector<HTMLInputElement>(`[data-ai-id="${meta.id}"]`);
    const checked = control?.checked === true;
    const on = checked && state.ready;
    card.classList.toggle('is-on', on);
    card.classList.toggle('needs-setup', !state.ready);

    const badge = card.querySelector<HTMLElement>('[data-ai-capability-state]');
    if (badge) {
      badge.classList.remove('is-on', 'is-off', 'is-setup');
      badge.textContent = !state.ready ? 'Needs setup' : on ? 'On' : 'Off';
      badge.classList.add(!state.ready ? 'is-setup' : on ? 'is-on' : 'is-off');
      badge.title = !state.ready
        ? 'This capability cannot be turned on until its configuration is fixed.'
        : on
          ? 'This capability is switched on and its prerequisites are configured.'
          : 'This capability is switched off.';
    }

    const toggle = card.querySelector<HTMLElement>('.ai-capability-switch');
    if (toggle) {
      toggle.title = state.ready
        ? `Toggle ${meta.title}`
        : `Cannot turn on ${meta.title} yet: ${state.issues[0]?.message ?? 'configuration is incomplete'}`;
    }

    const gate = card.querySelector<HTMLElement>('[data-ai-capability-gate]');
    const gateText = card.querySelector<HTMLElement>('[data-ai-capability-gate-text]');
    const fix = card.querySelector<HTMLButtonElement>('[data-ai-capability-fix]');
    if (gate && gateText && fix) {
      gate.hidden = state.ready;
      if (!state.ready) {
        gateText.textContent = state.issues.map((issue) => issue.message).join(' ');
        fix.dataset.aiCapabilityFix = state.issues[0]?.field ?? meta.id;
      }
    }
  }
}

function nudgeAiCapability(id: AiCapabilityId, state: AiCapabilityState): void {
  const card = adminAiSettings.querySelector<HTMLElement>(
    `[data-ai-capability="${id}"]`,
  );
  if (!card) return;
  card.classList.add('is-nudged');
  window.setTimeout(() => card.classList.remove('is-nudged'), 700);
  card.querySelector<HTMLElement>('[data-ai-capability-gate]')?.scrollIntoView({
    block: 'nearest',
    behavior: 'smooth',
  });
  const fix = state.issues[0]?.message;
  showToast(`${state.label} cannot be turned on yet.${fix ? ` ${fix}` : ''}`);
}

/** Open the section that contains the field the nudge points at and focus it. */
function focusAiCapabilityFix(field: string): void {
  const target =
    adminAiSettings.querySelector<HTMLElement>(`[data-ai-id="${field}"]`) ??
    adminAiSettings.querySelector<HTMLElement>(`[data-ai-capability="${field}"]`);
  if (!target) return;
  const section = target.closest<HTMLDetailsElement>('details.ai-section');
  if (section) section.open = true;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.focus({ preventScroll: true });
}

function makeAiField(setting: AiSettingDef, payload: AiSettingsPayload): HTMLElement {
  const field = h('div', 'ai-field');
  const label = document.createElement('label');
  label.textContent =
    setting.id === 'AI_Model' ||
    setting.id === 'AI_API_Key' ||
    setting.id === 'AI_Search_API_Key'
      ? setting.id
      : setting.secret
        ? `${setting.id} (env only)`
        : setting.id;
  if (AI_BADGE_FIELDS.has(setting.id)) {
    const badge = document.createElement('span');
    badge.dataset.aiBadge = setting.id;
    badge.className = 'ai-badge checking';
    badge.textContent = '… Checking';
    label.append(' ', badge);
  }
  const secretSource = payload.secretSources?.[setting.id] ?? 'none';
  const helpText =
    setting.id === 'AI_API_Key'
      ? 'Bearer token for the engine. Typing a key checks it against /v1/models and shows the badge; Save AI settings stores it on the server, write-only. A saved key wins over state/ai.env; remove it to fall back to the environment.'
      : setting.id === 'AI_Search_API_Key'
        ? secretSource === 'env'
          ? 'AI_SEARCH_KEY is set in the environment and wins. A key saved here is the fallback.'
          : secretSource === 'stored'
            ? 'A key is saved on the server. Paste a new one to replace it, or remove it below.'
            : 'Paste the search provider key. It is saved on the server and never returned by the API.'
        : setting.description;
  const help = h('p', 'ai-help', helpText);
  const control = makeAiControl(setting, payload);
  if (AI_BADGE_FIELDS.has(setting.id) && (!setting.secret || setting.id === 'AI_API_Key')) {
    control.addEventListener('input', () => scheduleAiCheck(setting.id));
    control.addEventListener('change', () => scheduleAiCheck(setting.id));
  }
  field.append(label, help, control);
  if (
    (setting.id === 'AI_API_Key' || setting.id === 'AI_Search_API_Key') &&
    payload.secretStored?.[setting.id]
  ) {
    const clear = h('button', 'admin-action secondary', 'Remove saved key');
    clear.type = 'button';
    clear.addEventListener('click', () => void clearAiSecret(setting.id));
    field.append(clear);
  }
  return field;
}

function makeAiCapabilityField(
  setting: AiSettingDef,
  meta: (typeof AI_CAPABILITIES)[number],
  payload: AiSettingsPayload,
): HTMLElement {
  const card = h('article', 'ai-field ai-capability-card');
  card.dataset.aiCapability = setting.id;
  const head = h('div', 'ai-capability-head');
  const icon = h('span', 'ai-capability-icon');
  icon.append(aiCapabilityIcon(meta.paths));
  const copy = h('div', 'ai-capability-copy');
  const titleRow = h('div', 'ai-capability-title-row');
  titleRow.append(h('h4', 'ai-capability-title', meta.title));
  const badge = h('span', 'ai-capability-state');
  badge.dataset.aiCapabilityState = setting.id;
  titleRow.append(badge);
  copy.append(titleRow, h('p', 'ai-capability-help', meta.help));
  head.append(icon, copy);

  const control = makeAiControl(setting, payload) as HTMLInputElement;
  control.setAttribute('aria-label', `${meta.title} — ${meta.note}`);
  control.setAttribute('aria-describedby', `ai-capability-gate-${setting.id}`);

  const gate = h('div', 'ai-capability-gate');
  gate.dataset.aiCapabilityGate = setting.id;
  gate.id = `ai-capability-gate-${setting.id}`;
  gate.hidden = true;
  gate.setAttribute('role', 'status');
  const gateText = h('span', 'ai-capability-gate-text');
  gateText.dataset.aiCapabilityGateText = setting.id;
  const fix = h('button', 'ai-capability-fix', 'Fix configuration');
  fix.type = 'button';
  fix.dataset.aiCapabilityFix = setting.id;
  gate.append(gateText, fix);

  const foot = h('div', 'ai-capability-foot');
  foot.append(h('span', 'ai-capability-note', meta.note));
  const toggle = h('label', 'ai-capability-switch');
  toggle.title = `Toggle ${meta.title}`;
  const track = h('span', 'ai-capability-track');
  track.append(h('span', 'ai-capability-thumb'));
  toggle.append(control, track);
  foot.append(toggle);

  card.append(head, gate, foot);
  return card;
}

function renderAdminAi(): void {
  const payload = state.adminAi;
  if (!payload) return;
  const ready = payload.agentReady === true;
  adminAiWizardState.textContent = ready ? 'Configured' : 'Recommended';
  adminAiWizardState.classList.toggle('is-configured', ready);
  adminAiWizardHelp.textContent =
    ready && payload.agent
      ? `${payload.agent.displayName} (@${payload.agent.username}) is on with vision. Reopen the wizard to change the connection, model or name.`
      : 'Connect an engine, choose a model, name the agent and enable vision in five guided steps.';

  // Keep an expanded section open across the re-render after a save. The first render
  // has nothing open, so every advanced section still starts collapsed.
  const openSections = new Set(
    [...adminAiSettings.querySelectorAll<HTMLDetailsElement>('details.ai-section[open]')]
      .map((details) => details.dataset.aiSection)
      .filter((section): section is string => Boolean(section)),
  );
  adminAiSettings.replaceChildren();

  const settingsById = new Map(payload.settings.map((setting) => [setting.id, setting]));
  const capabilityIds = new Set(AI_CAPABILITIES.map((capability) => capability.id));

  const capabilities = h('section', 'ai-capabilities');
  capabilities.setAttribute('aria-label', 'AI capabilities');
  const capabilityHead = h('div', 'ai-capabilities-head');
  capabilityHead.append(h('span', 'ai-capabilities-eyebrow', 'Capabilities'));
  const capabilityGrid = h('div', 'ai-capability-grid');
  for (const meta of AI_CAPABILITIES) {
    const setting = settingsById.get(meta.id);
    if (setting) capabilityGrid.append(makeAiCapabilityField(setting, meta, payload));
  }
  capabilities.append(capabilityHead, capabilityGrid);
  adminAiSettings.append(capabilities);

  const advanced = h('section', 'ai-advanced');
  const groups = h('div', 'ai-advanced-list');
  let advancedSettingCount = 0;
  let advancedGroupCount = 0;
  for (const section of payload.sections) {
    const sectionSettings = payload.settings.filter(
      (entry) => entry.section === section && !capabilityIds.has(entry.id),
    );
    if (sectionSettings.length === 0) continue;
    const details = document.createElement('details');
    details.className = 'ai-section';
    details.dataset.aiSection = section;
    details.open = openSections.has(section);
    const summary = h('summary', 'ai-section-summary');
    summary.append(h('span', 'ai-section-title', section));
    summary.append(
      h(
        'span',
        'ai-section-count',
        `${sectionSettings.length} setting${sectionSettings.length === 1 ? '' : 's'}`,
      ),
    );
    const chevron = aiCapabilityIcon(['m6 9 6 6 6-6']);
    chevron.classList.add('ai-section-chevron');
    summary.append(chevron);
    const body = h('div', 'ai-section-body');
    for (const setting of sectionSettings) body.append(makeAiField(setting, payload));
    details.append(summary, body);
    groups.append(details);
    advancedSettingCount += sectionSettings.length;
    advancedGroupCount += 1;
  }
  if (advancedSettingCount > 0) {
    const advancedHead = h('div', 'ai-advanced-head');
    advancedHead.append(
      h('h4', 'ai-advanced-title', 'Advanced settings'),
      h(
        'span',
        'ai-advanced-note',
        `${advancedSettingCount} settings in ${advancedGroupCount} groups`,
      ),
    );
    advanced.append(advancedHead, groups);
    adminAiSettings.append(advanced);
  }

  refreshAiCapabilityUi();
  for (const id of AI_BADGE_FIELDS) renderAiBadge(id);
  for (const id of AI_BADGE_FIELDS) void checkAiField(id);
}

async function chooseAiModel(value: string): Promise<void> {
  try {
    state.adminModels = await api<AdminModelState>('/api/admin/ai/models', {
      method: 'POST',
      body: JSON.stringify({ model: value === '__default__' ? '' : value }),
    });
    showToast(
      state.adminModels.selection
        ? `Model set to ${state.adminModels.selection}. It applies to the next reply.`
        : 'Environment default restored.',
    );
    await checkAiField('AI_Model');
  } catch (error) {
    handleApiError(error, 'could not change the model');
  }
}

async function clearAiSecret(id: string): Promise<void> {
  const what = id === 'AI_API_Key' ? 'engine API key' : 'search key';
  if (
    !window.confirm(
      `Remove the saved ${what}? A key set in state/ai.env, if any, is not affected.`,
    )
  ) {
    return;
  }
  try {
    const result = await api<{ warnings?: string[] }>('/api/admin/ai/settings', {
      method: 'PATCH',
      body: JSON.stringify({ values: { [id]: '' } }),
    });
    const warning = result.warnings?.join(' ') ?? '';
    showToast(
      warning ? `Saved ${what} removed. ${warning}` : `Saved ${what} removed.`,
    );
    await loadAdminAi();
  } catch (error) {
    handleApiError(error, 'could not remove the saved key');
  }
}

async function saveAdminAi(): Promise<void> {
  const values = aiValues();
  delete values.AI_Model;
  delete values.AI_MCP_Token;
  // A blank password field means "leave the saved key alone"; the Remove button above
  // is the explicit way to clear it. Only a typed value replaces the saved key.
  for (const id of ['AI_API_Key', 'AI_Search_API_Key'] as const) {
    if (typeof values[id] === 'string' && !values[id].trim()) delete values[id];
  }
  // Never send a capability that is switched on without its prerequisites. The server
  // enforces the same rule; this is what turns the rule into a nudge before a round trip.
  const capabilityStates = currentAiCapabilityStates();
  const blocked = capabilityStates
    ? Object.values(capabilityStates).filter((capability) => capability.requested && !capability.ready)
    : [];
  const wasEnabled = (id: string): boolean => {
    const previous = state.adminAi?.capabilities?.[id];
    if (previous) return previous.enabled === true;
    return state.adminAi?.values?.[id] === true;
  };
  const newlyBlocked = blocked.filter((capability) => !wasEnabled(capability.id));
  if (newlyBlocked.length > 0) {
    const first = newlyBlocked[0]!;
    refreshAiCapabilityUi();
    nudgeAiCapability(first.id, first);
    return;
  }
  // A capability that was working and just lost a prerequisite is turned off here, with
  // the same warning the server would return, instead of making the whole save fail.
  const clientWarnings: string[] = [];
  for (const capability of blocked) {
    const control = adminAiSettings.querySelector<HTMLInputElement>(
      `[data-ai-id="${capability.id}"]`,
    );
    if (control) control.checked = false;
    values[capability.id] = false;
    const fixes = capability.issues.map((issue) => issue.message).join(' ');
    clientWarnings.push(`${capability.label} was turned off. ${fixes}`);
  }
  if (blocked.length > 0) refreshAiCapabilityUi();
  // A newly typed engine key is checked once more before it is stored. A red verdict
  // aborts the save; an unknown verdict (the engine is unreachable) still saves so an
  // operator can recover a stopped engine without editing a file.
  let keyCheck: FieldCheck | undefined;
  if (typeof values.AI_API_Key === 'string') {
    const pending = state.adminAiTimers.AI_API_Key;
    if (pending) window.clearTimeout(pending);
    delete state.adminAiTimers.AI_API_Key;
    keyCheck = await checkAiField('AI_API_Key');
    if (keyCheck.verdict === 'invalid') {
      showToast('The engine refused that API key, so it was not saved.');
      return;
    }
  }
  try {
    const result = await api<{ ignoredSecrets: string[]; warnings?: string[] }>(
      '/api/admin/ai/settings',
      {
        method: 'PATCH',
        body: JSON.stringify({ values }),
      },
    );
    const warning = [...clientWarnings, ...(result.warnings ?? [])].join(' ');
    showToast(
      warning
        ? `AI settings saved. ${warning}`
        : keyCheck && keyCheck.verdict !== 'valid'
          ? 'AI settings saved; the engine did not answer, so the key could not be verified.'
          : result.ignoredSecrets.length > 0
            ? 'Saved; secrets stay in state/ai.env.'
            : 'AI settings saved.',
    );
    await loadAdminAi();
  } catch (error) {
    handleApiError(error, 'could not save AI settings');
  }
}

/** Participant usernames for a DM row, e.g. "@alice ↔ @bob"; empty for channels. */
function adminDmParticipantsLabel(room: AdminRoomSummary): string {
  if (room.kind !== 'dm') return '';
  return (room.participants ?? []).map((user) => `@${user.username}`).join(' ↔ ');
}

/** Full display names for the tooltip behind a DM row's participant label. */
function adminDmParticipantsTitle(room: AdminRoomSummary): string {
  if (room.kind !== 'dm') return '';
  return (room.participants ?? [])
    .map((user) =>
      user.displayName && user.displayName !== user.username
        ? `${user.displayName} (@${user.username})`
        : `@${user.username}`,
    )
    .join(' ↔ ');
}

function renderAdminRooms(): void {
  adminRoomList.replaceChildren();
  if (state.adminRooms.length === 0) {
    adminRoomList.append(h('div', 'empty-room', 'No rooms.'));
    return;
  }
  for (const room of state.adminRooms) {
    const row = h('div', 'admin-row');
    const main = h('div', 'admin-row-main');
    const title = h('div', 'admin-row-title');
    // A DM has no meaningful display name of its own; show the participants in the
    // meta line so identical "Direct message" rows stay distinguishable before Delete.
    const label = room.kind === 'dm' ? room.displayName : `${roomIcon(room)}${room.displayName}`;
    title.append(h('span', undefined, label));
    if (room.kind === 'channel' && room.isPrivate) {
      const badge = h('span', 'admin-user-flag admin-room-private', 'Private');
      badge.title = 'Private channel';
      title.append(' ', badge);
    }
    const participantsLabel = adminDmParticipantsLabel(room);
    const participantsTitle = adminDmParticipantsTitle(room);
    const counts = `${room.memberCount} member${room.memberCount === 1 ? '' : 's'} · ${room.messageCount} message${room.messageCount === 1 ? '' : 's'}`;
    const meta = h(
      'div',
      'admin-row-meta',
      participantsLabel ? `${participantsLabel} · ${counts}` : counts,
    );
    if (participantsTitle) {
      meta.title = participantsTitle;
      main.title = participantsTitle;
    }
    main.append(title, meta);
    const actions = h('div', 'admin-row-actions');
    if (room.kind === 'channel') {
      const edit = h('button', 'admin-action', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => void openAdminRoomInfo(room));
      actions.append(edit);
    }
    const members = h('button', 'admin-action', 'Members');
    members.type = 'button';
    members.addEventListener('click', () => void showAdminMembers(room));
    const remove = h('button', 'admin-action danger', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', () => void deleteAdminRoom(room));
    actions.append(members, remove);
    row.append(main, actions);
    adminRoomList.append(row);
  }
}

function formatLoginLockout(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(date);
}

async function unlockAdminUser(user: AdminUser): Promise<void> {
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}/unlock-login`, {
      method: 'POST',
    });
    showToast(`${user.displayName} can sign in with their password again.`);
    await refreshAdmin();
  } catch (error) {
    handleApiError(error, 'could not clear the login lockout');
  }
}

function renderAdminUsers(): void {
  adminUserList.replaceChildren();
  if (state.adminUsers.length === 0) {
    adminUserList.append(h('div', 'empty-room', 'No users.'));
    return;
  }
  const adminCount = state.adminUsers.filter((user) => user.role === 'admin').length;
  for (const user of state.adminUsers) {
    const row = h('div', 'admin-row');
    const main = h('div', 'admin-row-main');
    main.append(
      h('div', 'admin-row-title', user.displayName),
      h('div', 'admin-row-meta', `@${user.username} · ${user.role}`),
    );
    const flags = h('div', 'admin-user-flags');
    if (user.mustChangePassword) {
      flags.append(h('span', 'admin-user-flag warn', 'must change password'));
    }
    if (user.loginLockedUntil) {
      const until = formatLoginLockout(user.loginLockedUntil);
      flags.append(
        h('span', 'admin-user-flag warn', until ? `Locked until ${until}` : 'Login locked'),
      );
    }
    flags.append(
      h(
        'span',
        'admin-user-flag',
        user.recoveryCodesRemaining > 0
          ? `${user.recoveryCodesRemaining} recovery code${user.recoveryCodesRemaining === 1 ? '' : 's'}`
          : 'no recovery codes',
      ),
    );
    main.append(flags);
    const actions = h('div', 'admin-row-actions');
    const edit = h('button', 'admin-action', 'Edit');
    edit.type = 'button';
    edit.addEventListener('click', () => openUserEdit(user));
    actions.append(edit);
    if (user.loginLockedUntil) {
      const unlock = h('button', 'admin-action', 'Unlock');
      unlock.type = 'button';
      unlock.title = 'Clear the login-failure lockout for this account';
      unlock.addEventListener('click', () => void unlockAdminUser(user));
      actions.append(unlock);
    }
    // The server refuses self, last-admin and AI-bot deletion; do not offer a button
    // that can only fail.
    const deletable =
      user.id !== state.user?.id &&
      !(user.role === 'admin' && adminCount <= 1) &&
      user.id !== state.adminBotId;
    if (deletable) {
      const remove = h('button', 'admin-action danger', 'Delete');
      remove.type = 'button';
      remove.addEventListener('click', () => void deleteAdminUser(user));
      actions.append(remove);
    }
    row.append(main, actions);
    adminUserList.append(row);
  }
}

async function deleteAdminUser(user: AdminUser): Promise<void> {
  if (
    !window.confirm(
      `Delete ${user.displayName} (@${user.username})?\n\n` +
        'Their sessions, recovery codes, avatar and channel memberships are removed. ' +
        'Their messages stay in history and fall back to the username initial. ' +
        'The username is released and can be used by a new account.',
    )
  ) {
    return;
  }
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
    showToast('User deleted. Their messages are kept.');
    await refreshAdmin();
    if (!adminModal.hidden) await loadRooms();
  } catch (error) {
    handleApiError(error, 'could not delete the user');
  }
}

function clearUserEditAvatarPreview(): void {
  if (!userEditAvatarPreviewUrl) return;
  URL.revokeObjectURL(userEditAvatarPreviewUrl);
  userEditAvatarPreviewUrl = undefined;
}

function updateUserEditPreview(): void {
  const target = state.adminEditingUser;
  if (!target) return;
  const name = userEditDisplayName.value.trim() || target.displayName || target.username;
  const avatarUrl = userEditAvatarPreviewUrl ?? target.avatarUrl ?? null;
  renderAvatar(userEditAvatar, avatarUrl, accountInitial(name), userColor(target));
}

/** Fold an avatar response back into the list and the open editor. */
function applyAdminUserAvatar(updated: PublicUser): void {
  const current = state.adminEditingUser;
  if (current && current.id === updated.id) {
    state.adminEditingUser = { ...current, ...updated };
  }
  state.adminUsers = state.adminUsers.map((entry) =>
    entry.id === updated.id ? { ...entry, ...updated } : entry,
  );
  if (state.user?.id === updated.id) {
    state.user = { ...state.user, ...updated };
    updateUserPill(state.user);
  }
  renderAdminUsers();
}

async function handleUserEditAvatarFile(file: File): Promise<void> {
  const target = state.adminEditingUser;
  if (!target || userEditAvatarBusy) return;
  if (!file.type.startsWith('image/')) {
    setUserEditStatus('Choose an image file (PNG, JPG, WebP or GIF).', true);
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    setUserEditStatus('That image is too large; choose one under 20 MB.', true);
    return;
  }
  userEditAvatarBusy = true;
  userEditAvatarUpload.disabled = true;
  userEditAvatarRemove.disabled = true;
  userEditSave.disabled = true;
  try {
    setUserEditStatus('Resizing to 240 × 240…');
    const blob = await resizeSquareImage(file, 240);
    clearUserEditAvatarPreview();
    userEditAvatarPreviewUrl = URL.createObjectURL(blob);
    updateUserEditPreview();
    setUserEditStatus('Uploading…');
    const response = await fetch(`/api/users/${encodeURIComponent(target.id)}/avatar`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'image/png' },
      body: blob,
    });
    const payload = (await response.json().catch(() => ({}))) as {
      user?: PublicUser;
      state?: UserState;
      error?: string;
    };
    if (!response.ok || !payload.user) {
      throw new ApiError(response.status, payload.error ?? 'the avatar upload failed');
    }
    applyAdminUserAvatar(payload.user);
    if (payload.state) applyUserState(payload.state);
    clearUserEditAvatarPreview();
    userEditAvatarRemove.hidden = false;
    updateUserEditPreview();
    setUserEditStatus('');
    showToast('Avatar replaced.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    clearUserEditAvatarPreview();
    updateUserEditPreview();
    setUserEditStatus(
      error instanceof Error ? error.message : 'The avatar could not be uploaded.',
      true,
    );
  } finally {
    userEditAvatarBusy = false;
    userEditAvatarUpload.disabled = false;
    userEditAvatarRemove.disabled = false;
    userEditSave.disabled = false;
    userEditAvatarFile.value = '';
  }
}

async function removeUserEditAvatar(): Promise<void> {
  const target = state.adminEditingUser;
  if (!target || !target.avatarUrl || userEditAvatarBusy) return;
  userEditAvatarBusy = true;
  userEditAvatarUpload.disabled = true;
  userEditAvatarRemove.disabled = true;
  userEditSave.disabled = true;
  try {
    const response = await api<{ user: PublicUser; state?: UserState }>(
      `/api/users/${encodeURIComponent(target.id)}/avatar`,
      { method: 'DELETE' },
    );
    applyAdminUserAvatar(response.user);
    if (response.state) applyUserState(response.state);
    clearUserEditAvatarPreview();
    userEditAvatarRemove.hidden = true;
    updateUserEditPreview();
    setUserEditStatus('');
    showToast('Avatar removed; the initial is back.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setUserEditStatus(
      error instanceof Error ? error.message : 'The avatar could not be removed.',
      true,
    );
  } finally {
    userEditAvatarBusy = false;
    userEditAvatarUpload.disabled = false;
    userEditAvatarRemove.disabled = false;
    userEditSave.disabled = false;
  }
}

function openUserEdit(user: AdminUser): void {
  state.adminEditingUser = user;
  const self = state.user?.id === user.id;
  userEditHandle.textContent = `@${user.username}`;
  userEditState.textContent =
    `${user.role} · ${user.recoveryCodesRemaining} recovery code${user.recoveryCodesRemaining === 1 ? '' : 's'}` +
    (user.mustChangePassword ? ' · password change pending' : '') +
    (user.loginLockedUntil
      ? ` · login locked until ${formatLoginLockout(user.loginLockedUntil)}`
      : '');
  userEditDisplayName.value = user.displayName;
  userEditRole.value = user.role;
  userEditPassword.value = '';
  userEditPasswordConfirm.value = '';
  userEditRequireChange.checked = true;
  userEditPasswordSection.hidden = self;
  userEditSelfNote.hidden = !self;
  userEditStatus.textContent = '';
  userEditStatus.classList.remove('error');
  userEditSave.disabled = false;
  clearUserEditAvatarPreview();
  userEditAvatarBusy = false;
  userEditAvatarUpload.disabled = false;
  userEditAvatarRemove.disabled = false;
  userEditAvatarFile.value = '';
  userEditAvatarRemove.hidden = !user.avatarUrl;
  updateUserEditPreview();
  openModal(userEditModal);
  window.setTimeout(() => userEditDisplayName.focus(), 0);
}

function setUserEditStatus(message: string, error = false): void {
  userEditStatus.textContent = message;
  userEditStatus.classList.toggle('error', error);
}

async function saveUserEdit(): Promise<void> {
  const target = state.adminEditingUser;
  if (!target) return;
  const displayName = userEditDisplayName.value.trim();
  if (!displayName) {
    setUserEditStatus('A display name is required.', true);
    userEditDisplayName.focus();
    return;
  }
  const password = userEditPassword.value;
  const confirm = userEditPasswordConfirm.value;
  if (password || confirm) {
    if (!userEditPasswordSection.hidden) {
      const problem = localNewPasswordProblem(password, confirm, target);
      if (problem) {
        setUserEditStatus(problem, true);
        return;
      }
    }
  }
  userEditSave.disabled = true;
  setUserEditStatus('Saving…');
  try {
    await api<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(target.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ displayName, role: userEditRole.value }),
    });
    let resetNote = '';
    if (password && !userEditPasswordSection.hidden) {
      const result = await api<{
        sessionsRevoked: number;
        recoveryCodesCleared: number;
        passkeysRemoved: number;
        loginLockoutCleared?: boolean;
      }>(
        `/api/admin/users/${encodeURIComponent(target.id)}/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify({
            password,
            requirePasswordChange: userEditRequireChange.checked,
          }),
        },
      );
      resetNote =
        (result.sessionsRevoked > 0
          ? ` Password reset; ${result.sessionsRevoked} session${result.sessionsRevoked === 1 ? ' was' : 's were'} ended.`
          : ' Password reset.') +
        (result.passkeysRemoved > 0
          ? ` ${result.passkeysRemoved} passkey${result.passkeysRemoved === 1 ? '' : 's'} removed.`
          : '') +
        (result.recoveryCodesCleared > 0
          ? ` ${result.recoveryCodesCleared} recovery code${result.recoveryCodesCleared === 1 ? '' : 's'} burned.`
          : '') +
        (result.loginLockoutCleared ? ' Any login lockout was cleared.' : '');
    }
    closeModal(userEditModal);
    showToast(`User updated.${resetNote}`);
    await refreshAdmin();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showLogin();
      return;
    }
    setUserEditStatus(error instanceof Error ? error.message : 'The user could not be saved.', true);
  } finally {
    userEditSave.disabled = false;
  }
}

async function openAdminRoomInfo(room: AdminRoomSummary): Promise<void> {
  await openRoomInfo({ roomId: room.id, fromAdmin: true });
}

/** Keep the admin list in step when Room info changes a room while the admin modal is open. */
async function refreshAdminIfOpen(): Promise<void> {
  if (adminModal.hidden) return;
  try {
    await refreshAdmin();
  } catch (error) {
    handleApiError(error, 'could not refresh the admin room list');
  }
}

async function refreshAdmin(): Promise<void> {
  const [rooms, users, registrations] = await Promise.all([
    api<{ rooms: AdminRoomSummary[] }>('/api/admin/rooms'),
    api<{ users: AdminUser[]; botId?: string | null }>('/api/admin/users'),
    api<RegistrationAdminState>('/api/admin/registrations'),
  ]);
  state.adminRooms = rooms.rooms;
  state.adminUsers = users.users;
  state.adminBotId = users.botId ?? undefined;
  applyRegistrationAdminState(registrations);
  renderAdminRooms();
  renderAdminUsers();
}

async function openAdmin(): Promise<void> {
  if (state.user?.role !== 'admin') return;
  closeUserMenu();
  openModal(adminModal);
  switchAdminTab('rooms');
  adminRoomMembers.hidden = true;
  try {
    await refreshAdmin();
  } catch (error) {
    handleApiError(error, 'could not load admin data');
  }
}

async function showAdminMembers(room: AdminRoomSummary): Promise<void> {
  state.adminRoom = room;
  adminRoomMembers.hidden = false;
  adminRoomMembers.replaceChildren(h('div', 'empty-room', 'Loading members…'));
  try {
    const [members, users] = await Promise.all([
      api<{ members: PublicUser[] }>(`/api/admin/rooms/${encodeURIComponent(room.id)}/members`),
      state.adminUsers.length > 0
        ? Promise.resolve({ users: state.adminUsers })
        : api<{ users: PublicUser[] }>('/api/admin/users'),
    ]);
    state.adminMembers = members.members;
    const memberIds = new Set(members.members.map((member) => member.id));
    const wrapper = h('div');
    wrapper.append(h('h3', undefined, `Members of ${room.displayName}`));
    const list = h('div', 'admin-member-list');
    for (const user of users.users) {
      const label = h('label', 'admin-member');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = user.id;
      checkbox.checked = memberIds.has(user.id);
      label.append(checkbox, document.createTextNode(` ${user.displayName} (@${user.username})`));
      list.append(label);
    }
    const save = h('button', 'admin-submit', 'Save members');
    save.type = 'button';
    save.style.marginTop = '12px';
    save.addEventListener('click', () => void saveAdminMembers(room, list));
    wrapper.append(list, save);
    adminRoomMembers.replaceChildren(wrapper);
  } catch (error) {
    handleApiError(error, 'could not load members');
  }
}

async function saveAdminMembers(
  room: AdminRoomSummary,
  list: HTMLDivElement,
): Promise<void> {
  const desired = new Set(
    [...list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map(
      (input) => input.value,
    ),
  );
  const current = new Set(state.adminMembers.map((member) => member.id));
  try {
    for (const userId of desired) {
      if (!current.has(userId)) {
        await api(`/api/admin/rooms/${encodeURIComponent(room.id)}/members`, {
          method: 'POST',
          body: JSON.stringify({ userId }),
        });
      }
    }
    for (const userId of current) {
      if (!desired.has(userId)) {
        await api(
          `/api/admin/rooms/${encodeURIComponent(room.id)}/members/${encodeURIComponent(userId)}`,
          { method: 'DELETE' },
        );
      }
    }
    showToast('Members saved.');
    await refreshAdmin();
    await showAdminMembers(room);
  } catch (error) {
    handleApiError(error, 'could not save members');
  }
}

async function deleteAdminRoom(room: AdminRoomSummary): Promise<void> {
  // Name the exact target before a destructive action. Identical "Direct message"
  // labels are unusable here, so a DM prompt lists both participants and its id.
  const participantsLabel = adminDmParticipantsLabel(room);
  const target =
    room.kind === 'dm'
      ? `Direct message · ${participantsLabel || 'unknown participants'}\nConversation id: ${room.id}`
      : `#${room.displayName} (${room.name})`;
  if (!window.confirm(`Delete ${target}? This removes its messages.`)) return;
  try {
    await api(`/api/admin/rooms/${encodeURIComponent(room.id)}`, { method: 'DELETE' });
    showToast('Room deleted.');
    adminRoomMembers.hidden = true;
    await refreshAdmin();
    await loadRooms();
    await loadMediaSettings();
  } catch (error) {
    handleApiError(error, 'could not delete the room');
  }
}

/* ------------------------------------------------------------------- events */

function closeUserMenu(): void {
  userMenu.hidden = true;
  userMenuButton.setAttribute('aria-expanded', 'false');
}

function showRecoveryForm(): void {
  stopConditionalPasskey();
  loginForm.hidden = true;
  loginRecoverToggle.hidden = true;
  recoverForm.hidden = false;
  recoverError.hidden = true;
  recoverUsername.value = loginUsername.value;
  window.setTimeout(() => (recoverCode.value ? recoverPassword : recoverCode).focus(), 0);
}

function hideRecoveryForm(): void {
  recoverForm.hidden = true;
  loginForm.hidden = false;
  loginRecoverToggle.hidden = false;
  recoverError.hidden = true;
  recoverCode.value = '';
  recoverPassword.value = '';
  recoverConfirm.value = '';
}

async function submitRecovery(): Promise<void> {
  const username = recoverUsername.value.trim();
  const code = recoverCode.value.trim();
  const newPassword = recoverPassword.value;
  if (!username || !code) {
    recoverError.textContent = 'Enter your username and recovery code.';
    recoverError.hidden = false;
    return;
  }
  if (newPassword !== recoverConfirm.value) {
    recoverError.textContent = 'The two new passwords do not match.';
    recoverError.hidden = false;
    return;
  }
  const problem = passwordProblem(newPassword, { username });
  if (problem) {
    recoverError.textContent = problem;
    recoverError.hidden = false;
    return;
  }
  recoverSubmit.disabled = true;
  recoverError.hidden = true;
  try {
    const response = await api<
      {
        user: PublicUser;
        states?: UserState[];
        detailedReadReceipts?: boolean;
        markdownEnabled?: boolean;
        pendingRegistrations?: number;
      } & AccountSecurity
    >('/api/auth/recover', {
      method: 'POST',
      body: JSON.stringify({ username, code, newPassword }),
    });
    await startApp(response.user, response.states ?? [], {
      mustChangePassword: response.mustChangePassword,
      recoveryCodesRemaining: response.recoveryCodesRemaining,
    }, {
      detailedReadReceipts: response.detailedReadReceipts ?? true,
      markdownEnabled: response.markdownEnabled ?? true,
    }, response.pendingRegistrations ?? 0);
    clearRegistrationResume();
  } catch (error) {
    recoverError.textContent =
      error instanceof Error ? error.message : 'The recovery code could not be used.';
    recoverError.hidden = false;
  } finally {
    recoverSubmit.disabled = false;
  }
}

async function signInWithPasskey(): Promise<void> {
  if (!passkeysSupported()) {
    loginError.textContent = 'Passkeys need an HTTPS connection (or localhost) and a browser that supports them.';
    loginError.hidden = false;
    return;
  }
  stopConditionalPasskey();
  loginError.hidden = true;
  loginPasskey.disabled = true;
  try {
    const username = loginUsername.value.trim();
    const optionsResponse = await api<{ flowId: string; options: PasskeyRequestOptions }>(
      '/api/auth/passkey/options',
      {
        method: 'POST',
        body: JSON.stringify(username ? { username } : {}),
      },
    );
    const credential = await getPasskeyCredential(optionsResponse.options);
    await completePasskeySignIn(optionsResponse.flowId, credential);
  } catch (error) {
    if (error instanceof ApiError) {
      loginError.textContent = error.message;
    } else {
      loginError.textContent = passkeyErrorMessage(error, 'could not sign in with a passkey');
    }
    loginError.hidden = false;
  } finally {
    loginPasskey.disabled = false;
  }
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const username = loginUsername.value.trim();
  const password = loginPassword.value;
  if (!username || !password) {
    loginError.textContent = passkeysSupported()
      ? 'Enter your username and password, or use “Sign in with a passkey”.'
      : 'Enter your username and password.';
    loginError.hidden = false;
    return;
  }
  stopConditionalPasskey();
  loginSubmit.disabled = true;
  void (async () => {
    try {
      const response = await api<
        {
          user: PublicUser;
          states?: UserState[];
          detailedReadReceipts?: boolean;
          markdownEnabled?: boolean;
          pendingRegistrations?: number;
        } & AccountSecurity
      >('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      await startApp(response.user, response.states ?? [], {
        mustChangePassword: response.mustChangePassword,
        recoveryCodesRemaining: response.recoveryCodesRemaining,
      }, {
        detailedReadReceipts: response.detailedReadReceipts ?? true,
        markdownEnabled: response.markdownEnabled ?? true,
      }, response.pendingRegistrations ?? 0);
      clearRegistrationResume();
    } catch (error) {
      loginError.textContent = error instanceof Error ? error.message : 'could not sign in';
      loginError.hidden = false;
    } finally {
      loginSubmit.disabled = false;
    }
  })();
});

loginPasskey.addEventListener('click', () => void signInWithPasskey());
loginUsername.addEventListener('focus', () => void ensureConditionalPasskey());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void ensureConditionalPasskey();
});
window.addEventListener('pageshow', () => void ensureConditionalPasskey());
loginRecoverToggle.addEventListener('click', showRecoveryForm);
recoverBack.addEventListener('click', () => {
  hideRecoveryForm();
  void ensureConditionalPasskey();
});
recoverForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitRecovery();
});

composerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void sendMessage();
});

composerInput.addEventListener('keydown', (event) => {
  if (!emojiMenu.hidden) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveEmojiSelection(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const entry = state.emojiMatches[state.emojiActive];
      if (entry) selectEmoji(entry);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideEmojiMenu();
      return;
    }
  }
  if (!mentionMenu.hidden) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveMentionSelection(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const person = mentionMatches[mentionActive];
      if (person) selectMention(person);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideMentionMenu();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendMessage();
  }
});

composerInput.addEventListener('input', () => {
  updateMessageCounter(composerCounter, composerInput.value);
  autosizeComposerInput();
  renderEmojiMenu();
  renderMentionMenu();
  noteComposerTyping();
});
composerInput.addEventListener('click', () => {
  renderEmojiMenu();
  renderMentionMenu();
});
composerInput.addEventListener('keyup', (event) => {
  if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
    renderEmojiMenu();
    renderMentionMenu();
  }
});
composerInput.addEventListener('blur', () => {
  // Let a mousedown on an option win before the menu disappears.
  window.setTimeout(() => {
    hideEmojiMenu();
    hideMentionMenu();
  }, 120);
});

unreadBarJump.addEventListener('click', () => void jumpToFirstUnread());
unreadBarMark.addEventListener('click', () => {
  if (state.room) void markRoomRead(state.room.id, true);
});
messagesScroll.addEventListener('scroll', () => {
  closeMessageMenu();
  followLatest = isNearBottom();
  if (messagesScroll.scrollTop < 80 && state.hasMore && !state.loadingOlder) {
    void loadOlder();
  }
  if (state.room) void markRoomRead(state.room.id);
});

document.addEventListener('visibilitychange', () => {
  reportViewing();
  if (document.visibilityState !== 'visible') return;
  reportActivity();
  // iOS Safari can suspend a hidden page long enough for the socket (or its queued
  // frames) to be lost. Reconnect now instead of waiting out a frozen backoff timer,
  // and reconcile the workspace because subscriptions only carry future frames.
  if (connectionRunning && !connectionAttempt && connectionPhase === 'waiting') reconnectNow();
  void catchUpWorkspace();
  if (state.room) void markRoomRead(state.room.id);
  if (state.communityGalleryOpen) void refreshCommunityGalleryFromVisibility();
});
window.addEventListener('focus', () => {
  reportViewing();
  reportActivity();
  if (state.room) void markRoomRead(state.room.id);
  if (state.communityGalleryOpen) void refreshCommunityGalleryFromVisibility();
});
window.addEventListener('blur', () => reportViewing());
for (const eventName of ['pointerdown', 'pointermove', 'keydown', 'touchstart'] as const) {
  document.addEventListener(eventName, reportActivity, { passive: true });
}

userMenuButton.addEventListener('click', (event) => {
  event.stopPropagation();
  const open = userMenu.hidden;
  userMenu.hidden = !open;
  userMenuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
});

userMenu.addEventListener('click', (event) => event.stopPropagation());
document.addEventListener('click', (event) => {
  closeUserMenu();
  const target = event.target;
  if (openMessageMenu && !(target instanceof Node && openMessageMenu.contains(target))) {
    closeMessageMenu();
  }
});

document.addEventListener('pointerdown', (event) => {
  if (!openMiniProfileState) return;
  const target = event.target;
  if (
    target instanceof Node &&
    (openMiniProfileState.card.contains(target) || openMiniProfileState.trigger.contains(target))
  ) {
    return;
  }
  closeMiniProfile();
}, true);

document.addEventListener('focusin', (event) => {
  if (!openMiniProfileState) return;
  const target = event.target;
  if (
    target instanceof Node &&
    (openMiniProfileState.card.contains(target) || openMiniProfileState.trigger.contains(target))
  ) {
    return;
  }
  closeMiniProfile();
});

window.addEventListener('blur', () => closeMiniProfile());
window.addEventListener('resize', () => closeMiniProfile());
window.addEventListener('scroll', (event) => {
  if (openMiniProfileState && event.target instanceof Node && openMiniProfileState.card.contains(event.target)) {
    return;
  }
  closeMiniProfile();
}, true);

logoutButton.addEventListener('click', () => {
  closeUserMenu();
  void signOut();
});

accountButton.addEventListener('click', () => openAccount());
accountSave.addEventListener('click', () => void saveAccount());
accountForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void saveAccount();
});
accountPasswordForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void changeOwnPassword();
});
for (const button of accountTabs) {
  button.addEventListener('click', () => {
    const tab = button.dataset.accountTab;
    switchAccountTab(tab === 'security' ? 'security' : tab === 'display' ? 'display' : 'profile');
  });
}
accountRecoveryGenerate.addEventListener('click', () => void generateRecoveryCodes());
accountRecoveryCopy.addEventListener('click', () => void copyRecoveryCodes());
accountRecoveryDone.addEventListener('click', finishRecoveryCodes);
accountPasskeyAdd.addEventListener('click', () => void addAccountPasskey());
forcePasswordForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitForcedPassword();
});
forcePasswordSave.addEventListener('click', () => void submitForcedPassword());
forcePasswordLogout.addEventListener('click', () => void signOut());
userEditForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void saveUserEdit();
});
userEditSave.addEventListener('click', () => void saveUserEdit());
userEditDisplayName.addEventListener('input', updateUserEditPreview);
userEditAvatarUpload.addEventListener('click', () => userEditAvatarFile.click());
userEditAvatarRemove.addEventListener('click', () => void removeUserEditAvatar());
userEditAvatarFile.addEventListener('change', () => {
  const file = userEditAvatarFile.files?.[0];
  if (file) void handleUserEditAvatarFile(file);
});
accountDisplayName.addEventListener('input', updateAccountPreview);
accountAvatarColor.addEventListener('input', updateAccountPreview);
accountAvatarUpload.addEventListener('click', () => accountAvatarFile.click());
accountAvatarRemove.addEventListener('click', () => void removeAccountAvatar());
accountAvatarFile.addEventListener('change', () => {
  const file = accountAvatarFile.files?.[0];
  if (file) void handleAccountAvatarFile(file);
});
adminButton.addEventListener('click', () => void openAdmin());
adminRegistrationsEnabled.addEventListener('change', () => {
  const enabled = adminRegistrationsEnabled.checked;
  adminRegistrationsEnabled.disabled = true;
  void (async () => {
    try {
      const response = await api<RegistrationAdminState>('/api/admin/registrations/settings', {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      applyRegistrationAdminState(response);
      showToast(
        enabled
          ? 'Public registrations are on. The sign-in page can offer Create an account.'
          : 'Public registrations are off. Pending requests are unchanged.',
      );
    } catch (error) {
      adminRegistrationsEnabled.checked = !enabled;
      handleApiError(error, 'could not change public registration');
    } finally {
      adminRegistrationsEnabled.disabled = false;
    }
  })();
});
window.addEventListener('focus', () => {
  if (!loginView.hidden) void refreshRegistrationLink();
});
sessionsButton.addEventListener('click', () => void openSessions());
newDmButton.addEventListener('click', () => void openDmModal());
/** Leave modified clicks to the browser so the gallery links still open in a new tab. */
function handleGallerySwitchLink(link: HTMLAnchorElement, navigate: () => void): void {
  link.addEventListener('click', (event) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate();
  });
}
handleGallerySwitchLink(communityGalleryPrivateLink, () => {
  void openPrivateGalleryFromCommunity();
});
handleGallerySwitchLink(imagePlaygroundCommunityLink, () => {
  void openCommunityGallery(true);
});
imagePlaygroundButton.addEventListener('click', () => {
  if (state.imagePlaygroundOpen) {
    setImagePlaygroundView(false);
    void loadImagePlaygroundHome();
    imagePlaygroundPrompt.focus();
    return;
  }
  void openImagePlayground(true);
});
directoryButton.addEventListener('click', () => void openDirectory(!state.directoryOpen));
communityGalleryButton.addEventListener('click', () =>
  void openCommunityGallery(!state.communityGalleryOpen),
);
communityGalleryRetry.addEventListener('click', () => void retryCommunityGallery());
communityGalleryOwn.addEventListener('click', () => {
  void openPrivateGalleryFromCommunity();
});
for (const button of communityGallerySortButtons) {
  button.addEventListener('click', () => {
    const sort = communityGallerySortFrom(button.dataset.gallerySort);
    if (sort) void chooseCommunityGallerySort(sort);
  });
  button.addEventListener('keydown', (event) => {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowDown'
    ) {
      return;
    }
    event.preventDefault();
    const index = communityGallerySortButtons.indexOf(button);
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const count = communityGallerySortButtons.length;
    const next = communityGallerySortButtons[(index + delta + count) % count];
    if (!next) return;
    next.focus();
    const sort = communityGallerySortFrom(next.dataset.gallerySort);
    if (sort) void chooseCommunityGallerySort(sort);
  });
}
communityGalleryReshuffle.addEventListener('click', () => {
  void loadCommunityGalleryListing({ sort: 'shuffle', silent: true });
});
communityShareCancel.addEventListener('click', () => closeModal(communityShareModal));
communityShareConfirm.addEventListener('click', () => void confirmCommunityShare());
communityRemoveCancel.addEventListener('click', () => closeModal(communityRemoveModal));
communityRemoveSafe.addEventListener('click', () => void executeCommunityGalleryRemoval(false));
communityRemoveDestructive.addEventListener('click', () =>
  void executeCommunityGalleryRemoval(true),
);
directorySearch.addEventListener('input', () => {
  state.directoryQuery = directorySearch.value;
  renderDirectory();
});
imagePlaygroundForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitImagePlaygroundPrompt();
});
imagePlaygroundPrompt.addEventListener('input', updateImagePlaygroundCounter);
for (const input of [
  imagePlaygroundWidth,
  imagePlaygroundHeight,
  imagePlaygroundSteps,
  imagePlaygroundCfg,
  imagePlaygroundDenoise,
  imagePlaygroundNegative,
] as const) {
  input.addEventListener('input', persistImagePlaygroundAdvanced);
}
for (const select of [imagePlaygroundSampler, imagePlaygroundScheduler] as const) {
  select.addEventListener('change', persistImagePlaygroundAdvanced);
}
bindNumberSlider(imagePlaygroundSteps, imagePlaygroundStepsRange, persistImagePlaygroundAdvanced);
bindNumberSlider(imagePlaygroundCfg, imagePlaygroundCfgRange, persistImagePlaygroundAdvanced);
bindNumberSlider(
  imagePlaygroundDenoise,
  imagePlaygroundDenoiseRange,
  persistImagePlaygroundAdvanced,
);
imagePlaygroundAdvancedReset.addEventListener('click', resetImagePlaygroundAdvanced);
imagePlaygroundSave.addEventListener('click', () => void saveImagePlaygroundPreview());
imagePlaygroundPromptToggle.addEventListener('click', () => {
  state.imagePlaygroundPromptExpanded = !state.imagePlaygroundPromptExpanded;
  updateImagePlaygroundResultPromptDisclosure();
});
imagePlaygroundPromptCopy.addEventListener('click', () => {
  const image = state.imagePlaygroundResult;
  if (image) void copyPromptText(image.prompt);
});
imagePlaygroundPruneCancel.addEventListener('click', cancelImagePlaygroundPrune);
imagePlaygroundPruneConfirm.addEventListener('click', () => void confirmImagePlaygroundPrune());
imagePlaygroundResultOpen.addEventListener('click', () => {
  const image = state.imagePlaygroundResult;
  if (!image) return;
  openImageViewer(
    { url: image.imageUrl, filename: image.filename },
    imagePlaygroundResultOpen,
  );
});
imagePlaygroundShuffle.addEventListener('click', shuffleImagePlaygroundHome);
imagePlaygroundOpenGallery.addEventListener('click', () => void openImagePlaygroundFull());
imagePlaygroundOpenCommunity.addEventListener('click', () => void openCommunityGallery(true));
imagePlaygroundBack.addEventListener('click', () => {
  setImagePlaygroundView(false);
  imagePlaygroundPrompt.focus();
});
searchButton.addEventListener('click', () => openSearchModal());
headerSearchButton.addEventListener('click', () => openSearchModal());
fontSizeButton.addEventListener('click', () => {
  const next = nextFontSize(state.fontSize);
  applyFontSize(next);
  saveFontSize(next);
  showToast(`Font size ${next}%.`);
});
for (const input of layoutPreferenceInputs) {
  input.addEventListener('change', () => {
    if (input.checked) chooseLayoutPreference(input.value as LayoutPreference);
  });
}
layoutReset.addEventListener('click', () => chooseLayoutPreference('auto'));
displayFontSizeIncrease.addEventListener('click', () => {
  const next = nextFontSize(state.fontSize);
  applyFontSize(next);
  saveFontSize(next);
  showToast(`Font size ${next}%.`);
});
displayFontSizeReset.addEventListener('click', () => {
  applyFontSize(DEFAULT_FONT_SIZE);
  saveFontSize(DEFAULT_FONT_SIZE);
  showToast(`Font size ${DEFAULT_FONT_SIZE}%.`);
});
apertureHeaderAvatar.addEventListener('click', () => openApertureSettingsHub());
apertureRailAvatar.addEventListener('click', () => openApertureSettingsHub());
apertureNewDm.addEventListener('click', () => void openDmModal());
apertureSearch.addEventListener('click', () => openSearchModal());
for (const button of apertureFilters) {
  button.addEventListener('click', () => {
    const filter = button.dataset.apertureFilter;
    if (
      filter !== 'all' &&
      filter !== 'unread' &&
      filter !== 'channels' &&
      filter !== 'direct'
    ) {
      return;
    }
    state.apertureRoomFilter = filter;
    renderRooms();
  });
}
apertureRoomListBackdrop.addEventListener('click', () =>
  closeApertureRoomList({ restoreFocus: true }),
);
apertureBackButton.addEventListener('click', () => backToApertureChats());
apertureRoomMenuButton.addEventListener('click', () => openApertureRoomActions());
apertureNotifications.addEventListener('click', () => void openNotifications());
apertureHeaderNotifications.addEventListener('click', () => void openNotifications());
apertureHeaderSearch.addEventListener('click', () => openSearchModal());
apertureSettingsAccount.addEventListener('click', () => {
  closeModal(apertureSettingsModal);
  openAccount();
});
apertureSettingsSessions.addEventListener('click', () => {
  closeModal(apertureSettingsModal);
  void openSessions();
});
apertureSettingsNotifications.addEventListener('click', () => {
  closeModal(apertureSettingsModal);
  void openNotifications();
});
apertureSettingsAdmin.addEventListener('click', () => {
  closeModal(apertureSettingsModal);
  void openAdmin();
});
apertureSettingsLogout.addEventListener('click', () => {
  closeModal(apertureSettingsModal);
  void signOut();
});
apertureActionFavorite.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void toggleFavorite();
});
apertureActionFiles.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void openFiles();
});
apertureActionInfo.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void openRoomInfo();
});
apertureActionMembers.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void openMembers();
});
apertureActionNotifications.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void openNotifications();
});
apertureActionPrune.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void openPrune();
});
apertureActionLeave.addEventListener('click', () => {
  closeModal(apertureRoomActionsModal);
  void leaveCurrentRoom();
});
for (const button of apertureNavButtons) {
  button.addEventListener('click', () => {
    const target = button.dataset.apertureNav;
    if (target === 'chats') {
      if (isTabletLayout()) {
        if (window.innerWidth < 980) {
          // Below 980 px the room list is an overlay. Chats must surface that
          // list from any pane (conversation, Directory or Gallery) instead of
          // jumping straight into a conversation.
          openApertureRoomList();
          return;
        }
        if (state.apertureView === 'room' || state.apertureView === 'chats') return;
        const last = state.lastApertureRoomId
          ? state.rooms.find(
              (room) => room.id === state.lastApertureRoomId && isJoined(room),
            )
          : undefined;
        const next =
          last ?? state.rooms.find((room) => isJoined(room));
        if (next) void selectRoom(next, true);
        return;
      }
      if (state.apertureView === 'chats') return;
      showApertureChatsList({ history: 'push' });
      return;
    }
    if (target === 'directory') {
      void openDirectory(true);
      return;
    }
    if (target === 'gallery') {
      void openImagePlayground(true);
      return;
    }
    if (target === 'settings') openApertureSettingsHub();
  });
}
membersButton.addEventListener('click', () => void openMembers());
membersSearch.addEventListener('input', () => {
  membersQuery = membersSearch.value;
  renderMembers();
});
membersFilter.addEventListener('change', () => {
  membersPresenceFilter = (membersFilter.value as MembersPresenceFilter) ?? 'all';
  renderMembers();
});
membersInviteButton.addEventListener('click', () => void createMembersInvite());
membersInviteCopy.addEventListener('click', () => void copyMembersInvite());
membersAddButton.addEventListener('click', () => void openAddMembers());
addMembersSearch.addEventListener('input', () => {
  addMembersQuery = addMembersSearch.value;
  renderAddMembers();
});
addMembersSave.addEventListener('click', () => void saveAddMembers());
inviteJoin.addEventListener('click', () => void joinInvite());
roomInfoButton.addEventListener('click', () => void openRoomInfo());
pruneButton.addEventListener('click', () => void openPrune());
for (const input of [pruneNewerDate, pruneNewerTime, pruneOlderDate, pruneOlderTime]) {
  input.addEventListener('input', () => {
    updatePruneTimeState();
    schedulePrunePreview();
  });
}
pruneInclusive.addEventListener('change', () => schedulePrunePreview());
pruneFilesOnly.addEventListener('change', () => schedulePrunePreview());
pruneUserBox.addEventListener('click', (event) => {
  const target = event.target;
  // An option click bubbles here; reopening the menu after a selection would be wrong.
  if (target instanceof Element && (target.closest('.prune-user-menu') || target.closest('.prune-chip-remove'))) {
    return;
  }
  pruneUserSearch.focus();
  renderPruneAuthors();
});
pruneUserSearch.addEventListener('click', () => {
  renderPruneAuthors();
});
pruneUserSearch.addEventListener('focus', () => {
  pruneActiveIndex = -1;
  renderPruneAuthors();
});
pruneUserSearch.addEventListener('input', () => {
  pruneActiveIndex = -1;
  renderPruneAuthors();
});
pruneUserSearch.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (pruneMatches.length === 0) return;
    event.preventDefault();
    movePruneAuthorSelection(event.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (event.key === 'Enter') {
    const author = pruneMatches[pruneActiveIndex];
    if (!author) return;
    event.preventDefault();
    selectPruneAuthor(author);
    return;
  }
  if (event.key === 'Escape' && !pruneUserMenu.hidden) {
    event.preventDefault();
    event.stopPropagation();
    pruneUserMenu.hidden = true;
  }
});
pruneUserSearch.addEventListener('blur', () => {
  window.setTimeout(() => {
    if (document.activeElement !== pruneUserSearch) {
      pruneUserMenu.hidden = true;
      pruneUserSearch.setAttribute('aria-expanded', 'false');
    }
  }, 120);
});
pruneSubmit.addEventListener('click', () => openPruneConfirm());
pruneConfirmCancel.addEventListener('click', () => {
  closeModal(pruneConfirmModal);
  pruneSubmit.focus();
});
pruneConfirmSubmit.addEventListener('click', () => void executePrune());
pruneClearMemory.addEventListener('click', () => openPruneClearConfirm());
pruneClearConfirmCancel.addEventListener('click', () => {
  closeModal(pruneClearConfirmModal);
  pruneClearMemory.focus();
});
pruneClearConfirmSubmit.addEventListener('click', () => void executePruneClear());
filesButton.addEventListener('click', () => void openFiles());
filesSearch.addEventListener('input', () => {
  filesQuery = filesSearch.value;
  applyFilesFilter();
});
filesType.addEventListener('change', () => {
  filesKind = (filesType.value as FilesKindFilter) ?? 'all';
  applyFilesFilter();
});
filesSelectAll.addEventListener('change', () => selectAllVisibleFiles(filesSelectAll.checked));
filesDelete.addEventListener('click', openFilesConfirm);
filesConfirmCancel.addEventListener('click', () => {
  closeModal(filesConfirmModal);
  filesDelete.focus();
});
filesConfirmSubmit.addEventListener('click', () => void executeFilesDelete());
notificationsButton.addEventListener('click', () => void openNotifications());
notificationsSave.addEventListener('click', () => void saveNotifications());
starButton.addEventListener('click', () => void toggleFavorite());
leaveRoomButton.addEventListener('click', () => void leaveCurrentRoom());
roomIconUpload.addEventListener('click', () => {
  if (roomInfoData?.canEdit) roomIconFile.click();
});
roomIconStage.addEventListener('click', () => {
  if (roomInfoData?.canEdit) roomIconFile.click();
});
roomIconStage.addEventListener('keydown', (event) => {
  if (!roomInfoData?.canEdit) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    roomIconFile.click();
  }
});
roomIconStage.addEventListener('dragover', (event) => {
  if (!roomInfoData?.canEdit) return;
  event.preventDefault();
  roomIconStage.classList.add('dragging');
});
roomIconStage.addEventListener('dragleave', () => roomIconStage.classList.remove('dragging'));
roomIconStage.addEventListener('drop', (event) => {
  roomIconStage.classList.remove('dragging');
  if (!roomInfoData?.canEdit) return;
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (file) void handleRoomIconFile(file);
});
roomIconFile.addEventListener('change', () => {
  const file = roomIconFile.files?.[0];
  if (file) void handleRoomIconFile(file);
});
roomIconRemove.addEventListener('click', () => void removeRoomIcon());
roomInfoPrivate.addEventListener('change', () => updateRoomInfoPrivacy());
roomInfoMembers.addEventListener('click', () => {
  closeModal(roomInfoModal);
  void openMembers();
});
roomInfoSave.addEventListener('click', () => void saveRoomInfo());
roomInfoDelete.addEventListener('click', () => void deleteRoomFromInfo());
searchInput.addEventListener('input', () => scheduleSearch());
mobileNavButton.addEventListener('click', () => {
  if (isTabletLayout()) {
    toggleApertureRoomList();
    return;
  }
  toggleMobileNav();
});
mobileBackdrop.addEventListener('click', () => closeMobileNav());
composerEmoji.addEventListener('click', (event) => {
  event.stopPropagation();
  toggleEmojiPicker();
});
emojiPickerClose.addEventListener('click', () => closeEmojiPicker());
emojiPickerSearch.addEventListener('input', () => {
  state.emojiPickerQuery = emojiPickerSearch.value;
  renderEmojiPicker();
});
document.addEventListener('pointerdown', (event) => {
  const target = event.target;
  if (
    target instanceof Node &&
    document.querySelector('.message.actions-open') &&
    !(target instanceof Element && (target.closest('.message-actions') || target.closest('.message-touch-menu')))
  ) {
    closeMessageActions();
  }
});

document.addEventListener('pointerdown', (event) => {
  if (emojiPicker.hidden) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (emojiPicker.contains(target) || composerEmoji.contains(target)) return;
  closeEmojiPicker();
});
composerAttach.addEventListener('click', () => openUploadModal());
uploadDevice.addEventListener('click', () => {
  closeModal(uploadModal);
  composerFile.click();
});
uploadCamera.addEventListener('click', () => void startCamera());
cameraVideo.addEventListener('loadedmetadata', updateCameraVideoRotation);
cameraVideo.addEventListener('resize', updateCameraVideoRotation);
cameraBack.addEventListener('click', () => {
  stopCamera();
  uploadCameraView.hidden = true;
  uploadChoices.hidden = false;
});
cameraCancel.addEventListener('click', () => closeModal(uploadModal));
cameraShutter.addEventListener('click', () => {
  if (cameraMode === 'video') {
    if (cameraRecorder) stopCameraRecording();
    else startCameraRecording();
  } else {
    void captureCameraPhoto();
  }
});
cameraRetake.addEventListener('click', () => retakeCameraCapture());
cameraUse.addEventListener('click', () => useCameraCapture());
cameraModePhoto.addEventListener('change', () => {
  if (cameraModePhoto.checked) selectCameraMode('photo');
});
cameraModeVideo.addEventListener('change', () => {
  if (cameraModeVideo.checked) selectCameraMode('video');
});
cameraSwitch.addEventListener('click', () => {
  if (cameraRecorder) return;
  cameraFacing = cameraFacing === 'environment' ? 'user' : 'environment';
  void startCamera();
});
composerFile.addEventListener('change', () => {
  const files = [...(composerFile.files ?? [])];
  if (files.length === 0) return;
  if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    showToast(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files at once.`);
    composerFile.value = '';
    closeModal(uploadModal);
    return;
  }
  closeModal(uploadModal);
  void uploadFiles(files);
});
window.addEventListener('resize', () => {
  if (window.innerWidth > 640) closeMobileNav();
  imageViewerResize();
  updateCameraVideoRotation();
  refreshPromptDisclosures();
  updateImagePlaygroundResultPromptDisclosure();
  // A narrower pane re-wraps the draft into more (or fewer) lines than the inline
  // height from the last keystroke allows.
  autosizeComposerInput();
});
window.addEventListener('orientationchange', () => {
  updateCameraVideoRotation();
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-close]')) {
  button.addEventListener('click', () => {
    const modal = button.dataset.close;
    if (modal) closeModal($<HTMLDivElement>(`#${modal}`));
  });
}
for (const modal of [newDmModal, accountModal, userEditModal, adminModal, uploadModal, roomInfoModal, notificationsModal, readByModal, filesModal, filesConfirmModal, pruneModal, pruneConfirmModal, pruneClearConfirmModal, membersModal, addMembersModal, inviteModal, rollbackModal, updateHistoryModal, communityShareModal, communityRemoveModal, imagePlaygroundPruneModal]) {
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeModal(modal);
  });
}

imageViewerClose.addEventListener('click', () => closeImageViewer());
imageViewerZoomOut.addEventListener('click', () =>
  imageViewerZoomBy(1 / IMAGE_VIEWER_ZOOM_STEP),
);
imageViewerZoomIn.addEventListener('click', () =>
  imageViewerZoomBy(IMAGE_VIEWER_ZOOM_STEP),
);
imageViewerFitButton.addEventListener('click', () => imageViewerFitToStage());
imageViewerActual.addEventListener('click', () => imageViewerZoomTo(1));
imageViewerRotateLeft.addEventListener('click', () => imageViewerRotate(-1));
imageViewerRotateRight.addEventListener('click', () => imageViewerRotate(1));
imageViewerStage.addEventListener('click', (event) => {
  if (
    !imageViewerPressedBackdrop ||
    imageViewerDragMoved ||
    event.target !== imageViewerStage
  ) {
    return;
  }
  closeImageViewer();
});
imageViewerStage.addEventListener('pointerdown', imageViewerPointerDown);
imageViewerStage.addEventListener('pointermove', imageViewerPointerMove);
imageViewerStage.addEventListener('pointerup', imageViewerPointerEnd);
imageViewerStage.addEventListener('pointercancel', imageViewerPointerEnd);
imageViewerStage.addEventListener('wheel', imageViewerWheel, { passive: false });
imageViewerStage.addEventListener('dragstart', (event) => event.preventDefault());

document.addEventListener('keydown', (event) => {
  if (handleImageViewerKeydown(event)) return;
  if (event.key !== 'Escape') return;
  if (openMiniProfileState) {
    event.preventDefault();
    closeMiniProfile({ restoreFocus: true });
    return;
  }
  if (!updateWizard.hidden) {
    event.preventDefault();
    closeUpdateWizard();
    return;
  }
  if (!rollbackModal.hidden) {
    event.preventDefault();
    closeModal(rollbackModal);
    return;
  }
  if (!emojiPicker.hidden) {
    closeEmojiPicker();
    return;
  }
  if (openMessageMenu) {
    closeMessageMenu();
    return;
  }
  if (state.forcedPassword) return;
  const anyModalOpen = [...document.querySelectorAll<HTMLElement>('.modal')].some(
    (modal) => !modal.hidden,
  );
  if (state.apertureRoomListOpen && !anyModalOpen) {
    event.preventDefault();
    closeApertureRoomList({ restoreFocus: true });
    return;
  }
  closeAllModals();
  closeUserMenu();
});
document.addEventListener('keydown', apertureRoomListTrapTab);

for (const button of document.querySelectorAll<HTMLButtonElement>('.admin-tab')) {
  button.addEventListener('click', () => {
    const tab = button.dataset.adminTab;
    switchAdminTab(
      tab === 'users'
        ? 'users'
        : tab === 'ai'
          ? 'ai'
          : tab === 'image-playground'
            ? 'image-playground'
            : tab === 'chat'
            ? 'chat'
            : tab === 'emoji'
              ? 'emoji'
              : tab === 'server'
                ? 'server'
                : 'rooms',
    );
  });
}
adminAiSave.addEventListener('click', () => void saveAdminAi());
adminAiSettings.addEventListener('input', () => {
  if (state.adminAi) refreshAiCapabilityUi();
});
adminAiSettings.addEventListener('change', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.type === 'checkbox') {
    const card = target.closest<HTMLElement>('[data-ai-capability]');
    const id = card?.dataset.aiCapability;
    if (
      target.checked &&
      (id === 'AI_Enabled' || id === 'AI_Web_Search_Enabled') &&
      card
    ) {
      const capability = currentAiCapabilityStates()?.[id];
      if (capability && !capability.ready) {
        target.checked = false;
        refreshAiCapabilityUi();
        nudgeAiCapability(id, capability);
        return;
      }
    }
  }
  if (state.adminAi) refreshAiCapabilityUi();
});
adminAiSettings.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const fix = target.closest<HTMLElement>('[data-ai-capability-fix]');
  if (fix) focusAiCapabilityFix(fix.dataset.aiCapabilityFix ?? '');
});
adminImageEnabled.addEventListener('change', () => {
  updateAdminImageCapabilityState();
  setAdminImageStatus('');
});
adminImageUrl.addEventListener('input', () => {
  state.adminImageCheck = undefined;
  updateAdminImageBadge();
  setAdminImageStatus('');
});
adminImageGalleryMax.addEventListener('input', () => setAdminImageStatus(''));
adminImageCheckButton.addEventListener('click', () => void checkAdminImageService());
adminImageSave.addEventListener('click', () => void saveAdminImagePlayground());
/* The workflow editor: any edit marks it unsaved, and the checkpoint box offers the server's list. */
for (const field of adminImageWorkflowFields) {
  field.addEventListener('input', () => {
    wfErrors = [];
    clearWorkflowFieldErrors();
    markWorkflowDirty();
    renderWorkflowIssues();
  });
}
for (const select of [
  adminImageGraph,
  adminImageSampler,
  adminImageScheduler,
  adminImageVae,
] as const) {
  select.addEventListener('change', () => {
    wfErrors = [];
    clearWorkflowFieldErrors();
    markWorkflowDirty();
    renderWorkflowIssues();
  });
}
for (const input of [adminImageWidth, adminImageHeight] as const) {
  input.addEventListener('input', renderWorkflowChips);
}
bindNumberSlider(adminImageSteps, adminImageStepsRange, markWorkflowDirty);
bindNumberSlider(adminImageCfg, adminImageCfgRange, markWorkflowDirty);
bindNumberSlider(adminImageDenoise, adminImageDenoiseRange, markWorkflowDirty);
adminImageCheckpoint.addEventListener('focus', openCheckpointList);
adminImageCheckpoint.addEventListener('click', openCheckpointList);
adminImageCheckpoint.addEventListener('input', () => {
  wfCheckpointQuery = adminImageCheckpoint.value;
  wfCheckpointActive = -1;
  renderCheckpointOptions(true);
});
adminImageCheckpoint.addEventListener('blur', () => {
  const typed = adminImageCheckpoint.value.trim();
  closeCheckpointList();
  if (typed !== '' && typed !== wfShape?.name) void inspectAdminCheckpoint(typed);
});
adminImageCheckpoint.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveCheckpointSelection(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveCheckpointSelection(-1);
  } else if (event.key === 'Enter') {
    const picked = wfCheckpointActive >= 0 ? wfCheckpointMatches[wfCheckpointActive] : undefined;
    if (picked) {
      event.preventDefault();
      void chooseAdminCheckpoint(picked);
    } else {
      closeCheckpointList();
    }
  } else if (event.key === 'Escape') {
    const listWasOpen = !adminImageCheckpointMenu.hidden;
    closeCheckpointList();
    // While the list is open, Escape belongs to the list. Without this the same keypress
    // reaches the document handler and closes the whole admin modal behind it.
    if (listWasOpen) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
});
adminImageRefreshModels.addEventListener('click', () => void refreshAdminImageModels());
adminImageWorkflowSave.addEventListener('click', () => void saveAdminImageWorkflow());
adminImageTestButton.addEventListener('click', () => void testAdminImageWorkflow());
adminImageShapeReread.addEventListener('click', () =>
  void inspectAdminCheckpoint(adminImageCheckpoint.value, true),
);
adminImageRecommendApply.addEventListener('click', applyRecommendedWorkflowSettings);
adminImageNegativeReset.addEventListener('click', resetAdminNegativePrompt);
for (const input of [
  adminCommunityEnabled,
  adminCommunityMembers,
  adminCommunitySort,
  adminCommunityMax,
] as const) {
  input.addEventListener('input', () => setAdminCommunityStatus(''));
}
adminCommunitySave.addEventListener('click', () => void saveAdminCommunityGallery());
chatMediaSave.addEventListener('click', () => void saveAdminChatMedia());
chatTimezoneSave.addEventListener('click', () => void saveAdminTimezone());
chatReadReceiptsSave.addEventListener('click', () => void saveAdminReadReceipts());
chatMarkdownSave.addEventListener('click', () => void saveAdminMarkdown());
emojiSizeApply.addEventListener('click', () => applyCustomEmojiSize());
customEmojiSizeApply.addEventListener('click', () => applyCustomCustomEmojiSize());
pickerCustomEmojiSizeApply.addEventListener('click', () => applyPickerCustomEmojiSize());
adminEmojiAdd.addEventListener('click', () => openAdminEmojiEditor());
adminEmojiSave.addEventListener('click', () => void saveAdminEmoji());
adminEmojiCancel.addEventListener('click', () => resetAdminEmojiEditor());
adminEmojiFile.addEventListener('change', () => {
  const file = adminEmojiFile.files?.[0];
  if (file) previewAdminEmojiFile(file);
  else {
    clearAdminEmojiPreview();
    adminEmojiSelectedFile = undefined;
    renderAdminEmojiPreview();
  }
});
adminEmojiSearch.addEventListener('input', () => {
  state.adminEmojiFilter = adminEmojiSearch.value;
  renderAdminEmoji();
});
adminRestartButton.addEventListener('click', () => void restartServer());
adminUpdateCheck.addEventListener('click', () => void checkForUpdates());
adminUpdateAuto.addEventListener('change', () => {
  void setAutomaticUpdateChecks(adminUpdateAuto.checked);
});
roomAiReset.addEventListener('click', () => void resetRoomAi());
for (const input of roomAiEnabledInputs) {
  input.addEventListener('change', () => {
    renderRoomAiPeople();
    updateRoomAiControls();
  });
}
for (const input of roomAiGatingInputs) {
  input.addEventListener('change', () => updateRoomAiControls());
}
roomAiEffort.addEventListener('change', () => updateRoomAiControls());
roomAiTemp.addEventListener('input', () => updateRoomAiControls());

adminCreateRoom.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(adminCreateRoom);
  void (async () => {
    try {
      const created = await api<{ room: Room }>('/api/admin/rooms', {
        method: 'POST',
        body: JSON.stringify({
          name: String(form.get('name') ?? ''),
          displayName: String(form.get('displayName') ?? ''),
          topic: String(form.get('topic') ?? ''),
          isPrivate: form.get('isPrivate') === 'on',
        }),
      });
      adminCreateRoom.reset();
      showToast(`Room created (${created.room.isPrivate ? 'private' : 'public'}).`);
      await refreshAdmin();
      await loadRooms();
    } catch (error) {
      handleApiError(error, 'could not create the room');
    }
  })();
});

adminCreateUser.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(adminCreateUser);
  void (async () => {
    try {
      await api('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: String(form.get('username') ?? ''),
          displayName: String(form.get('displayName') ?? ''),
          password: String(form.get('password') ?? ''),
          role: String(form.get('role') ?? 'member'),
          requirePasswordChange: form.get('requirePasswordChange') === 'on',
        }),
      });
      adminCreateUser.reset();
      showToast('User created.');
      await refreshAdmin();
    } catch (error) {
      handleApiError(error, 'could not create the user');
    }
  })();
});

window.addEventListener('popstate', () => {
  closeImageViewer({ restoreFocus: false });
  if (isPhoneLayout() && location.pathname === '/') {
    showApertureChatsList();
    return;
  }
  if (location.pathname === '/community-gallery') {
    void openCommunityGallery(false);
    return;
  }
  if (location.pathname === '/image-playground') {
    void openImagePlayground(false);
    return;
  }
  if (location.pathname === '/directory') {
    void openDirectory(false);
    return;
  }
  const room = roomFromPath();
  if (isRoomRoute() && !room) {
    showRoomNotFound();
    return;
  }
  if (room) {
    if (room.id !== state.room?.id || state.directoryOpen) void selectRoom(room, false);
    else if (isPhoneLayout() && state.apertureView !== 'room') setApertureView('room');
    return;
  }
  const landing = landingRoom(state.rooms);
  if (landing) void selectRoom(landing, false);
  else void openDirectory(false);
});

apertureLayout = initLayout();
apertureLayout.subscribe((mode) => applyApertureLayout(mode));
const tabletRoomListQuery = window.matchMedia('(min-width: 980px)');
tabletRoomListQuery.addEventListener('change', (event) => {
  if (event.matches) closeApertureRoomList();
});
appView.dataset.apertureView = state.apertureView;
renderApertureNav();
applyFontSize(loadStoredFontSize());
window.visualViewport?.addEventListener('resize', () => {
  if (!isApertureLayout()) return;
  if (!(document.activeElement === composerInput || composer.contains(document.activeElement))) return;
  requestAnimationFrame(() => {
    if (followLatest || isNearBottom()) scrollToBottom();
  });
});
updateImagePlaygroundCounter();
updateImagePlaygroundChrome();
updateImagePlaygroundControls();

void refreshSidebarVersion();

void (async () => {
  try {
    const response = await api<
      {
        user: PublicUser;
        states?: UserState[];
        detailedReadReceipts?: boolean;
        markdownEnabled?: boolean;
        pendingRegistrations?: number;
      } & AccountSecurity
    >('/api/me');
    await startApp(response.user, response.states ?? [], {
      mustChangePassword: response.mustChangePassword,
      recoveryCodesRemaining: response.recoveryCodesRemaining,
    }, {
      detailedReadReceipts: response.detailedReadReceipts ?? true,
      markdownEnabled: response.markdownEnabled ?? true,
    }, response.pendingRegistrations ?? 0);
  } catch {
    showLogin();
  }
})();
