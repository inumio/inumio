import type { DB } from './db.js';

export type MediaCategory = 'image' | 'video' | 'text' | 'other';

export interface ChatMediaSettings {
  allowImages: boolean;
  allowVideo: boolean;
  allowText: boolean;
  /** Recompress images stored from chat uploads and new Image Playground work. */
  optimizeImages: boolean;
  /** Maximum attachment size rendered inline. Larger files show as a file card. */
  maxEmbedBytes: number;
  /** Workspace upload ceiling, bounded by the operator's server ceiling. */
  maxUploadBytes: number;
}

const KEY = 'chat_media';
const DEFAULT_MAX_EMBED = 5 * 1024 * 1024;
export const DEFAULT_MAX_UPLOAD = 10 * 1024 * 1024;
const MAX_EMBED = 100 * 1024 * 1024;

const TEXT_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/x-httpd-php',
  'application/x-sh',
  'application/sql',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.csv', '.tsv', '.log', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.js', '.mjs', '.cjs', '.ts',
  '.tsx', '.jsx', '.css', '.html', '.htm', '.sh', '.bash', '.py', '.rb', '.go',
  '.rs', '.java', '.c', '.h', '.cpp', '.sql', '.env',
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.svg']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.ogg']);

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : undefined;
}

function ceilingOf(value: number | undefined): number {
  const parsed = nonNegativeInteger(value);
  return parsed === undefined ? Number.MAX_SAFE_INTEGER : parsed;
}

function defaults(maxUploadBytes: number): ChatMediaSettings {
  return {
    allowImages: true,
    allowVideo: true,
    allowText: true,
    optimizeImages: false,
    maxEmbedBytes: Math.min(DEFAULT_MAX_EMBED, maxUploadBytes),
    maxUploadBytes,
  };
}

/**
 * `maxUploadCeilingBytes` is the operator's MAX_UPLOAD_BYTES ceiling. The workspace
 * upload limit never exceeds it, and inline embeds never exceed the upload limit.
 */
export function getChatMediaSettings(
  db: DB,
  maxUploadCeilingBytes = Number.MAX_SAFE_INTEGER,
): ChatMediaSettings {
  const ceiling = ceilingOf(maxUploadCeilingBytes);
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY) as
    | { value: string }
    | undefined;
  if (!row) return defaults(Math.min(DEFAULT_MAX_UPLOAD, ceiling));
  try {
    const parsed = JSON.parse(row.value) as Partial<ChatMediaSettings>;
    const storedEmbed = nonNegativeInteger(parsed.maxEmbedBytes);
    const storedUpload = nonNegativeInteger(parsed.maxUploadBytes);
    // A workspace saved before the upload knob existed may have an embed size above
    // the 10 MB default. Keep that value reachable by raising the new upload limit
    // with it instead of silently shrinking the workspace.
    const upload = Math.min(ceiling, storedUpload ?? Math.max(DEFAULT_MAX_UPLOAD, storedEmbed ?? 0));
    return {
      allowImages: parsed.allowImages !== false,
      allowVideo: parsed.allowVideo !== false,
      allowText: parsed.allowText !== false,
      optimizeImages: parsed.optimizeImages === true,
      maxEmbedBytes: Math.min(MAX_EMBED, upload, storedEmbed ?? DEFAULT_MAX_EMBED),
      maxUploadBytes: upload,
    };
  } catch {
    return defaults(Math.min(DEFAULT_MAX_UPLOAD, ceiling));
  }
}

export interface ChatMediaSave {
  settings?: ChatMediaSettings;
  errors: string[];
}

export function saveChatMediaSettings(
  db: DB,
  input: Record<string, unknown>,
  userId: string,
  at = new Date().toISOString(),
  maxUploadCeilingBytes = Number.MAX_SAFE_INTEGER,
): ChatMediaSave {
  const ceiling = ceilingOf(maxUploadCeilingBytes);
  const current = getChatMediaSettings(db, ceiling);
  const errors: string[] = [];
  const bool = (key: keyof ChatMediaSettings, fallback: boolean): boolean => {
    const value = input[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') {
      errors.push(`${key} must be a boolean`);
      return fallback;
    }
    return value;
  };
  const allowImages = bool('allowImages', current.allowImages);
  const allowVideo = bool('allowVideo', current.allowVideo);
  const allowText = bool('allowText', current.allowText);
  const optimizeImages = bool('optimizeImages', current.optimizeImages);
  let maxUploadBytes = current.maxUploadBytes;
  if (input.maxUploadBytes !== undefined) {
    const value = input.maxUploadBytes;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > ceiling
    ) {
      errors.push(`maxUploadBytes must be a number between 0 and ${ceiling}`);
    } else {
      maxUploadBytes = value;
    }
  }
  let maxEmbedBytes = current.maxEmbedBytes;
  if (input.maxEmbedBytes !== undefined) {
    // Never coerce an empty or textual value to 0: 0 is an explicit "disable embeds"
    // choice, not the meaning of a missing field.
    const value = input.maxEmbedBytes;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_EMBED
    ) {
      errors.push(`maxEmbedBytes must be a number between 0 and ${MAX_EMBED}`);
    } else {
      maxEmbedBytes = value;
    }
  }
  if (errors.length === 0 && maxEmbedBytes > maxUploadBytes) {
    errors.push(`maxEmbedBytes must not exceed maxUploadBytes (${maxUploadBytes})`);
  }
  if (errors.length > 0) return { errors };
  const settings = {
    allowImages,
    allowVideo,
    allowText,
    optimizeImages,
    maxEmbedBytes,
    maxUploadBytes,
  };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(KEY, JSON.stringify(settings), at, userId);
  return { settings, errors: [] };
}

function extensionOf(filename: string): string {
  const base = filename.toLowerCase();
  const index = base.lastIndexOf('.');
  return index >= 0 ? base.slice(index) : '';
}

/** The category used by the upload gate. MIME wins; a generic MIME falls back to extension. */
export function mediaCategory(mime: string, filename: string): MediaCategory {
  const type = mime.split(';')[0]!.trim().toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('text/') || TEXT_MIMES.has(type)) return 'text';
  if (type === 'application/octet-stream' || !type) {
    const ext = extensionOf(filename);
    if (IMAGE_EXTENSIONS.has(ext)) return 'image';
    if (VIDEO_EXTENSIONS.has(ext)) return 'video';
    if (TEXT_EXTENSIONS.has(ext)) return 'text';
  }
  return 'other';
}

export function mediaAllowed(settings: ChatMediaSettings, category: MediaCategory): boolean {
  if (category === 'image') return settings.allowImages;
  if (category === 'video') return settings.allowVideo;
  if (category === 'text') return settings.allowText;
  return false;
}

export function mediaCategoryLabel(category: MediaCategory): string {
  return category === 'image' ? 'images' : category === 'video' ? 'video' : category === 'text' ? 'text files' : 'this file type';
}
