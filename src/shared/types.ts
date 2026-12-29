import type { EmojiDisplaySize } from './emoji.js';
import type { CommunityGalleryEvent } from './community-gallery.js';

export type Role = 'admin' | 'member';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  avatarColor: string;
  /** Custom avatar served from /api/users/:id/avatar; null means the stock initial. */
  avatarUrl?: string | null;
}

/**
 * Administrative view of an account. Public profile fields plus the two facts only an
 * admin (or the account owner) needs: whether a password change is pending and how
 * many unused recovery codes remain.
 */
export interface AdminUser extends PublicUser {
  mustChangePassword: boolean;
  recoveryCodesRemaining: number;
  /** ISO time when the login-failure lockout ends, or null when not locked. */
  loginLockedUntil?: string | null;
}

/** Password/recovery state returned to the signed-in account. */
export interface AccountSecurity {
  mustChangePassword: boolean;
  recoveryCodesRemaining: number;
}

/** User-chosen and automatic presence share these three states. */
export type PresenceStatus = 'online' | 'away' | 'offline';

/**
 * A user's public account state plus live presence. `status` is effective (derived from
 * connections, activity and the manual choice); `manualStatus` is what the account modal
 * stores. A manual `online` still falls to `away` after five idle minutes.
 */
export interface UserState {
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  avatarColor: string;
  avatarUrl?: string | null;
  status: PresenceStatus;
  manualStatus: PresenceStatus;
  statusText: string | null;
  lastActiveAt: string | null;
}

export interface Room {
  id: string;
  name: string;
  displayName: string;
  kind: 'channel' | 'dm';
  topic: string | null;
  isPrivate: boolean;
  /** Custom icon served from /api/rooms/:id/icon; null means the stock letter. */
  iconUrl: string | null;
  /** false for a public channel the viewer has not joined yet. */
  joined: boolean;
  createdBy: string;
  isFavorite: boolean;
  createdAt: string;
  unreadCount: number;
  mentionCount: number;
  /** The viewer's last read marker; drives the first-unread divider. */
  lastReadAt: string | null;
  lastMessageAt: string | null;
  /**
   * Plain-text preview of the latest non-deleted message. Attachment-only
   * messages use "Photo", "Video" or "File". Truncated server-side.
   */
  lastMessagePreview?: string | null;
  /** Display name (or alias) of the latest message's author; null when there is none. */
  lastMessageAuthor?: string | null;
  otherUser: PublicUser | null;
}

export interface RoomWithCounts extends Room {
  memberCount: number;
  messageCount: number;
}

/**
 * One row of the admin room list. Direct messages carry their participant identities
 * so an administrator can tell identical "Direct message" rows apart before acting.
 */
export interface AdminRoomSummary extends RoomWithCounts {
  participants?: PublicUser[];
}

/** One row of the Members modal: the public profile, live presence and whether they own the room. */
export interface RoomMember extends UserState {
  isOwner: boolean;
}

/** Everything the Members modal needs for one room. */
export interface RoomMembersSurface {
  room: Room;
  members: RoomMember[];
  total: number;
  /** True for a channel creator or an admin; DMs and plain members get false. */
  canManage: boolean;
}

/** A freshly created invite link. The token is in `path` and is never stored in the clear. */
/** One channel row on the Directory page: the room facts plus its current member count. */
export interface DirectoryChannel extends Room {
  memberCount: number;
}

/**
 * The Directory page's one read. `hasNew` is per viewer: a channel available to them was
 * created after their last Directory visit, or after their account was created.
 */
export interface DirectorySnapshot {
  channels: DirectoryChannel[];
  hasNew: boolean;
}

export interface RoomInviteLink {
  path: string;
  expiresAt: string;
}

/** The room facts an invite landing page may show before the person joins. */
export interface InviteRoom {
  id: string;
  name: string;
  displayName: string;
  kind: 'channel' | 'dm';
  topic: string | null;
  isPrivate: boolean;
  memberCount: number;
}

/** What a signed-in person sees when they open a room invite link. */
export interface InviteContext {
  room: InviteRoom;
  alreadyMember: boolean;
  expiresAt: string;
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
}

export interface MessageAuthor {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  avatarColor: string;
  avatarUrl?: string | null;
}

export interface MessageMention {
  id: string;
  username: string;
  displayName: string;
}

export interface MessageAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  url: string;
}

