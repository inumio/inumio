import type { UpdateConfig } from '../server/config.js';
import type {
  AdminUpdatesView,
  UpdateAttempt,
  UpdateErrorCode,
  UpdateFeed,
  UpdateRelease,
} from '../shared/updater.js';
import {
  fetchUpdateFeed,
  selectUpdate,
  UpdateFeedError,
  UpdateNetworkError,
} from './feed.js';
import { planUpgradePath } from './path.js';
import { readUpdateState, writeUpdateState, type UpdateState } from './state.js';

export class UpdateCheckUnavailableError extends Error {
  readonly code: UpdateErrorCode | 'check_unavailable';

  constructor(message: string, code: UpdateErrorCode | 'check_unavailable' = 'check_unavailable') {
    super(message);
    this.name = 'UpdateCheckUnavailableError';
    this.code = code;
  }
}

export interface UpdateServiceOptions {
  update: UpdateConfig;
  currentVersion: string;
  production: boolean;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function timestamp(value: Date): string {
  return value.toISOString();
}

function errorAttempt(
  now: Date,
  currentVersion: string,
  code: UpdateErrorCode,
  message: string,
): UpdateAttempt {
  return { at: timestamp(now), currentVersion, outcome: 'error', code, message };
}

/**
 * The single place the application asks about releases. A view read performs no network
 * I/O. Only `check()`, entered from an authenticated administrator's explicit action,
 * opens the configured feed connection.
 */
export class UpdateService {
  private readonly update: UpdateConfig;
  private readonly currentVersion: string;
  private readonly production: boolean;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly timeoutMs: number | undefined;
  private inFlight: Promise<AdminUpdatesView> | undefined;

  constructor(options: UpdateServiceOptions) {
    this.update = options.update;
    this.currentVersion = options.currentVersion;
    this.production = options.production;
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
  }

  private hasFeedKey(): boolean {
    return this.update.trustedKeys.some((key) => key.role === 'feed' && !key.revoked);
  }

  private unavailableReason(): string | undefined {
    if (this.update.configError) return this.update.configError;
    if (!this.update.feedUrl) return 'This installation has no update feed configured.';
    if (!this.hasFeedKey()) return 'The update feed has no trusted signing key configured.';
    return undefined;
  }

  private readStateSafe(): { state?: UpdateState; error?: string } {
    try {
      return { state: readUpdateState(this.update.statePath) };
    } catch {
      return { error: 'The update check history could not be read.' };
    }
  }

  /** Build the admin view without contacting the feed. */
  view(): AdminUpdatesView {
    const unavailable = this.unavailableReason();
    const read = this.readStateSafe();
    const state = read.state ?? { formatVersion: 1 as const };
    const reason = unavailable ?? read.error;
    const applicable = (attempt: UpdateAttempt | undefined): UpdateAttempt | undefined =>
      attempt && attempt.currentVersion === this.currentVersion ? attempt : undefined;
    return {
      checkAvailable: reason === undefined,
      installAvailable: false,
      rollbackAvailable: false,
      currentVersion: this.currentVersion,
      channel: this.update.channel,
      feedUrl: this.update.feedUrl ?? null,
      feedSource: this.update.source,
      ...(reason ? { unavailableReason: reason } : {}),
      ...(applicable(state.lastAttempt) ? { lastAttempt: applicable(state.lastAttempt) } : {}),
      ...(applicable(state.lastSuccessful)
        ? { lastSuccessful: applicable(state.lastSuccessful) }
        : {}),
    };
  }

  /**
   * The release from the current version's latest successful check that is actually
   * available for installation. The browser cannot supply a URL; installation downloads
   * only this feed-signed package reference.
   */
  checkedRelease(): UpdateRelease | undefined {
    const read = this.readStateSafe();
    const attempt = read.state?.lastAttempt;
    if (
      !attempt ||
      attempt.currentVersion !== this.currentVersion ||
      attempt.outcome !== 'available' ||
      !attempt.release?.package
    ) {
      return undefined;
    }
    return attempt.release;
  }

  /** The signed bridge path to the selected release, when the feed declares direct edges. */
  checkedPath(): UpdateRelease[] | undefined {
    const read = this.readStateSafe();
    const attempt = read.state?.lastAttempt;
    if (
      !attempt ||
      attempt.currentVersion !== this.currentVersion ||
      attempt.outcome !== 'available' ||
      !attempt.release?.package ||
      !attempt.path ||
      attempt.path.length === 0
    ) {
      return undefined;
    }
    return attempt.path;
  }

