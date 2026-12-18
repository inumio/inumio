import { AI_BOT_RESERVED_USERNAME_MESSAGE, isReservedAiBotUsername } from './ai.js';
import { passwordProblem } from './password.js';
import { DEFAULT_TIMEZONE, isValidTimezone } from './timezone.js';

/**
 * Shared rules for the first-run setup screen. The server remains the authority; the
 * browser imports the same functions to explain a refusal without a round trip.
 */
export const SETUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const SETUP_USERNAME_MIN = 2;
export const SETUP_USERNAME_MAX = 32;
export const SETUP_DISPLAY_NAME_MAX = 80;
export const SETUP_CHANNEL_TITLE_MAX = 80;
export const SETUP_CHANNEL_TOPIC_MAX = 500;
export const SETUP_CHANNEL_NAME_MAX = 32;

export const SETUP_DEFAULTS = {
  fileSharing: true,
  detailedReadReceipts: true,
  timezone: DEFAULT_TIMEZONE,
} as const;

export interface SetupAdmin {
  displayName: string;
  username: string;
  password: string;
}

export interface SetupChannel {
  title: string;
  /** The existing room slug, derived on the server and in the browser preview. */
  name: string;
  topic: string | null;
  isPrivate: boolean;
}

export interface SetupOptions {
  fileSharing: boolean;
  detailedReadReceipts: boolean;
  /** The workspace timezone, chosen once here and reused by the rest of the app. */
  timezone: string;
}

export interface SetupCompletionInput {
  admin: SetupAdmin;
  channel: SetupChannel;
  options: SetupOptions;
}

export type SetupValidation =
  | { ok: true; value: SetupCompletionInput }
  | { ok: false; errors: Record<string, string> };

const ADMIN_KEYS = new Set(['displayName', 'username', 'password']);
const CHANNEL_KEYS = new Set(['title', 'topic', 'isPrivate']);
const OPTION_KEYS = new Set(['fileSharing', 'detailedReadReceipts', 'timezone']);
const TOP_LEVEL_KEYS = new Set(['admin', 'channel', 'options']);

function objectAt(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function unexpectedKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string,
  errors: Record<string, string>,
): void {
  for (const key of Object.keys(value)) {
    if (allowed.has(key)) continue;
    errors[prefix || 'form'] = 'The setup request contained an unsupported field.';
    return;
  }
}

/**
 * A room slug in the same shape Admin → Rooms has always accepted. Diacritics are folded
 * so "Café" still produces a usable address, but a title with no ASCII letter or digit is
 * refused rather than silently replaced by a random name.
 */
export function starterChannelName(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SETUP_CHANNEL_NAME_MAX)
    .replace(/-+$/g, '');
}

export function starterChannelNameProblem(title: string): string | null {
  const name = starterChannelName(title);
  if (name.length < 2) return 'Use at least two letters or numbers in the channel name.';
  if (name.length > SETUP_CHANNEL_NAME_MAX) {
    return `The channel address must be at most ${SETUP_CHANNEL_NAME_MAX} characters.`;
  }
  return null;
}

/** Validate and normalise one complete setup payload. Unknown fields are refused. */
export function validateSetupCompletion(raw: unknown): SetupValidation {
  const errors: Record<string, string> = {};
  const input = objectAt(raw);
  if (!input) return { ok: false, errors: { form: 'A setup request is required.' } };
  unexpectedKeys(input, TOP_LEVEL_KEYS, 'form', errors);

  const admin = objectAt(input.admin);
  if (!admin) {
    errors.admin = 'Administrator details are required.';
  } else {
    unexpectedKeys(admin, ADMIN_KEYS, 'admin', errors);
  }

  const channel = objectAt(input.channel);
  if (!channel) {
    errors.channel = 'A starter channel is required.';
  } else {
    unexpectedKeys(channel, CHANNEL_KEYS, 'channel', errors);
  }

  const options = objectAt(input.options);
  if (!options) {
    errors.options = 'Choose the starting options.';
  } else {
    unexpectedKeys(options, OPTION_KEYS, 'options', errors);
  }

  const displayName = typeof admin?.displayName === 'string' ? admin.displayName.trim() : '';
  const username = typeof admin?.username === 'string' ? admin.username.trim() : '';
  const password = typeof admin?.password === 'string' ? admin.password : '';

  if (admin) {
    if (!displayName) errors['admin.displayName'] = 'Enter the administrator’s name.';
    else if (displayName.length > SETUP_DISPLAY_NAME_MAX) {
      errors['admin.displayName'] =
        `The name must be at most ${SETUP_DISPLAY_NAME_MAX} characters.`;
    }

    if (!username) errors['admin.username'] = 'Choose a username.';
    else if (username.length < SETUP_USERNAME_MIN || username.length > SETUP_USERNAME_MAX) {
      errors['admin.username'] =
        `The username must be ${SETUP_USERNAME_MIN}–${SETUP_USERNAME_MAX} characters.`;
    } else if (!/^[a-z0-9][a-z0-9._-]*$/i.test(username)) {
      errors['admin.username'] =
        'Use letters, digits, dot, underscore or dash, starting with a letter or digit.';
    } else if (isReservedAiBotUsername(username)) {
      errors['admin.username'] = AI_BOT_RESERVED_USERNAME_MESSAGE;
    }

    if (!password) errors['admin.password'] = 'Choose a password.';
    else {
      const problem = passwordProblem(password, { username, displayName });
      if (problem) errors['admin.password'] = problem;
    }
  }

  const title = typeof channel?.title === 'string' ? channel.title.trim() : '';
  const topic = typeof channel?.topic === 'string' ? channel.topic.trim() : '';
  const isPrivate = channel?.isPrivate;

  if (channel) {
    if (!title) errors['channel.title'] = 'Give the first channel a name.';
    else if (title.length > SETUP_CHANNEL_TITLE_MAX) {
      errors['channel.title'] =
        `The channel name must be at most ${SETUP_CHANNEL_TITLE_MAX} characters.`;
    } else {
      const problem = starterChannelNameProblem(title);
      if (problem) errors['channel.title'] = problem;
    }
    if (topic.length > SETUP_CHANNEL_TOPIC_MAX) {
      errors['channel.topic'] =
        `The topic must be at most ${SETUP_CHANNEL_TOPIC_MAX} characters.`;
    }
    if (typeof isPrivate !== 'boolean') {
      errors['channel.isPrivate'] = 'Choose whether the channel is private.';
    }
  }

  const fileSharing = options?.fileSharing;
  const detailedReadReceipts = options?.detailedReadReceipts;
  const timezone = options?.timezone;
  if (options) {
    if (typeof fileSharing !== 'boolean') {
      errors['options.fileSharing'] = 'Choose whether file sharing starts on or off.';
    }
    if (typeof detailedReadReceipts !== 'boolean') {
      errors['options.detailedReadReceipts'] =
        'Choose whether detailed read receipts start on or off.';
    }
    if (typeof timezone !== 'string' || timezone.length === 0) {
      errors['options.timezone'] = 'Choose the workspace timezone.';
    } else if (!isValidTimezone(timezone)) {
      errors['options.timezone'] = 'Choose a valid IANA timezone name.';
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      admin: { displayName, username, password },
      channel: {
        title,
        name: starterChannelName(title),
        topic: topic.length > 0 ? topic : null,
        isPrivate: isPrivate as boolean,
      },
      options: {
        fileSharing: fileSharing as boolean,
        detailedReadReceipts: detailedReadReceipts as boolean,
        timezone: timezone as string,
      },
    },
  };
}
