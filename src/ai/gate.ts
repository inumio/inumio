import type { Message, PublicUser, Room } from '../shared/types.js';
import type { RoomAiState } from './room-state.js';

export type PromptKind = 'explicit' | 'plain';
export type GateReason =
  | 'master_off'
  | 'own_message'
  | 'empty'
  | 'room_disabled'
  | 'addressed_elsewhere'
  | 'explicit_intent'
  | 'default_disabled'
  | 'room_gated'
  | 'not_allowlisted'
  | 'quiet_hours'
  | 'gateless_member';

export interface GateInput {
  masterEnabled: boolean;
  room: Room;
  state: RoomAiState;
  message: Message;
  bot: PublicUser;
  aliases: string;
  quietNow: boolean;
}

export interface GateDecision {
  answer: boolean;
  reason: GateReason;
  explicit: boolean;
}

/** Fenced and inline code, removed so a name in a sample is not a prompt. */
const FENCED_CODE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const INLINE_CODE = /`[^`\n]+`/g;
const UNTERMINATED_FENCE = /(?:```|~~~)[\s\S]*$/;

/**
 * The message as the mention matcher should read it. A name inside code is an example,
 * not an address, so the spans become a space — `in` + `x` + `umio` must not become
 * `inumio` and start matching. An unterminated fence swallows the rest, which is how the
 * client renders it; an unterminated single backtick is left alone, because so is the
 * client's.
 */
export function stripCode(text: string): string {
  if (!text) return '';
  return text
    .replace(FENCED_CODE, ' ')
    .replace(UNTERMINATED_FENCE, ' ')
    .replace(INLINE_CODE, ' ');
}

const WORD_CHAR = /[a-z0-9._-]/i;
const TRAILING_PUNCTUATION = /[.,;:!?'"()[\]{}<>»”’…]+$/;
const ADDRESS_SCHEME = /[a-z][a-z0-9+.-]*:\/\//i;
const ADDRESS_EMAIL = /^[^\s@]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,63}$/i;
/** A host's final label is lowercase, which is what keeps `Inumio.Then` prose and `inumio.net` a link. */
const ADDRESS_HOST =
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#]\S*)?$/;

/**
 * Whether one whitespace-delimited token is an address rather than a name being spoken.
 * A bot username can look like the instance's domain (`inumio`), so a pasted link
 * would otherwise read as a bare mention. This is the same guard the old app had for the
 * `inumio.net` bug, narrowed to what a chat message actually pastes: a URL, an e-mail, or
 * a lowercase-TLD host.
 */
export function isAddressToken(token: string): boolean {
  const bare = token.replace(TRAILING_PUNCTUATION, '');
  if (!bare) return false;
  const lower = bare.toLowerCase();
  return (
    ADDRESS_SCHEME.test(bare) ||
    lower.startsWith('www.') ||
    ADDRESS_EMAIL.test(bare) ||
    ADDRESS_HOST.test(bare)
  );
}