export interface Message {
  id: string;
  roomId: string;
  body: string;
  alias?: string | null;
  avatarUrl?: string | null;
  createdAt: string;
  editedAt: string | null;
  author: MessageAuthor;
  mentions: MessageMention[];
  /** In selection order; a message may carry up to ten. */
  attachments: MessageAttachment[];
  /** The first attachment, kept for clients that predate multi-file messages. */
  attachment: MessageAttachment | null;
  /** True when every current human member has read up to this message. */
  readByEveryone: boolean;
}

/** One row of the Detailed Read Receipts Read by list. */
export interface MessageReceipt {
  user: PublicUser;
  readAt: string;
}

export interface SearchHit {
  message: Message;
  room: {
    id: string;
    name: string;
    displayName: string;
    kind: 'channel' | 'dm';
  };
}

/**
 * One person who has messages in a room, with how many. The prune filter offers these
 * authors rather than the full directory: an account that left (or was deleted) keeps
 * its messages, so its name must stay available to the person cleaning up.
 */
export interface PruneAuthor {
  id: string;
  username: string;
  displayName: string;
  avatarColor: string;
  avatarUrl?: string | null;
  count: number;
}

/** Everything the Prune Messages modal needs to render its filter. */
export interface PruneSurface {
  room: {
    id: string;
    displayName: string;
    kind: 'channel' | 'dm';
  };
  canPrune: boolean;
  /** Non-deleted messages in the room, before any filter. */
  messageCount: number;
  authors: PruneAuthor[];
}

/** The result of a prune preview (dry run) or a real prune. */
export interface PruneResult {
  roomId: string;
  /** Messages deleted, or messages whose attachments were removed when `filesOnly`. */
  count: number;
  /** Attachment files removed; one message can carry several. */
  files: number;
  preview: boolean;
}

export interface UploadInfo {
  id: string;
  roomId: string;
  filename: string;
  mime: string;
  size: number;
  url: string;
}

/**
 * One attachment in the channel Files modal. `messageId` is null for an upload the composer
 * never turned into a message; those abandoned files are exactly what the manager can clean up.
 * `canDelete` is viewer-specific: a member may delete their own files, a channel creator or an
 * admin may delete any file in the room.
 */
export interface ChannelFile {
  id: string;
  filename: string;
  mime: string;
  size: number;
  createdAt: string;
  url: string;
  messageId: string | null;
  author: MessageAuthor;
  canDelete: boolean;
}

/** Filesystem and channel footprint for the disk meter above the list. */
export interface DiskUsage {
  /** Filesystem size in bytes. */
  totalBytes: number;
  /** Bytes in use across the whole volume, including files Inumio does not own. */
  usedBytes: number;
  /** Bytes available to this process on the volume. */
  freeBytes: number;
}

/** Everything the channel Files modal needs to render. */
export interface ChannelFilesSurface {
  room: {
    id: string;
    displayName: string;
    kind: 'channel' | 'dm';
  };
  files: ChannelFile[];
  /** True when the viewer is an admin or the creator of a channel. */
  canManageAll: boolean;
  /** Null when the host filesystem did not report usage. */
  disk: DiskUsage | null;
  /** Sum of this room's file sizes. */
  channelBytes: number;
}

/** Viewer-independent room fields, safe to fan out to every connected client. */
export interface RoomUpdate {
  id: string;
  displayName: string;
  topic: string | null;
  isPrivate: boolean;
  iconUrl: string | null;
}

/** What the account decides about desktop notifications, stored per user. */
export interface NotificationSettings {
  /** Master switch. The browser permission is separate and lives in the browser. */
  desktopEnabled: boolean;
  /** Account-wide default for rooms that have not overridden it. */
  alertLevel: 'all' | 'mentions' | 'none';
  /** One of the ids in the shared sound catalog, or `none` for silence. */
  sound: string;
  /** Playback volume, 0-100. */
  volume: number;
}

/**
 * Per-room override stored on the membership. `default` defers to the account level;
 * `mute` silences the room.
 */
export type RoomNotificationLevel = 'default' | 'all' | 'mentions' | 'mute';

/** A room plus the level the viewer chose and the level that actually applies. */
export interface RoomNotificationSetting {
  roomId: string;
  displayName: string;
  kind: 'channel' | 'dm';
  level: RoomNotificationLevel;
  effective: 'all' | 'mentions' | 'none';
}

/** Why a notification fired. */
export type NotificationReason = 'dm' | 'mention' | 'all';

