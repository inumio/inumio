import type { Realtime } from './ws.js';
import type {
  PublicUser,
  TypingController,
  TypingHandle,
  TypingSource,
  TypingUser,
} from '../shared/types.js';

/**
 * How long a typing entry survives without a touch. This is the same 15 s lapse the
 * client indicator uses, and it is the reason a client that dies
 * mid-word needs no cleanup: the entry expires and the room is told.
 */
const DEFAULT_TTL_MS = 15_000;

/**
 * How often an agent or image lane renews its indicator. The text lane and the image
 * lane both keep work in flight far longer than the 15 s lapse, so the renewal has to
 * sit well inside it. 5 s is the cadence the indicator uses.
 */
const DEFAULT_KEEP_ALIVE_MS = 5_000;

interface Entry {
  roomId: string;
  key: string;
  actorId: string;
  username: string;
  source: TypingSource;
  nonce: string;
  timer?: NodeJS.Timeout;
  keepAlive?: NodeJS.Timeout;
}

export interface TypingOptions {
  ttlMs?: number;
  keepAliveMs?: number;
}

export interface Typing extends TypingController {
  /** Stop a human's indicator immediately (the composer sent `active: false`). */
  stop(roomId: string, userId: string): void;
  /** The current snapshot for a room, newest state first as the client receives it. */
  users(roomId: string): TypingUser[];
  close(): void;
}

function snapshotOf(roomId: string, entries: Iterable<Entry>): TypingUser[] {
  const seen = new Set<string>();
  const users: TypingUser[] = [];
  for (const entry of [...entries].filter((candidate) => candidate.roomId === roomId)) {
    // Two agent leases can be in flight for the same room and the same bot. The line
    // says the name once; the snapshot keeps the source for the record. A human is
    // already one entry per person, so this only folds the bot's overlapping lanes.
    const key = `${entry.source}:${entry.username}`;
    if (seen.has(key)) continue;
    seen.add(key);
    users.push({ username: entry.username, source: entry.source });
  }
  return users.sort(
    (a, b) => a.username.localeCompare(b.username) || a.source.localeCompare(b.source),
  );
}

/**
 * The room typing registry.
 *
 * The server owns the truth, not the client: every start, stop and lapse is a full
 * snapshot broadcast to the room, so two people typing at once cannot leave one of the
 * lines stuck. Human entries are kept alive by the composer's own 5 s refresh; agent
 * and image entries renew themselves because the lane that started them may be waiting
 * on an engine or a GPU for minutes.
 */
export function createTyping(realtime: Realtime, options: TypingOptions = {}): Typing {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const keepAliveMs = options.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS;
  const rooms = new Map<string, Map<string, Entry>>();
  let closed = false;
  let leases = 0;

  function roomEntries(roomId: string): Map<string, Entry> {
    let entries = rooms.get(roomId);
    if (!entries) {
      entries = new Map();
      rooms.set(roomId, entries);
    }
    return entries;
  }

  function publish(roomId: string): void {
    if (closed) return;
    realtime.broadcast(roomId, {
      type: 'typing',
      typing: { roomId, users: snapshotOf(roomId, roomEntries(roomId).values()) },
    });
  }

  function clear(entry: Entry): void {
    clearTimeout(entry.timer);
    if (entry.keepAlive) clearInterval(entry.keepAlive);
    const entries = rooms.get(entry.roomId);
    if (!entries || entries.get(entry.key)?.nonce !== entry.nonce) return;
    entries.delete(entry.key);
    if (entries.size === 0) rooms.delete(entry.roomId);
    publish(entry.roomId);
  }

  function arm(entry: Entry): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => clear(entry), ttlMs);
    entry.timer.unref?.();
  }

  function begin(
    roomId: string,
    actor: Pick<PublicUser, 'id' | 'username'>,
    source: TypingSource,
  ): TypingHandle {
    // A person has one composer per room, so repeated starts only re-arm that person's
    // entry. Agent and image work can overlap in one room; each lease gets its own key
    // so the first lane to finish cannot clear the line for the second.
    const key =
      source === 'user' ? `user:${actor.id}` : `lease:${(leases += 1)}:${source}:${actor.id}`;
    const entries = roomEntries(roomId);
    const existing = entries.get(key);
    if (existing) {
      existing.username = actor.username;
      arm(existing);
      // Re-issue the snapshot, not just the lease: a client that subscribed after the
      // first frame (or reconnected) learns the line from the next refresh, exactly as
      // the 5 s typing refresh does.
      publish(roomId);
      return handleFor(existing);
    }

    const entry: Entry = {
      roomId,
      key,
      actorId: actor.id,
      username: actor.username,
      source,
      nonce: `${key}:${Math.random().toString(36).slice(2)}`,
    };
    arm(entry);
    if (source !== 'user') {
      entry.keepAlive = setInterval(() => {
        if (entries.get(key)?.nonce !== entry.nonce) return;
        arm(entry);
        publish(roomId);
      }, keepAliveMs);
      entry.keepAlive.unref?.();
    }
    entries.set(key, entry);
    publish(roomId);
    return handleFor(entry);
  }

  function handleFor(entry: Entry): TypingHandle {
    return {
      touch(): void {
        const entries = rooms.get(entry.roomId);
        if (entries?.get(entry.key)?.nonce === entry.nonce) arm(entry);
      },
      end(): void {
        clear(entry);
      },
    };
  }

  function stop(roomId: string, userId: string): void {
    const entry = rooms.get(roomId)?.get(`user:${userId}`);
    if (entry) clear(entry);
  }

  function users(roomId: string): TypingUser[] {
    const entries = rooms.get(roomId);
    return entries ? snapshotOf(roomId, entries.values()) : [];
  }

  function close(): void {
    closed = true;
    for (const entries of rooms.values()) {
      for (const entry of entries.values()) {
        clearTimeout(entry.timer);
        if (entry.keepAlive) clearInterval(entry.keepAlive);
      }
    }
    rooms.clear();
  }

  return { begin, stop, users, close };
}
