/**
 * A small in-process failure counter for the credential endpoints. There is no shared
 * store because Inumio is one process; a restart clears the counters, which is an
 * acceptable trade for keeping the auth path dependency-free.
 *
 * Keys always include the username (or user id) and the client address, so one slow
 * typist cannot lock a whole office out and a password spray still has to spread
 * across accounts. Successful attempts clear the key.
 */

export interface AttemptLimit {
  /** Failed attempts allowed in one window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export const DEFAULT_LOGIN_LIMIT: AttemptLimit = { limit: 10, windowMs: 15 * 60 * 1000 };
export const DEFAULT_PASSKEY_LIMIT: AttemptLimit = { limit: 20, windowMs: 15 * 60 * 1000 };
export const DEFAULT_PASSWORD_LIMIT: AttemptLimit = { limit: 8, windowMs: 15 * 60 * 1000 };
export const DEFAULT_RECOVERY_LIMIT: AttemptLimit = { limit: 8, windowMs: 15 * 60 * 1000 };
export const DEFAULT_SETUP_LIMIT: AttemptLimit = { limit: 8, windowMs: 15 * 60 * 1000 };
/** Public registrations: count every attempt, not only failures. */
export const DEFAULT_REGISTRATION_LIMIT: AttemptLimit = { limit: 5, windowMs: 10 * 60 * 1000 };
/** Human message posts: per user, short window. */
export const DEFAULT_MESSAGE_LIMIT: AttemptLimit = { limit: 20, windowMs: 10 * 1000 };

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface FailureLimiter {
  check(key: string): RateLimitResult;
  failure(key: string): RateLimitResult;
  success(key: string): void;
  clear(): void;
  /**
   * The latest lock expiry for any bucket whose key ends in this identity, or null.
   * Keys are `prefix:clientAddress:identity`, so this sees every source address for
   * one username without exposing the bucket layout to callers.
   */
  lockedUntil(identity: string): number | null;
  /** Drop every bucket for this identity, whichever source address opened it. */
  clearIdentity(identity: string): void;
}

interface Window {
  failures: number;
  resetAt: number;
}

export function createFailureLimiter(
  options: AttemptLimit,
  now: () => number = () => Date.now(),
): FailureLimiter {
  const windows = new Map<string, Window>();
  // A spray can invent usernames faster than a window expires. Bound the map so it
  // cannot become an unbounded memory sink; the oldest window is evicted first.
  const MAX_WINDOWS = 10_000;

  function prune(at: number): void {
    if (windows.size < 512) return;
    for (const [key, window] of windows) {
      if (window.resetAt <= at) windows.delete(key);
    }
    while (windows.size >= MAX_WINDOWS) {
      const oldest = windows.keys().next().value;
      if (oldest === undefined) break;
      windows.delete(oldest);
    }
  }

  function check(key: string): RateLimitResult {
    const at = now();
    const window = windows.get(key);
    if (!window || window.resetAt <= at) {
      if (window) windows.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (window.failures < options.limit) return { allowed: true, retryAfterSeconds: 0 };
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
    };
  }

  function failure(key: string): RateLimitResult {
    const at = now();
    prune(at);
    let window = windows.get(key);
    if (!window || window.resetAt <= at) {
      window = { failures: 0, resetAt: at + options.windowMs };
      windows.set(key, window);
    }
    window.failures += 1;
    if (window.failures >= options.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  function keysForIdentity(identity: string): string[] {
    const suffix = `:${identity.trim().toLowerCase()}`;
    const matches: string[] = [];
    for (const key of windows.keys()) {
      if (key.endsWith(suffix)) matches.push(key);
    }
    return matches;
  }

  return {
    check,
    failure,
    success(key: string): void {
      windows.delete(key);
    },
    clear(): void {
      windows.clear();
    },
    lockedUntil(identity: string): number | null {
      const at = now();
      let latest = 0;
      for (const key of keysForIdentity(identity)) {
        const window = windows.get(key);
        if (!window || window.failures < options.limit || window.resetAt <= at) continue;
        if (window.resetAt > latest) latest = window.resetAt;
      }
      return latest > 0 ? latest : null;
    },
    clearIdentity(identity: string): void {
      for (const key of keysForIdentity(identity)) windows.delete(key);
    },
  };
}
