import type { DB } from '../server/db.js';
import { effectiveAiSettings } from './store.js';

export type GatingMode = 'gated' | 'gateless';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'default';

export const GATING_MODES: GatingMode[] = ['gated', 'gateless'];
export const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'default'];
export const TEMP_RANGE: [number, number] = [0, 2];
export const MAX_ALLOWLIST = 200;

export interface RoomAiState {
  /** False when the room never wrote a state; defaults are in use. */
  declared: boolean;
  enabled: boolean;
  gating: GatingMode;
  /** Lowercased usernames; empty means everyone in the room. */
  allowed: string[];
  effort: ReasoningEffort;
  /** null = workspace default. */
  temp: number | null;
}

export interface RoomAiDefaults {
  enabled: boolean;
  gating: GatingMode;
  effort: ReasoningEffort;
}

function normalGating(value: unknown, fallback: GatingMode): GatingMode {
  return value === 'gateless' ? 'gateless' : value === 'gated' ? 'gated' : fallback;
}

function normalEffort(value: unknown, fallback: ReasoningEffort): ReasoningEffort {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'default'
    ? value
    : fallback;
}

function normalAllowed(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim().replace(/^@/, '').toLowerCase();
    if (name) seen.add(name);
    if (seen.size >= MAX_ALLOWLIST) break;
  }
  return [...seen];
}

export function roomAiDefaults(db: DB): RoomAiDefaults {
  const settings = effectiveAiSettings(db);
  return {
    enabled: settings.AI_Default_Enabled === true || settings.AI_Default_Enabled === 'true',
    gating: normalGating(settings.AI_Default_Gating, 'gated'),
    effort: normalEffort(settings.AI_Reasoning_Effort_Default, 'low'),
  };
}

export function getRoomAiState(db: DB, roomId: string): RoomAiState {
  const defaults = roomAiDefaults(db);
  const row = db
    .prepare('SELECT enabled, gating, allowed, effort, temp FROM room_ai_state WHERE room_id = ?')
    .get(roomId) as
    | { enabled: number; gating: string; allowed: string; effort: string; temp: number | null }
    | undefined;
  if (!row) {
    return {
      declared: false,
      enabled: defaults.enabled,
      gating: defaults.gating,
      allowed: [],
      effort: defaults.effort,
      temp: null,
    };
  }
  let allowed: string[] = [];
  try {
    allowed = normalAllowed(JSON.parse(row.allowed));
  } catch {
    allowed = [];
  }
  return {
    declared: true,
    enabled: row.enabled === 1,
    gating: normalGating(row.gating, defaults.gating),
    allowed,
    effort: normalEffort(row.effort, defaults.effort),
    temp: row.temp === null ? null : Math.min(TEMP_RANGE[1], Math.max(TEMP_RANGE[0], row.temp)),
  };
}

export interface RoomStateInput {
  enabled?: unknown;
  gating?: unknown;
  allowed?: unknown;
  effort?: unknown;
  temp?: unknown;
}

export interface RoomStateSave {
  state?: RoomAiState;
  errors: string[];
}

export function saveRoomAiState(
  db: DB,
  roomId: string,
  input: RoomStateInput,
  userId: string,
  at = new Date().toISOString(),
): RoomStateSave {
  const current = getRoomAiState(db, roomId);
  const errors: string[] = [];
  const enabled = input.enabled === undefined ? current.enabled : input.enabled === true || input.enabled === 'true';
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    errors.push('enabled must be a boolean');
  }
  const gating = input.gating === undefined ? current.gating : normalGating(input.gating, current.gating);
  if (input.gating !== undefined && !GATING_MODES.includes(input.gating as GatingMode)) {
    errors.push(`gating must be ${GATING_MODES.join(' or ')}`);
  }
  const allowed = input.allowed === undefined ? current.allowed : normalAllowed(input.allowed);
  if (input.allowed !== undefined && !Array.isArray(input.allowed)) {
    errors.push('allowed must be an array of usernames');
  }
  const effort = input.effort === undefined ? current.effort : normalEffort(input.effort, current.effort);
  if (input.effort !== undefined && !EFFORTS.includes(input.effort as ReasoningEffort)) {
    errors.push(`effort must be one of ${EFFORTS.join(', ')}`);
  }
  let temp = current.temp;
  if (input.temp !== undefined) {
    if (input.temp === null || input.temp === '') temp = null;
    else {
      temp = typeof input.temp === 'number' ? input.temp : Number(input.temp);
      if (!Number.isFinite(temp) || temp < TEMP_RANGE[0] || temp > TEMP_RANGE[1]) {
        errors.push(`temp must be between ${TEMP_RANGE[0]} and ${TEMP_RANGE[1]} or empty`);
      }
    }
  }
  if (errors.length > 0) return { errors };
  db.prepare(
    `INSERT INTO room_ai_state (room_id, enabled, gating, allowed, effort, temp, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(room_id) DO UPDATE SET
       enabled = excluded.enabled,
       gating = excluded.gating,
       allowed = excluded.allowed,
       effort = excluded.effort,
       temp = excluded.temp,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(roomId, enabled ? 1 : 0, gating, JSON.stringify(allowed), effort, temp, at, userId);
  return { state: getRoomAiState(db, roomId), errors: [] };
}

export function resetRoomAiState(db: DB, roomId: string): void {
  db.prepare('DELETE FROM room_ai_state WHERE room_id = ?').run(roomId);
}

/** True when the room itself wrote `enabled: false`; that refuses even /ai ask. */
export function roomAiDisabled(db: DB, roomId: string): boolean {
  const state = getRoomAiState(db, roomId);
  return state.declared && !state.enabled;
}

/** The room's temperature/effort override, layered over the workspace overrides. */
export function roomEngineOverrides(
  db: DB,
  roomId: string,
  base: Record<string, unknown>,
): Record<string, unknown> {
  const state = getRoomAiState(db, roomId);
  const overrides: Record<string, unknown> = { ...base };
  if (state.temp !== null) overrides.AI_Temperature = String(state.temp);
  if (state.effort !== 'default') overrides.AI_Reasoning_Effort_Default = state.effort;
  return overrides;
}