/** One row of the recent-notifications list, joined for display. */
export interface NotificationRecord {
  id: string;
  roomId: string;
  roomName: string;
  roomKind: 'channel' | 'dm';
  messageId: string;
  authorName: string;
  excerpt: string;
  reason: NotificationReason;
  createdAt: string;
  readAt: string | null;
}

/**
 * The frame a recipient's socket receives. Sound and volume are deliberately absent: they
 * are the recipient's own settings, which the client already holds.
 */
export interface NotificationPayload {
  id: string;
  roomId: string;
  roomName: string;
  roomKind: 'channel' | 'dm';
  messageId: string;
  authorName: string;
  /** Message body with whitespace collapsed, capped at 200 characters. */
  excerpt: string;
  reason: NotificationReason;
  createdAt: string;
}

/**
 * One admin-managed custom emoji. The wire URL is versioned so a replaced file does not
 * stay in a browser cache; the primary name and every alias resolve to this row.
 */
export interface CustomEmoji {
  id: string;
  name: string;
  aliases: string[];
  url: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  extension: 'png' | 'jpg' | 'webp' | 'gif';
  size: number;
  width: number | null;
  height: number | null;
  animated: boolean;
  createdAt: string;
  updatedAt: string;
  /** Standard shortcodes this custom emoji shadows; present in admin reads. */
  standardConflicts?: string[];
}

/** Who put their name in a room's typing line. */
export type TypingSource = 'user' | 'agent' | 'image';

/** One actor currently typing in a room. The wire intentionally carries no user id. */
export interface TypingUser {
  username: string;
  source: TypingSource;
}

/** A full snapshot of a room's typing line; the server owns the truth. */
export interface TypingState {
  roomId: string;
  users: TypingUser[];
}

/** A lease on a typing indicator. `end` is idempotent. */
export interface TypingHandle {
  touch(): void;
  end(): void;
}

/** The server-side entry point the AI lanes use to start and keep a typing lease. */
export interface TypingController {
  begin(
    roomId: string,
    actor: Pick<PublicUser, 'id' | 'username'>,
    source: TypingSource,
  ): TypingHandle;
}

export interface SocketEvent {
  type:
    | 'ready'
    | 'subscribed'
    | 'message'
    | 'message_updated'
    | 'message_deleted'
    | 'messages_pruned'
    | 'read_point'
    | 'read_receipts_changed'
    | 'markdown_changed'
    | 'files_changed'
    | 'room_updated'
    | 'room_deleted'
    | 'rooms_changed'
    | 'presence'
    | 'typing'
    | 'user_deleted'
    | 'emoji_changed'
    | 'emoji_display_changed'
    | 'notification'
    | 'registrations_changed'
    | 'community_gallery_changed'
    | 'update_available'
    | 'pong'
    | 'error';
  message?: Message;
  messageId?: string;
  user?: PublicUser;
  states?: UserState[];
  state?: UserState;
  roomId?: string;
  room?: RoomUpdate;
  /** Set by `messages_pruned`: how many messages (or attachments) one prune removed. */
  count?: number;
  /** Set by `user_deleted`: the tombstoned account the client must forget. */
  userId?: string;
  username?: string;
  /** Set by `emoji_changed`: the created/updated row, or just the removed id. */
  emoji?: CustomEmoji;
  emojiId?: string;
  /** Set by `emoji_display_changed`: the workspace's new emoji boxes. */
  emojiDisplay?: EmojiDisplaySize;
  detail?: string;
  /** Set by `typing`: the full current line for one room. */
  typing?: TypingState;
  /** Set by `read_point`: the room's current minimum human last-seen, or null. */
  readPoint?: string | null;
  /** Set by `read_receipts_changed`: the Detailed Read Receipts switch. */
  detailedReadReceipts?: boolean;
  /** Set by `ready`/`markdown_changed`: whether chat messages render Markdown. */
  markdownEnabled?: boolean;
  /** Set by `notification`: delivered to one recipient's sockets only. */
  notification?: NotificationPayload;
  /** Set by `registrations_changed`: admin-only queue count and public switch. */
  pendingRegistrations?: number;
  registrationEnabled?: boolean;
  /** Set by `community_gallery_changed`: what changed, and whether it is available. */
  communityGallery?: CommunityGalleryEvent;
  /** Set by `update_available`: a newer signed release was found for administrators. */
  updateVersion?: string;
  updateReleaseId?: string;
}