function insideAddress(text: string, at: number, length: number): boolean {
  let start = at;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start -= 1;
  let end = at + length;
  while (end < text.length && !/\s/.test(text.charAt(end))) end += 1;
  return isAddressToken(text.slice(start, end));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every name the bot answers to, deduplicated case-insensitively, longest first. */
export function botMentionNames(bot: PublicUser, aliases: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (raw: string | undefined | null): void => {
    const name = (raw ?? '').trim().replace(/^@/, '');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    names.push(name);
  };
  add(bot.username);
  add(bot.displayName);
  for (const alias of aliases.split(',')) add(alias);
  return names.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** Who a message opens by addressing, if anyone. */
export type MessageAddressee = 'bot' | 'other' | 'none';

const LEADING_MENTION = /^@[a-z0-9][a-z0-9._-]*/i;

function mentionsBotAtOpening(text: string, bot: PublicUser, aliases: string): boolean {
  for (const name of botMentionNames(bot, aliases)) {
    const pattern = new RegExp(`^@${escapeRegExp(name)}(?![a-z0-9._-])`, 'i');
    if (pattern.test(text)) return true;
  }
  return false;
}

/**
 * Where the message's opening address lands. A message that opens with an `@name` is a
 * conversation with that person (or the bot); it must not also become an unprompted room
 * prompt for the bot. Only a leading mention of the bot itself is explicit intent.
 */
export function messageAddressee(body: string, bot: PublicUser, aliases: string): MessageAddressee {
  const text = body.trimStart();
  if (!text.startsWith('@')) return 'none';
  if (mentionsBotAtOpening(text, bot, aliases)) return 'bot';
  return LEADING_MENTION.test(text) ? 'other' : 'none';
}

/**
 * A literal @mention of the bot's username, display name, configured aliases or the name
 * it speaks as (`AI_Bot_Alias`).
 *
 * A message that opens by addressing somebody else is not a bot prompt anywhere, even if
 * the bot is named later. Otherwise `@Name` is explicit anywhere. The bare form is narrower
 * on purpose: a bot named `Inumio` must not wake on every sentence mentioning the
 * product. It fires only when the name opens the message (optionally after
 * a greeting) and is followed by a vocative mark or the end, or when a comma introduces it mid-message —
 * `MyBot, tell me …`, `hey MyBot, …`, `tell me, MyBot, …`. A hyphenated alias such as
 * `inumio-bot` works because the boundary is a word character test, not `\b`.
 */
export function isBotMentioned(body: string, bot: PublicUser, aliases: string): boolean {
  const text = stripCode(body);
  if (!text.trim()) return false;
  // A message that opens by addressing someone else is not a bot prompt, even if the bot
  // is named later; the same rule greets a room that answers every plain message.
  if (messageAddressee(body, bot, aliases) === 'other') return false;
  const names = botMentionNames(bot, aliases);
  if (names.length === 0) return false;
  const lower = text.toLowerCase();

  for (const name of names) {
    // `@name` anywhere, with a boundary and not inside an address.
    const needle = `@${name.toLowerCase()}`;
    let at = lower.indexOf(needle);
    while (at !== -1) {
      const before = at === 0 ? '' : lower.charAt(at - 1);
      const after = at + needle.length >= lower.length ? '' : lower.charAt(at + needle.length);
      if ((!before || !WORD_CHAR.test(before)) && (!after || !WORD_CHAR.test(after))) {
        if (!insideAddress(text, at, needle.length)) return true;
      }
      at = lower.indexOf(needle, at + 1);
    }

    const escaped = escapeRegExp(name);
    // The opening vocative: the name first, or after a greeting.
    const opening = new RegExp(
      `^\\s*(?:(?:hey|hi|hello|hiya|yo|ok|okay|please)\\b[\\s,;:!?—–-]*)?\\s*${escaped}(?=$|\\s*[,;:!?—–-])`,
      'i',
    );
    if (opening.test(text)) return true;
    // A comma before the name is the other vocative position: `tell me, MyBot, …`.
    const afterComma = new RegExp(`,\\s*${escaped}(?=$|\\s*[,;:!?—–-])`, 'i');
    if (afterComma.test(text)) return true;
  }
  return false;
}

export function isDmWithBot(room: Room, bot: PublicUser): boolean {
  return room.kind === 'dm' && room.otherUser?.id === bot.id;
}

/**
 * The two-tier gate. A room that declared itself off is silent for everything,
 * including mentions. An undeclared room follows the workspace default and still
 * answers an explicit mention. Gateless mode is the only path that answers a
 * plain message; the allowlist and quiet hours only apply there.
 */
export function gateMessage(input: GateInput): GateDecision {
  const { masterEnabled, state, message, bot, room } = input;
  if (!masterEnabled) return { answer: false, reason: 'master_off', explicit: false };
  if (message.author.id === bot.id) return { answer: false, reason: 'own_message', explicit: false };
  if (!message.body.trim()) return { answer: false, reason: 'empty', explicit: false };

  const addressee = messageAddressee(message.body, bot, input.aliases);
  const explicit = isBotMentioned(message.body, bot, input.aliases) || isDmWithBot(room, bot);
  if (state.declared && !state.enabled) {
    return { answer: false, reason: 'room_disabled', explicit };
  }
  // The room's people can talk to each other. A leading mention of somebody other than
  // the bot is their conversation; a gateless room must not answer over it.
  if (addressee === 'other') {
    return { answer: false, reason: 'addressed_elsewhere', explicit: false };
  }
  if (explicit) return { answer: true, reason: 'explicit_intent', explicit: true };
  if (!state.declared && !state.enabled) {
    return { answer: false, reason: 'default_disabled', explicit: false };
  }
  if (state.gating !== 'gateless') {
    return { answer: false, reason: 'room_gated', explicit: false };
  }
  if (state.allowed.length > 0 && !state.allowed.includes(message.author.username.toLowerCase())) {
    return { answer: false, reason: 'not_allowlisted', explicit: false };
  }
  if (input.quietNow) return { answer: false, reason: 'quiet_hours', explicit: false };
  return { answer: true, reason: 'gateless_member', explicit: false };
}

/** Whether `HH:MM-HH:MM` covers the wall clock now, in the given IANA zone. */
export function quietHoursAt(spec: string, timezone: string, now = new Date()): boolean {
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(spec.trim());
  if (!match) return false;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
  } catch {
    return false;
  }
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  const current = hour * 60 + minute;
  return start <= end ? current >= start && current < end : current >= start || current < end;
}
