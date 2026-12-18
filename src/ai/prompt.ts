import type { PublicUser } from '../shared/types.js';
import { AI_ASSISTANT_NAME } from '../shared/ai.js';
import { botMentionNames } from './gate.js';

/**
 * The room transcript gives every human turn a speaker label (`Alex: …`). That is
 * useful, and the assistant's own turns must not copy the pattern: the chat app
 * already shows the bot's name beside each message. Without this rule the model
 * starts replying `Inumio: …`, sometimes repeating the label because old bot
 * messages in the transcript carried it too.
 */
export const REPLY_STYLE_INSTRUCTION =
  'Write only the reply body. The chat app already shows your name beside the message, ' +
  'so never start with your own name, a speaker label, or any name followed by a colon.';

/** The shared system prompt for the conversational and search lanes. */
export function assistantSystemPrompt(
  roomName: string,
  time: string,
  answerInstruction = 'Answer in Markdown, concisely, from the room context.',
): string {
  return (
    `You are ${AI_ASSISTANT_NAME}, the assistant in the Inumio chat workspace. ` +
    `${answerInstruction} Do not invent facts. ${REPLY_STYLE_INSTRUCTION} ` +
    `The current room is #${roomName}. The current date and time is ${time}.`
  );
}

/**
 * Every name the assistant may use for itself: its live username and display name,
 * the configured mention names, and the name in its system prompt.
 */
export function assistantReplyNames(bot: PublicUser, extraAliases = ''): string[] {
  return botMentionNames(bot, [extraAliases, AI_ASSISTANT_NAME].filter(Boolean).join(','));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove one or more leading self-labels from a reply (`Inumio:`, `inumio:`,
 * `**Inumio:**`, `Assistant:`, `Inumio Intelligence:`). Only the *start* of the message is
 * touched, and the label must be one of the bot's own names followed by a colon;
 * ordinary prose that happens to contain the name is left alone. The prefix
 * stripping is idempotent, so a stored turn that already picked up the label is
 * cleaned again when it next enters the room context.
 */
export function stripSpeakerPrefix(content: string, names: string[]): string {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length || a.localeCompare(b),
  );
  if (unique.length === 0) return content.trim();
  const alternation = unique.map(escapeRegExp).join('|');
  const pattern = new RegExp(
    `^\\s*(?<mark>\\*\\*|__|\\*|_|~~|~|\`)?\\s*@?(?:${alternation})\\s*(?:\\k<mark>)?\\s*[:：]+\\s*(?:\\k<mark>)?\\s*`,
    'i',
  );
  let text = content;
  while (pattern.test(text)) {
    const next = text.replace(pattern, '');
    if (next === text) break;
    text = next;
  }
  return text.trim();
}

/** The current wall clock in the configured zone, for the model's context line. */
export function currentTimeText(timezone: string, now = new Date()): string {
  const zone = timezone || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(now);
  }
}
