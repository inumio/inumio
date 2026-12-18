import type { DB } from './db.js';
import type { UserRow } from './store.js';
import { AI_BOT_DISPLAY_NAME, AI_BOT_USERNAME } from '../shared/ai.js';

/**
 * Find the workspace assistant's account. The stable marker is `users.is_bot`, so a
 * renamed handle keeps the same account, messages and mention ledger. Migration 023 marks
 * the legacy default account; every new bot row is flagged at creation. A human account
 * that happens to share the default handle must never be mistaken for the bot.
 */
export function findAiBotRow(db: DB): UserRow | undefined {
  return db
    .prepare(
      'SELECT * FROM users WHERE is_bot = 1 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1',
    )
    .get() as UserRow | undefined;
}

export interface DefaultAiBotIdentity {
  username: string;
  displayName: string;
}

/**
 * The identity a brand-new bot will receive when the operator has not chosen a name.
 * The app name is the default, but a human who already owns that handle is never
 * commandeered: the bot gets a numbered variant of the same identity instead.
 */
export function defaultAiBotIdentity(db: DB): DefaultAiBotIdentity {
  const taken = (username: string): boolean =>
    Boolean(
      db
        .prepare(
          'SELECT 1 FROM users WHERE username_lower = ? AND deleted_at IS NULL LIMIT 1',
        )
        .get(username.toLowerCase()),
    );
  if (!taken(AI_BOT_USERNAME)) {
    return { username: AI_BOT_USERNAME, displayName: AI_BOT_DISPLAY_NAME };
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const username = `${AI_BOT_USERNAME}-${suffix}`;
    if (!taken(username)) {
      return { username, displayName: `${AI_BOT_DISPLAY_NAME} ${suffix}` };
    }
  }
  throw new Error('no free username is available for the default AI agent');
}

export function aiBotId(db: DB): string | null {
  return findAiBotRow(db)?.id ?? null;
}

/** Mark an existing legacy assistant row as the bot account. */
export function markAiBot(db: DB, userId: string): void {
  db.prepare('UPDATE users SET is_bot = 1 WHERE id = ? AND deleted_at IS NULL').run(userId);
}
