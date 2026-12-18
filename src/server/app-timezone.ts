import type { DB } from './db.js';
import { DEFAULT_TIMEZONE, isValidTimezone } from '../shared/timezone.js';

/** The workspace clock, stored in app_settings and set during first-run setup. */
export const APP_TIMEZONE_KEY = 'workspace_timezone';
const AI_SETTINGS_KEY = 'ai';

function storedValue(db: DB): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(APP_TIMEZONE_KEY) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (typeof parsed === 'string' && isValidTimezone(parsed)) return parsed;
  } catch {
    // Older or hand-written rows may be plain text.
  }
  return isValidTimezone(row.value) ? row.value : null;
}

/**
 * Before this setting existed the AI timezone was the only zone an operator could set.
 * Keep it as the fallback so an existing installation keeps its clock until the
 * workspace timezone is explicitly chosen.
 */
function legacyAiTimezone(db: DB): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(AI_SETTINGS_KEY) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    return typeof parsed.AI_Timezone === 'string' && isValidTimezone(parsed.AI_Timezone)
      ? parsed.AI_Timezone
      : null;
  } catch {
    return null;
  }
}

export function getAppTimezone(db: DB): string {
  return storedValue(db) ?? legacyAiTimezone(db) ?? DEFAULT_TIMEZONE;
}

export interface AppTimezoneSave {
  timezone?: string;
  errors: string[];
}

export function saveAppTimezone(
  db: DB,
  input: unknown,
  userId: string,
  at = new Date().toISOString(),
): AppTimezoneSave {
  if (!isValidTimezone(input)) {
    return { errors: ['timezone must be an IANA timezone name'] };
  }
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(APP_TIMEZONE_KEY, JSON.stringify(input), at, userId);
  return { timezone: input, errors: [] };
}
