import type { DB } from '../server/db.js';
import type { AiConfig } from '../server/config.js';
import { getAppTimezone, saveAppTimezone } from '../server/app-timezone.js';
import { isSafeRenderPath } from '../shared/render-url.js';
import { isValidTimezone } from '../shared/timezone.js';
import { ENV_BACKED, SEARCH_PROVIDERS, SETTINGS_BY_ID, defaultSettings } from './settings.js';
import { agentHandleFromName, parseBotMentionAliases } from '../shared/ai-agent.js';
import { evaluateAiCapabilities, type AiCapabilityStates } from '../shared/ai-capabilities.js';
import { AI_BOT_USERNAME } from '../shared/ai.js';
import { defaultAiBotIdentity, findAiBotRow } from '../server/bot-identity.js';

export const AI_SETTINGS_KEY = 'ai';

export type AiSettingOverrides = Record<string, boolean | number | string>;

function storedAiOverrides(db: DB): AiSettingOverrides {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(AI_SETTINGS_KEY) as
    | { value: string }
    | undefined;
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const overrides = parsed as AiSettingOverrides;
    // The client renders only same-origin avatar paths. Drop a legacy absolute
    // URL so a stored setting cannot reach replies after this contract changes.
    if (overrides.AI_Bot_Avatar_Url !== undefined) {
      const rawAvatar = overrides.AI_Bot_Avatar_Url;
      const avatar = typeof rawAvatar === 'string' ? rawAvatar.trim() : '';
      if (avatar && isSafeRenderPath(avatar)) overrides.AI_Bot_Avatar_Url = avatar;
      else delete overrides.AI_Bot_Avatar_Url;
    }
    return overrides;
  } catch {
    return {};
  }
}

/**
 * The AI timezone is not its own setting: the workspace timezone chosen during setup
 * is the source for every time-based AI lane. Overlay it here so all readers (the
 * mention hook, /api/ai/ask, compaction and the wizard) see the same clock.
 */
export function getAiSettingOverrides(db: DB): AiSettingOverrides {
  return { ...storedAiOverrides(db), AI_Timezone: getAppTimezone(db) };
}

export function effectiveAiSettings(db: DB): Record<string, boolean | number | string> {
  return { ...defaultSettings(), ...getAiSettingOverrides(db) };
}

function overrideText(overrides: AiSettingOverrides, id: string): string {
  const value = overrides[id];
  return typeof value === 'string' ? value.trim() : '';
}

function overrideBool(overrides: AiSettingOverrides, id: string): boolean {
  return overrides[id] === true || overrides[id] === 'true';
}

/**
 * The switch value before readiness is applied. `AI_ENABLED=true` in the environment
 * is a force-on for a local/probe run; otherwise the stored `AI_Enabled` setting is
 * authoritative.
 */
function requestedMasterEnabled(overrides: AiSettingOverrides, config: AiConfig): boolean {
  return config.enabled || overrideBool(overrides, 'AI_Enabled');
}

/**
 * The config as requested, before the capability checks decide what actually runs.
 *
 * Precedence: the engine API key saved in Admin → AI wins, with `state/ai.env` as the
 * fallback, so an operator can rotate or set it without a shell. The web-search key
 * keeps the older preference: the environment wins and the saved key is the fallback.
 * For switches, the environment flag is a force-on so a probe can run a lane that the
 * stored settings leave off.
 */
function requestedAiConfigFromOverrides(
  config: AiConfig,
  overrides: AiSettingOverrides,
): AiConfig {
  const storedApiKey = overrideText(overrides, 'AI_API_Key');
  const storedSearchKey = overrideText(overrides, 'AI_Search_API_Key');
  const savedProvider = overrideText(overrides, 'AI_Search_Provider');
  const searchProvider = SEARCH_PROVIDERS.includes(savedProvider)
    ? savedProvider
    : SEARCH_PROVIDERS.includes(config.searchProvider)
      ? config.searchProvider
      : SEARCH_PROVIDERS[0]!;
  return {
    ...config,
    enabled: requestedMasterEnabled(overrides, config),
    apiKey: storedApiKey || config.apiKey,
    baseUrl: overrideText(overrides, 'AI_Base_URL') || config.baseUrl,
    searchProvider,
    // `config.searchKey` is loaded from `AI_SEARCH_KEY`; a key saved in the admin page
    // is the fallback, never a replacement for the environment.
    searchKey: config.searchKey || storedSearchKey,
    searchEnabled: config.searchEnabled || overrideBool(overrides, 'AI_Web_Search_Enabled'),
  };
}

function requestedAiConfig(db: DB, config: AiConfig): AiConfig {
  return requestedAiConfigFromOverrides(config, getAiSettingOverrides(db));
}

