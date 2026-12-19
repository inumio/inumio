import type { DB } from './db.js';

/**
 * Workspace switch for Markdown rendering in chat. It is presentation-only:
 * the message body is stored and validated unchanged, and each client decides
 * whether to parse it. The default is on because the composer has always
 * rendered the basic emphasis and link forms.
 */
export const MARKDOWN_SETTING_KEY = 'chat_markdown';

export function markdownEnabled(db: DB): boolean {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(MARKDOWN_SETTING_KEY) as
    | { value: string }
    | undefined;
  if (!row) return true;
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (typeof parsed === 'boolean') return parsed;
  } catch {
    // Fall through to the plain-text form used by older rows.
  }
  return row.value !== 'false' && row.value !== '0';
}

export function saveMarkdownEnabled(
  db: DB,
  enabled: boolean,
  userId: string,
  at = new Date().toISOString(),
): void {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(MARKDOWN_SETTING_KEY, JSON.stringify(enabled), at, userId);
}