  /** Run one deliberate manual check. Simultaneous requests share it. */
  check(): Promise<AdminUpdatesView> {
    if (this.inFlight) return this.inFlight;
    const work = this.performCheck().finally(() => {
      if (this.inFlight === work) this.inFlight = undefined;
    });
    this.inFlight = work;
    return work;
  }

  private async performCheck(): Promise<AdminUpdatesView> {
    const unavailable = this.unavailableReason();
    if (unavailable) throw new UpdateCheckUnavailableError(unavailable);
    const feedUrl = this.update.feedUrl;
    if (!feedUrl) throw new UpdateCheckUnavailableError('This installation has no update feed configured.');

    let state: UpdateState;
    try {
      state = readUpdateState(this.update.statePath);
    } catch {
      throw new UpdateCheckUnavailableError(
        'The update check history could not be read; an operator must inspect the updater state.',
        'state_unreadable',
      );
    }

    const checkedAt = this.now();
    let attempt: UpdateAttempt;
    let feed: UpdateFeed | undefined;
    try {
      feed = await fetchUpdateFeed({
        feedUrl,
        channel: this.update.channel,
        trustedKeys: this.update.trustedKeys,
        production: this.production,
        now: checkedAt,
        ...(this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs }),
        ...(this.fetchImpl === undefined ? {} : { fetchImpl: this.fetchImpl }),
      });
      if (
        state.highWater &&
        state.highWater.feedUrl === feedUrl &&
        state.highWater.channel === this.update.channel &&
        feed.sequence < state.highWater.sequence
      ) {
        throw new UpdateFeedError(
          'feed_stale',
          'This update feed is older than one this installation has already accepted.',
        );
      }
      const release = selectUpdate(feed, this.currentVersion);
      let path: UpdateRelease[] | undefined;
      if (release) {
        try {
          const plan = planUpgradePath(
            feed.releases.map((candidate) => ({
              version: candidate.version,
              releaseId: candidate.releaseId,
              channel: candidate.channel,
              directFrom: candidate.directFrom ?? [],
            })),
            this.currentVersion,
            release.version,
            this.update.channel,
          );
          if (plan && plan.steps.length > 0) {
            const byVersion = new Map(feed.releases.map((candidate) => [candidate.version, candidate]));
            path = plan.steps.map((step) => byVersion.get(step.release.version)!);
          }
        } catch {
          path = undefined;
        }
      }
      attempt = release
        ? {
            at: timestamp(checkedAt),
            currentVersion: this.currentVersion,
            outcome: 'available',
            release,
            ...(path ? { path } : {}),
          }
        : {
            at: timestamp(checkedAt),
            currentVersion: this.currentVersion,
            outcome: 'up-to-date',
          };
    } catch (error) {
      if (error instanceof UpdateFeedError) {
        const message =
          error.code === 'feed_expired'
            ? 'The update feed has expired; Inumio did not use it.'
            : error.code === 'feed_stale'
              ? error.message
              : 'The update feed could not be verified.';
        console.warn(`update check refused (${error.code})`);
        attempt = errorAttempt(checkedAt, this.currentVersion, error.code, message);
      } else if (error instanceof UpdateNetworkError) {
        console.warn('update check failed (network)');
        attempt = errorAttempt(checkedAt, this.currentVersion, 'network', error.message);
      } else {
        console.warn('update check failed (unexpected)');
        attempt = errorAttempt(
          checkedAt,
          this.currentVersion,
          'network',
          'The update feed could not be checked.',
        );
      }
    }

    const next: UpdateState = { ...state, lastAttempt: attempt };
    if (attempt.outcome !== 'error') {
      next.lastSuccessful = attempt;
      next.highWater = {
        feedUrl,
        channel: this.update.channel,
        sequence: feed?.sequence ?? state.highWater?.sequence ?? 0,
        at: timestamp(checkedAt),
      };
    }
    try {
      writeUpdateState(this.update.statePath, next);
    } catch {
      throw new UpdateCheckUnavailableError(
        'The update check result could not be saved; Inumio will not use an unrecorded result.',
        'state_unreadable',
      );
    }
    return this.view();
  }
}