/** Prerequisite evaluation for a config whose switch fields are still "requested". */
function capabilityStates(config: AiConfig): AiCapabilityStates {
  return evaluateAiCapabilities({
    engineBaseUrl: config.baseUrl,
    searchKeyConfigured: config.searchKey.length > 0,
    aiSwitchRequested: config.enabled,
    searchSwitchRequested: config.searchEnabled,
  });
}

/**
 * What the two capability cards should say right now, including the fields that are
 * keeping a requested capability from working.
 */
export function aiCapabilityStates(db: DB, config: AiConfig): AiCapabilityStates {
  return capabilityStates(requestedAiConfig(db, config));
}

/**
 * The master switch, after readiness. `AI_ENABLED=true` is still a force-on, but a
 * missing engine URL means there is no capability to enable.
 */
export function aiMasterEnabled(db: DB, config: AiConfig): boolean {
  return aiCapabilityStates(db, config).AI_Enabled.enabled;
}

/**
 * The AI config the lanes should use right now.
 *
 * The boot config carries the environment (and the `state/ai.env` file), but the
 * operator can change the non-secret switches and endpoints in Admin → AI without a
 * restart. Only settings that were actually saved override the environment, so a test
 * or probe that passes its own `AiConfig` is not shadowed by a schema default.
 *
 * A capability switch only counts when its prerequisites are present. The same
 * evaluation backs the admin cards, so "on" there cannot mean "off" at runtime.
 */
export function runtimeAiConfig(db: DB, config: AiConfig): AiConfig {
  const requested = requestedAiConfig(db, config);
  const states = capabilityStates(requested);
  return {
    ...requested,
    enabled: states.AI_Enabled.enabled,
    searchEnabled: states.AI_Web_Search_Enabled.enabled,
  };
}

/** Numeric ranges for the operator-facing fields. Values outside these are typos. */
const NUMBER_RANGES: Record<string, { min: number; max: number; float?: boolean }> = {
  AI_Temperature: { min: 0, max: 2, float: true },
  AI_Top_P: { min: 0, max: 1, float: true },
  AI_Min_P: { min: 0, max: 1, float: true },
  AI_Presence_Penalty: { min: -2, max: 2, float: true },
  AI_Repeat_Penalty: { min: 1, max: 2, float: true },
  AI_Top_K: { min: 0, max: 100 },
  AI_Max_Tokens_Out: { min: 512, max: 131072 },
  AI_Max_Tokens_Out_Ceiling: { min: 512, max: 131072 },
  AI_Timeout_Seconds: { min: 5, max: 600 },
  AI_Request_Deadline_Seconds: { min: 10, max: 1800 },
  AI_Context_Max_Tokens: { min: 1000, max: 131072 },
  AI_Compaction_Keep_Recent: { min: 1, max: 200 },
  AI_Compaction_Summary_Max_Chars: { min: 100, max: 20000 },
  AI_Compaction_Ttl_Hours: { min: 1, max: 8760 },
  AI_Max_Inflight: { min: 1, max: 8 },
  AI_Queue_Wait_Seconds: { min: 5, max: 600 },
  AI_Rate_Limit_Per_Min: { min: 1, max: 600 },
  AI_Rate_Limit_Per_Room_Per_Min: { min: 1, max: 1200 },
  AI_Reply_Max_Chars: { min: 200, max: 4000 },
  AI_Vision_Max_Bytes: { min: 1024, max: 33554432 },
  AI_Vision_Max_Images: { min: 1, max: 16 },
  AI_Vision_Token_Allowance: { min: 100, max: 8000 },
  AI_Search_Max_Results: { min: 1, max: 10 },
  AI_Search_Tool_Max_Loops: { min: 1, max: 5 },
};

