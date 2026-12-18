import crypto from 'node:crypto';
import { hashPassword } from '../server/auth.js';
import type { DB } from '../server/db.js';
import { createUser } from '../server/store.js';
import {
  defaultAiBotIdentity,
  findAiBotRow,
  markAiBot,
} from '../server/bot-identity.js';
import { AI_BOT_DISPLAY_NAME, AI_BOT_USERNAME } from '../shared/ai.js';
import { agentHandleFromName } from '../shared/ai-agent.js';
import type { PublicUser } from '../shared/types.js';
import { getAiSettingOverrides } from './store.js';

export { AI_BOT_DISPLAY_NAME, AI_BOT_USERNAME };

export interface AiAgentIdentity {
  exists: boolean;
  username: string;
  displayName: string;
}

/**
 * The identity the operator configured for the assistant: the live bot account when it
 * exists, otherwise a saved display name, otherwise the Inumio/@inumio fallback.
 * User-facing copy must use this instead of a historical seed name.
 */
export function resolveAiAgentIdentity(db: DB): AiAgentIdentity {
  const row = findAiBotRow(db);
  const overrides = getAiSettingOverrides(db);
  const configuredName =
    typeof overrides.AI_Bot_Display_Name === 'string' ? overrides.AI_Bot_Display_Name.trim() : '';
  if (row) {
    return {
      exists: true,
      displayName: row.display_name.trim() || AI_BOT_DISPLAY_NAME,
      username: row.username,
    };
  }
  if (configuredName) {
    return {
      exists: false,
      displayName: configuredName,
      username: agentHandleFromName(configuredName) || AI_BOT_USERNAME,
    };
  }
  const fallback = defaultAiBotIdentity(db);
  return { exists: false, displayName: fallback.displayName, username: fallback.username };
}

/** The app's bot user. Created once; the random password is never used for login. */
export async function ensureAiBot(db: DB): Promise<PublicUser> {
  const existing = findAiBotRow(db);
  if (existing) {
    if (existing.is_bot !== 1) markAiBot(db, existing.id);
    return {
      id: existing.id,
      username: existing.username,
      displayName: existing.display_name,
      role: existing.role,
      avatarColor: existing.avatar_color,
    };
  }
  const identity = defaultAiBotIdentity(db);
  return createUser(db, {
    username: identity.username,
    displayName: identity.displayName,
    passwordHash: await hashPassword(crypto.randomBytes(24).toString('base64url')),
    role: 'member',
    avatarColor: '#1D74F5',
    isBot: true,
  });
}
