/**
 * AI agent identity — the screen name, derived account handle and mention aliases the
 * setup wizard writes.
 *
 * The account handle follows the chosen name (lowercase, words joined with hyphens).
 * It is not a fixed value: the bot row is marked separately, so a rename keeps the same
 * account, messages and mention ledger. The aliases are extra names the gate answers to.
 * Both the browser and the server validate and derive this input with the same rules.
 */

export const AGENT_NAME_MAX = 80;
export const AGENT_HANDLE_MIN = 2;
export const AGENT_HANDLE_MAX = 32;
export const AGENT_ALIAS_MIN = 2;
export const AGENT_ALIAS_MAX = 32;
export const AGENT_ALIASES_MAX = 8;
export const BOT_MENTION_ALIASES_MAX = 12;

export interface AgentIdentityInput {
  displayName: unknown;
  aliases: unknown;
}

export interface AgentIdentityErrors {
  [key: string]: string | undefined;
}

export type AgentIdentityValidation =
  | { ok: true; value: { displayName: string; username: string; aliases: string[] } }
  | { ok: false; errors: AgentIdentityErrors };

export type AiSetupKeySource = 'env' | 'stored' | 'none';

export interface AiSetupAgent {
  exists: boolean;
  username: string;
  displayName: string;
  aliases: string;
}

export interface AiSetupSnapshot {
  /** The workspace timezone, prefilled into the wizard's timezone field. */
  timezone: string;
  engine: {
    baseUrl: string;
    apiKeySource: AiSetupKeySource;
    modelConfigured: string;
    modelSelection: string;
    enabled: boolean;
    visionEnabled: boolean;
    visionMaxImages: number;
  };
  agent: AiSetupAgent;
  ready: boolean;
}

export interface AiSetupConnectionCheck {
  ok: boolean;
  baseVerdict: 'valid' | 'invalid' | 'unknown' | 'empty';
  baseDetail: string;
  keyVerdict: 'valid' | 'invalid' | 'unknown' | 'empty';
  keyDetail: string;
  models: string[];
  engineModel: string;
  detail: string;
}

export interface AiSetupTestResult {
  kind: 'agent' | 'vision';
  ok: boolean;
  reply?: string;
  model?: string;
  ms: number;
  error?: string;
}

export interface AiSetupFinishResult {
  enabled: boolean;
  ready: boolean;
  agent: { username: string; displayName: string };
  engine: { baseUrl: string; model: string };
  vision: { enabled: boolean; maxImages: number };
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Trim, collapse runs of whitespace and remove control characters. */
export function normalizeAgentDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The live account handle the chosen name produces: lowercase ASCII, words joined with
 * hyphens, dots and underscores kept, apostrophes dropped, and the 32-character username
 * limit enforced. The same function feeds the live preview and the server write.
 */
export function agentHandleFromName(raw: unknown): string {
  return normalizeAgentDisplayName(raw)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, AGENT_HANDLE_MAX)
    .replace(/[._-]+$/g, '');
}

export interface ParsedAliases {
  aliases: string[];
  errors: string[];
}

/** Split a comma-separated alias field into unique aliases, keeping the first spelling. */
export function parseAgentAliases(raw: unknown): ParsedAliases {
  if (typeof raw !== 'string') return { aliases: [], errors: [] };
  const parts = raw
    .split(',')
    .map((part) => part.trim().replace(/^@/, ''))
    .filter((part) => part.length > 0);
  const aliases: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (part.length < AGENT_ALIAS_MIN || part.length > AGENT_ALIAS_MAX) {
      errors.push(`“${part}” must be ${AGENT_ALIAS_MIN}–${AGENT_ALIAS_MAX} characters.`);
      continue;
    }
    if (!ALIAS_PATTERN.test(part)) {
      errors.push(
        `“${part}” may only use letters, digits, dot, underscore and dash, and must start with a letter or digit.`,
      );
      continue;
    }
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(part);
  }
  if (aliases.length > AGENT_ALIASES_MAX) {
    errors.push(`Use at most ${AGENT_ALIASES_MAX} aliases.`);
  }
  return { aliases, errors };
}

/**
 * Parse the admin's comma/newline mention-alias list. Unlike the setup wizard's
 * aliases, these become part of the live gate, so spelling is folded to lowercase,
 * duplicates are errors, and the list has its own higher cap.
 */
export function parseBotMentionAliases(raw: unknown): ParsedAliases {
  if (raw === undefined || raw === null) return { aliases: [], errors: [] };
  if (typeof raw !== 'string') {
    return { aliases: [], errors: ['AI_Bot_Mention_Aliases must be a string'] };
  }
  const parts = raw
    .split(/[,\n]/)
    .map((part) => part.trim().replace(/^@/, '').toLowerCase())
    .filter((part) => part.length > 0);
  const aliases: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (part.length < AGENT_ALIAS_MIN || part.length > AGENT_ALIAS_MAX) {
      errors.push(`“${part}” must be ${AGENT_ALIAS_MIN}–${AGENT_ALIAS_MAX} characters.`);
      continue;
    }
    if (!ALIAS_PATTERN.test(part)) {
      errors.push(
        `“${part}” may only use letters, digits, dot, underscore and dash, and must start with a letter or digit.`,
      );
      continue;
    }
    if (seen.has(part)) {
      errors.push(`“${part}” is repeated.`);
      continue;
    }
    seen.add(part);
    aliases.push(part);
  }
  if (aliases.length > BOT_MENTION_ALIASES_MAX) {
    errors.push(`Use at most ${BOT_MENTION_ALIASES_MAX} aliases.`);
  }
  return { aliases, errors };
}

export function validateAgentIdentity(input: AgentIdentityInput): AgentIdentityValidation {
  const displayName = normalizeAgentDisplayName(input.displayName);
  const errors: AgentIdentityErrors = {};
  const username = agentHandleFromName(displayName);
  if (displayName.length === 0) {
    errors['agent.displayName'] = 'Enter a name for the agent.';
  } else if (displayName.length > AGENT_NAME_MAX) {
    errors['agent.displayName'] = `Use ${AGENT_NAME_MAX} characters or fewer.`;
  } else if (username.length < AGENT_HANDLE_MIN) {
    errors['agent.displayName'] =
      'That name cannot become an @handle of at least two letters or digits. Choose another name.';
  }
  const parsed = parseAgentAliases(input.aliases);
  if (parsed.errors.length > 0) errors['agent.aliases'] = parsed.errors.join(' ');
  if (errors['agent.displayName'] || errors['agent.aliases']) return { ok: false, errors };
  return { ok: true, value: { displayName, username, aliases: parsed.aliases } };
}