const ABSOLUTE_URL_SETTINGS = new Set(['AI_Base_URL']);
const QUIET_HOURS = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function validateValue(
  id: string,
  type: 'boolean' | 'number' | 'string' | 'select',
  raw: unknown,
  values: string[] | undefined,
): { ok: true; value: boolean | number | string } | { ok: false; error: string } {
  // The timezone control offers the canonical IANA list, but a stored legacy alias
  // such as US/Pacific is still a real zone `Intl` understands. Validate the value
  // itself rather than membership in the dropdown, so saving an old form keeps it.
  if (id === 'AI_Timezone') {
    return isValidTimezone(raw)
      ? { ok: true, value: raw }
      : { ok: false, error: 'AI_Timezone must be an IANA timezone name' };
  }
  if (type === 'boolean') {
    return typeof raw === 'boolean'
      ? { ok: true, value: raw }
      : { ok: false, error: `${id} must be a boolean` };
  }
  if (type === 'select') {
    return typeof raw === 'string' && (values ?? []).includes(raw)
      ? { ok: true, value: raw }
      : { ok: false, error: `${id} must be one of ${(values ?? []).join(', ')}` };
  }
  const range = NUMBER_RANGES[id];
  if (type === 'number') {
    const number = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isInteger(number)) return { ok: false, error: `${id} must be an integer` };
    if (range && (number < range.min || number > range.max)) {
      return { ok: false, error: `${id} must be between ${range.min} and ${range.max}` };
    }
    return { ok: true, value: number };
  }
  if (typeof raw !== 'string') return { ok: false, error: `${id} must be a string` };
  if (id === 'AI_Bot_Display_Name') {
    const value = raw.trim();
    if (value.length === 0) return { ok: false, error: 'AI_Bot_Display_Name is required' };
    if (value.length > 80) {
      return { ok: false, error: 'AI_Bot_Display_Name cannot exceed 80 characters' };
    }
    if (CONTROL_CHAR_PATTERN.test(value)) {
      return { ok: false, error: 'AI_Bot_Display_Name cannot contain control characters' };
    }
    return { ok: true, value };
  }
  if (id === 'AI_Bot_Alias') {
    const value = raw.trim();
    if (value.length > 80) {
      return { ok: false, error: 'AI_Bot_Alias cannot exceed 80 characters' };
    }
    if (CONTROL_CHAR_PATTERN.test(value)) {
      return { ok: false, error: 'AI_Bot_Alias cannot contain control characters' };
    }
    return { ok: true, value };
  }
  if (id === 'AI_Bot_Avatar_Url') {
    const value = raw.trim();
    if (value.length > 1000) return { ok: false, error: 'AI_Bot_Avatar_Url is too long' };
    if (value.length > 0 && !isSafeRenderPath(value)) {
      return { ok: false, error: 'AI_Bot_Avatar_Url must be a same-origin path starting with /' };
    }
    return { ok: true, value };
  }
  if (id === 'AI_Bot_Mention_Aliases') {
    const parsed = parseBotMentionAliases(raw);
    if (parsed.errors.length > 0) {
      return { ok: false, error: `AI_Bot_Mention_Aliases: ${parsed.errors.join(' ')}` };
    }
    return { ok: true, value: parsed.aliases.join(', ') };
  }
  if (range) {
    const number = Number(raw);
    if (!Number.isFinite(number)) return { ok: false, error: `${id} must be a number` };
    if (range.float !== true && !Number.isInteger(number)) {
      return { ok: false, error: `${id} must be an integer` };
    }
    if (number < range.min || number > range.max) {
      return { ok: false, error: `${id} must be between ${range.min} and ${range.max}` };
    }
  }
  if (ABSOLUTE_URL_SETTINGS.has(id) && raw.length > 0) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    } catch {
      return { ok: false, error: `${id} must be an http(s) URL` };
    }
  }
  if (id === 'AI_Quiet_Hours' && raw.length > 0 && !QUIET_HOURS.test(raw)) {
    return { ok: false, error: 'AI_Quiet_Hours must look like HH:MM-HH:MM' };
  }
  if (raw.length > 1000) return { ok: false, error: `${id} is too long` };
  return { ok: true, value: raw };
}

export interface SaveResult {
  saved: number;
  ignoredSecrets: string[];
  errors: string[];
  /** Non-fatal capability changes the operator should see (e.g. an auto-off). */
  warnings: string[];
}

/** Engine/search keys an admin may save and rotate from the settings form. */
const SAVEABLE_SECRET_LIMITS: Record<string, number> = {
  AI_API_Key: 4096,
  AI_Search_API_Key: 512,
};

function checkSecret(
  id: string,
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: `${id} must be a string` };
  const key = raw.trim();
  if (key.length > (SAVEABLE_SECRET_LIMITS[id] ?? 4096)) {
    return { ok: false, error: `${id} cannot exceed ${SAVEABLE_SECRET_LIMITS[id] ?? 4096} characters` };
  }
  // Opaque bearer tokens never contain whitespace or control characters. Rejecting
  // them here also keeps a pasted newline or a `Bearer ...` prefix out of the header.
  if (/[\s\u0000-\u001f\u007f]/.test(key)) {
    return { ok: false, error: `${id} cannot contain whitespace or control characters` };
  }
  return { ok: true, value: key };
}

/**
 * Validate and store the settings. The engine API key and the web-search key are real
 * write-only settings; the model and MCP token remain environment-only.
 */
