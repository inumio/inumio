import type { DB } from './db.js';
import type { PresenceStatus, UserState } from '../shared/types.js';
import {
  getUserStateRow,
  listUserStateRows,
  toUserState,
  updateUserLastActive,
  updateUserManualStatus,
} from './store.js';
import type { Realtime } from './ws.js';

export const DEFAULT_IDLE_AWAY_MS = 5 * 60 * 1000;
const DEFAULT_SWEEP_MS = 5 * 1000;

export interface PresenceOptions {
  /** Inactivity before an automatic online user becomes away. Defaults to five minutes. */
  idleAwayMs?: number;
  /** How often the service checks for newly idle users. */
  sweepMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export interface PresenceService {
  /** Every user, with effective status computed from connections, activity and manual choice. */
  states(): UserState[];
  stateFor(userId: string): UserState | undefined;
  /** Registers one live socket. Returns the snapshot to send with the ready frame. */
  connected(userId: string): UserState[];
  disconnected(userId: string): void;
  /** Consumer activity from pointer, keyboard, focus or an explicit client heartbeat. */
  touch(userId: string): void;
  /** Persists the manual choice and announces the resulting effective state. */
  setManualStatus(userId: string, status: PresenceStatus): UserState | undefined;
  /** Re-announce a profile or manual-state change even when the dot colour did not change. */
  refresh(userId: string): UserState | undefined;
  /** Drop in-memory state for an account that no longer exists. */
  forget(userId: string): void;
  close(): void;
}

interface LiveUser {
  connections: number;
  lastActive: number;
}

/**
 * Presence is per user, not per socket: two tabs of the same account keep one online
 * user. A disconnected user is always offline, even if their saved manual choice was
 * away; the choice applies again on their next connection.
 */
export function createPresence(
  db: DB,
  realtime: Pick<Realtime, 'broadcastAll'>,
  options: PresenceOptions = {},
): PresenceService {
  const idleAwayMs = options.idleAwayMs ?? DEFAULT_IDLE_AWAY_MS;
  const sweepMs = options.sweepMs ?? DEFAULT_SWEEP_MS;
  const now = options.now ?? (() => Date.now());
  const live = new Map<string, LiveUser>();
  const lastStatus = new Map<string, PresenceStatus>();

  function effective(row: ReturnType<typeof getUserStateRow>, entry: LiveUser | undefined, at: number): PresenceStatus {
    if (!row) return 'offline';
    if (!entry || entry.connections <= 0) return 'offline';
    if (row.manual_status !== 'online') return row.manual_status;
    return at - entry.lastActive >= idleAwayMs ? 'away' : 'online';
  }

  function build(row: NonNullable<ReturnType<typeof getUserStateRow>>): UserState {
    const entry = live.get(row.id);
    const at = now();
    const state = toUserState(row);
    return {
      ...state,
      status: effective(row, entry, at),
      lastActiveAt: entry ? new Date(entry.lastActive).toISOString() : row.last_active_at,
    };
  }

  function stateFor(userId: string): UserState | undefined {
    const row = getUserStateRow(db, userId);
    return row ? build(row) : undefined;
  }

  function broadcast(state: UserState): void {
    realtime.broadcastAll({ type: 'presence', state });
  }

  function rememberAndAnnounce(state: UserState, force = false): UserState {
    const previous = lastStatus.get(state.userId);
    lastStatus.set(state.userId, state.status);
    if (force || (previous !== undefined && previous !== state.status)) broadcast(state);
    return state;
  }

  function states(): UserState[] {
    return listUserStateRows(db).map(build);
  }

  function connected(userId: string): UserState[] {
    const before = stateFor(userId);
    const at = now();
    const entry = live.get(userId);
    if (entry) {
      entry.connections += 1;
      entry.lastActive = at;
    } else {
      live.set(userId, { connections: 1, lastActive: at });
    }
    updateUserLastActive(db, userId, new Date(at).toISOString());
    const after = stateFor(userId);
    if (after) rememberAndAnnounce(after, before?.status !== after.status);
    return states();
  }

  function disconnected(userId: string): void {
    const entry = live.get(userId);
    if (!entry) return;
    const before = stateFor(userId);
    entry.connections -= 1;
    if (entry.connections <= 0) live.delete(userId);
    const at = new Date().toISOString();
    updateUserLastActive(db, userId, at);
    const after = stateFor(userId);
    if (after) rememberAndAnnounce(after, before?.status !== after.status);
  }

  function touch(userId: string): void {
    const entry = live.get(userId);
    if (!entry) return;
    const before = stateFor(userId);
    entry.lastActive = now();
    const after = stateFor(userId);
    if (after) rememberAndAnnounce(after, before?.status !== after.status);
  }

  function refresh(userId: string): UserState | undefined {
    const state = stateFor(userId);
    return state ? rememberAndAnnounce(state, true) : undefined;
  }

  function forget(userId: string): void {
    live.delete(userId);
    lastStatus.delete(userId);
  }

  function setManualStatus(userId: string, status: PresenceStatus): UserState | undefined {
    updateUserManualStatus(db, userId, status);
    if (status === 'online') {
      const entry = live.get(userId);
      if (entry) {
        entry.lastActive = now();
        updateUserLastActive(db, userId, new Date(entry.lastActive).toISOString());
      }
    }
    return refresh(userId);
  }

  const sweep = setInterval(() => {
    const at = now();
    for (const [userId, entry] of live) {
      const row = getUserStateRow(db, userId);
      if (!row) continue;
      const status = effective(row, entry, at);
      const previous = lastStatus.get(userId);
      if (status === previous) continue;
      lastStatus.set(userId, status);
      broadcast(build(row));
    }
  }, sweepMs);
  sweep.unref();

  return {
    states,
    stateFor,
    connected,
    disconnected,
    touch,
    setManualStatus,
    refresh,
    forget,
    close(): void {
      clearInterval(sweep);
      live.clear();
      lastStatus.clear();
    },
  };
}
