/**
 * Timing for automatic WebSocket reconnects. This module deliberately knows nothing
 * about the socket or the page: every scheduled retry takes the next step, whether it
 * was triggered by the timer, by a person pressing Reconnect, or by the browser
 * reporting that the network returned.
 */

export const RECONNECT_INITIAL_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_STABLE_MS = 10_000;
const JITTER = 0.2;
const MAX_STEP = 5;

export class ReconnectSchedule {
  private step = 0;

  /** Return the wait before the next attempt and advance to the following step. */
  nextDelay(random: () => number = Math.random): number {
    const nominal = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_INITIAL_MS * 2 ** Math.min(this.step, MAX_STEP),
    );
    this.step = Math.min(this.step + 1, MAX_STEP);
    const sample = Math.min(1, Math.max(0, random()));
    const variation = 1 + (sample * 2 - 1) * JITTER;
    return Math.min(RECONNECT_MAX_MS, Math.round(nominal * variation));
  }

  /**
   * Account for a connection that has just ended. A connection that stayed up long
   * enough starts the next outage from the beginning; a brief one continues the climb.
   */
  connectionEnded(openForMs: number): void {
    if (openForMs >= RECONNECT_STABLE_MS) this.reset();
  }

  /** Start a session, or a stable connection, from the first step. */
  reset(): void {
    this.step = 0;
  }
}