export function saveAiSettings(
  db: DB,
  values: Record<string, unknown>,
  userId: string,
  at = new Date().toISOString(),
  config?: AiConfig,
): SaveResult {
  const result: SaveResult = { saved: 0, ignoredSecrets: [], errors: [], warnings: [] };
  const next: AiSettingOverrides = { ...storedAiOverrides(db) };
  let appTimezone: string | undefined;
  for (const [id, raw] of Object.entries(values)) {
    const def = SETTINGS_BY_ID[id];
    if (!def) {
      result.errors.push(`unknown setting ${id}`);
      continue;
    }
    if (id in SAVEABLE_SECRET_LIMITS) {
      const checked = checkSecret(id, raw);
      if (!checked.ok) {
        result.errors.push(checked.error);
        continue;
      }
      // An empty field is how the admin page removes a saved key. The environment
      // value, if any, is untouched and becomes the fallback again.
      if (checked.value) next[id] = checked.value;
      else delete next[id];
      result.saved += 1;
      continue;
    }
    if (id in ENV_BACKED) {
      result.ignoredSecrets.push(id);
      continue;
    }
    if (id === 'AI_Timezone') {
      if (!isValidTimezone(raw)) {
        result.errors.push('AI_Timezone must be an IANA timezone name');
        continue;
      }
      // The workspace timezone is the single source. Accept an AI_Timezone write for
      // compatibility and store it there; the AI value is derived on every read.
      appTimezone = raw;
      delete next.AI_Timezone;
      result.saved += 1;
      continue;
    }
    const checked = validateValue(id, def.type, raw, def.values);
    if (!checked.ok) {
      result.errors.push(checked.error);
      continue;
    }
    next[id] = checked.value;
    result.saved += 1;
  }
  if (result.errors.length === 0) {
    const effective = { ...effectiveAiSettings(db), ...next };
    const aliases = parseBotMentionAliases(
      typeof effective.AI_Bot_Mention_Aliases === 'string'
        ? effective.AI_Bot_Mention_Aliases
        : '',
    ).aliases;
    if (aliases.length > 0) {
      const displayName =
        typeof effective.AI_Bot_Display_Name === 'string'
          ? effective.AI_Bot_Display_Name.trim()
          : '';
      const botRow = findAiBotRow(db);
      const fallback = defaultAiBotIdentity(db);
      const botUsername = (
        botRow?.username ??
        (displayName ? agentHandleFromName(displayName) || fallback.username : fallback.username)
      ).toLowerCase();
      const botAlias =
        typeof effective.AI_Bot_Alias === 'string' ? effective.AI_Bot_Alias.trim().toLowerCase() : '';
      const reserved = new Set(
        [botUsername, AI_BOT_USERNAME, displayName.toLowerCase(), botAlias].filter(Boolean),
      );
      const conflicts = aliases.filter((alias) => reserved.has(alias));
      if (conflicts.length > 0) {
        result.errors.push(
          `AI_Bot_Mention_Aliases cannot repeat the bot's name or alias: ${conflicts.map((alias) => `@${alias}`).join(', ')}`,
        );
      }
    }
  }
  if (result.errors.length === 0 && config) {
    // A capability may only stay on when the configuration behind it still works.
    // A new "turn it on" is refused with the fix that is missing. A stored capability
    // whose prerequisite is being removed is switched off instead, with a warning —
    // never left looking on while it cannot do its job.
    const requested = requestedAiConfigFromOverrides(config, next);
    const states = capabilityStates(requested);
    for (const state of Object.values(states)) {
      if (!state.requested || state.ready) continue;
      const fixes = state.issues.map((issue) => issue.message).join(' ');
      if (values[state.id] === true) {
        result.errors.push(
          `${state.label} cannot be saved as on yet. ${fixes} Fix the configuration or turn it off.`,
        );
        continue;
      }
      if (overrideBool(next, state.id)) {
        next[state.id] = false;
        result.warnings.push(`${state.label} was turned off. ${fixes}`);
      }
    }
  }
  if (result.errors.length > 0) return result;
  const ownTransaction = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (ownTransaction) db.exec('BEGIN');
  try {
    if (appTimezone !== undefined) {
      const savedTimezone = saveAppTimezone(db, appTimezone, userId, at);
      if (savedTimezone.errors.length > 0) {
        result.errors.push(...savedTimezone.errors);
        if (ownTransaction) db.exec('ROLLBACK');
        return result;
      }
    }
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).run(AI_SETTINGS_KEY, JSON.stringify(next), at, userId);
    if (ownTransaction) db.exec('COMMIT');
  } catch (error) {
    if (ownTransaction) db.exec('ROLLBACK');
    throw error;
  }
  return result;
}

const MODEL_KEY = 'ai_model';

export function getModelOverride(db: DB): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(MODEL_KEY) as
    | { value: string }
    | undefined;
  return row?.value ?? '';
}

export function setModelOverride(db: DB, model: string, userId: string, at = new Date().toISOString()): void {
  if (!model) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(MODEL_KEY);
    return;
  }
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(MODEL_KEY, model, at, userId);
}
