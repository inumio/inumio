import type { DB } from './db.js';
import {
  DEFAULT_EMOJI_DISPLAY,
  EMOJI_DISPLAY_MAX,
  EMOJI_DISPLAY_MIN,
  emojiDisplaySize,
  type EmojiDisplaySize,
} from '../shared/emoji.js';

const KEY = 'emoji_display';

/**
 * The workspace's emoji box in chat messages. This is a display setting, not a message
 * property: every client applies the same width/height to `.message-body .emoji`, while the
 * picker and typeahead keep their own fixed preview sizes.
 */
export function getEmojiDisplaySize(db: DB): EmojiDisplaySize {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY) as
    | { value: string }
    | undefined;
  if (!row) return DEFAULT_EMOJI_DISPLAY;
  try {
    const parsed = JSON.parse(row.value) as {
      width?: unknown;
      height?: unknown;
      customWidth?: unknown;
      customHeight?: unknown;
    };
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    // A row written before the custom lever existed had one box for both sets.
    const customWidth = parsed.customWidth === undefined ? width : Number(parsed.customWidth);
    const customHeight = parsed.customHeight === undefined ? height : Number(parsed.customHeight);
    const valid = (value: number): boolean =>
      Number.isInteger(value) && value >= EMOJI_DISPLAY_MIN && value <= EMOJI_DISPLAY_MAX;
    if (valid(width) && valid(height) && valid(customWidth) && valid(customHeight)) {
      return emojiDisplaySize(width, height, customWidth, customHeight);
    }
  } catch {
    // A corrupt row falls back to Medium instead of breaking every message render.
  }
  return DEFAULT_EMOJI_DISPLAY;
}

export interface EmojiDisplaySave {
  display?: EmojiDisplaySize;
  errors: string[];
}

export function saveEmojiDisplaySize(
  db: DB,
  input: Record<string, unknown>,
  userId: string,
  at = new Date().toISOString(),
): EmojiDisplaySave {
  const current = getEmojiDisplaySize(db);
  const errors: string[] = [];
  const dimension = (
    key: 'width' | 'height' | 'customWidth' | 'customHeight',
    fallback: number,
  ): number => {
    const value = input[key];
    if (value === undefined) return fallback;
    const number = typeof value === 'number' ? value : Number(value);
    if (
      !Number.isInteger(number) ||
      number < EMOJI_DISPLAY_MIN ||
      number > EMOJI_DISPLAY_MAX
    ) {
      errors.push(
        `${key} must be a whole number between ${EMOJI_DISPLAY_MIN} and ${EMOJI_DISPLAY_MAX} pixels`,
      );
      return fallback;
    }
    return number;
  };
  const width = dimension('width', current.width);
  const height = dimension('height', current.height);
  const customWidth = dimension('customWidth', current.customWidth);
  const customHeight = dimension('customHeight', current.customHeight);
  if (errors.length > 0) return { errors };
  const display = emojiDisplaySize(width, height, customWidth, customHeight);
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(KEY, JSON.stringify({ width, height, customWidth, customHeight }), at, userId);
  return { display, errors: [] };
}
