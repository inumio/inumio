/**
 * The AI bot's default account identity.
 *
 * The live handle follows the name chosen in the setup wizard, so these values are the
 * seed for the account and the wire name used before the bot exists. The server marks the
 * bot row separately and resolves its current username from the account; the display name
 * is only the seed, because an admin may rename the live user and the gate reads that name.
 * The fallback follows the app's own name and is deliberately not a historical bot name.
 */
export const AI_BOT_USERNAME = 'inumio';
export const AI_BOT_DISPLAY_NAME = 'Inumio';
/** The one username no person may claim; it belongs to the workspace AI agent. */
export const AI_BOT_RESERVED_USERNAME_MESSAGE =
  'That username is reserved for the workspace assistant.';
export function isReservedAiBotUsername(value: string): boolean {
  return value.trim().toLowerCase() === AI_BOT_USERNAME;
}
/** The name the assistant is told it speaks as in its system prompt. */
export const AI_ASSISTANT_NAME = 'Inumio Intelligence';
