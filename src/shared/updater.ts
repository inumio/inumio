/**
 * The update wire contract shared by the application, the install tooling and the
 * release packaging. Nothing here performs I/O: verification lives on the server, and
 * the browser only renders the authenticated result it receives from the admin API.
 */

export const UPDATE_FEED_KIND = 'inumio.update-feed';
export const UPDATE_FEED_FORMAT = 1;
export const UPDATE_ENVELOPE_FORMAT = 1;
export const UPDATE_CHANNEL_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const UPDATE_PACKAGE_FORMAT = 'inumio-tar-gz-v1';
/** Default delay between automatic update checks (six hours). */
export const UPDATE_AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface SignedUpdateDocument {
  formatVersion: number;
  payload: string;
  signatures: Array<{
    keyId: string;
    algorithm: string;
    signature: string;
  }>;
}

export type UpdateKeyRole = 'feed' | 'release';

export interface UpdateTrustedKey {
  keyId: string;
  role: UpdateKeyRole;
  /** SPKI DER, base64url. */
  publicKey: string;
  notBefore?: string;
  notAfter?: string;
  revoked?: boolean;
}

/**
 * One release in a signed channel index. A signing key can publish a version here;
 * package installation separately verifies the signed release manifest.
 */
export interface UpdatePackage {
  format: typeof UPDATE_PACKAGE_FORMAT;
  /** HTTPS (or loopback HTTP in development) package URL, signed by the feed key. */
  url: string;
  size: number;
  /** SHA-256 of the outer archive, signed by the feed key. */
  sha256: string;
}

export interface UpdateRelease {
  version: string;
  channel: string;
  releaseId: string;
  publishedAt: string;
  notes?: string;
  package?: UpdatePackage;
  /** Signed feed hint copied from the release manifest's upgrade.directFrom. */
  directFrom?: string[];
}

export interface UpdateFeed {
  kind: typeof UPDATE_FEED_KIND;
  formatVersion: typeof UPDATE_FEED_FORMAT;
  channel: string;
  /** Monotonic per channel; protects a client from accepting an older index. */
  sequence: number;
  publishedAt: string;
  expiresAt: string;
  releases: UpdateRelease[];
}

export type UpdateErrorCode =
  | 'not_configured'
  | 'trust_unavailable'
  | 'network'
  | 'feed_invalid'
  | 'feed_stale'
  | 'feed_expired'
  | 'state_unreadable';

export interface UpdateAttempt {
  at: string;
  /** The application version the result was calculated against. */
  currentVersion: string;
  outcome: 'available' | 'up-to-date' | 'error';
  release?: UpdateRelease;
  /** Signed path from the installed version to the selected release, including the target. */
  path?: UpdateRelease[];
  code?: UpdateErrorCode;
  message?: string;
}

/**
 * The path the browser may follow from a checked result. A result without a recorded
 * path is still a one-step candidate when the feed predates directFrom hints, or when
 * its directFrom list includes the running version. The signed release manifest makes
 * the final direct-edge decision when the package is prepared.
 */
export function checkedUpgradePath(
  attempt: UpdateAttempt | undefined,
  currentVersion: string,
): UpdateRelease[] | undefined {
  if (
    !attempt ||
    attempt.currentVersion !== currentVersion ||
    attempt.outcome !== 'available' ||
    !attempt.release?.package
  ) {
    return undefined;
  }
  if (attempt.path && attempt.path.length > 0) return attempt.path;
  const directFrom = attempt.release.directFrom;
  if (directFrom === undefined || directFrom.includes(currentVersion)) {
    return [attempt.release];
  }
  return undefined;
}

export type UpdateJobState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'rolled_back'
  | 'interrupted';

export interface UpdateJobView {
  id: string;
  state: UpdateJobState;
  stage?: string;
  createdAt: string;
  updatedAt: string;
  fromVersion?: string;
  toVersion?: string;
  fromReleaseId?: string;
  toReleaseId?: string;
  message?: string;
  rollbackError?: string;
  snapshotId?: string;
  /** Defaults to update for records created before rollback jobs existed. */
  kind?: 'update' | 'rollback';
  /** The completed update whose restore point this rollback used. */
  restoreOf?: string;
  /** The safety snapshot taken before a manual restore. */
  safetySnapshotId?: string;
  /** Whether the update snapshot directory is still retained. */
  restoreAvailable?: boolean;
  /** Whether the rollback safety-copy directory is still retained. */
  reinstatementAvailable?: boolean;
  /**
   * Whether the release this snapshot would restore to is still present in the managed
   * release store. When false, an administrator can acquire the exact release from the
   * update feed or by uploading its package before restoring.
   */
  fromReleaseAvailable?: boolean;
  /** Another update must not start until an operator recovers this installation. */
  recoveryRequired?: boolean;
  /** When an operator cleared an interrupted/failed job through the host recovery command. */
  recoveredAt?: string;
  recoveredBy?: string;
}

export interface UpdateUploadView {
  uploadId: string;
  name: string;
  size: number;
  received: number;
  chunkSize: number;
  complete: boolean;
}

export interface UpdatePreparationView {
  preparationId: string;
  manifestSha256: string;
  version: string;
  releaseId: string;
  channel: string;
  publishedAt: string;
  notes?: string;
  fromVersion: string;
  pendingMigrations: number[];
  blockers: string[];
  warnings: string[];
  canStart: boolean;
  /** Set when this package was verified to restore the completed job with this id. */
  restoreOf?: string;
}

export interface UpdatePathPreparationView {
  fromVersion: string;
  targetVersion: string;
  targetReleaseId: string;
  /** Each step's plan edge; the final entry is the target release. */
  steps: UpdatePreparationView[];
  pendingMigrations: number[];
  blockers: string[];
  warnings: string[];
  canStart: boolean;
}

export interface UpdateHistoryView {
  jobs: UpdateJobView[];
}

export interface UpdateControllerView {
  available: boolean;
  reason?: string;
  canStart: boolean;
  recoveryRequired?: boolean;
  blockingJob?: UpdateJobView;
  status?: UpdateControllerStatus;
}

export interface UpdateControllerStatus {
  ok: true;
  activeJob?: UpdateJobView;
  jobs: UpdateJobView[];
}

export interface AdminUpdatesView {
  /** A check can be requested from this installation. */
  checkAvailable: boolean;
  /** A signed release can be installed by the browser on this installation. */
  installAvailable: boolean;
  rollbackAvailable: boolean;
  currentVersion: string;
  channel: string;
  feedUrl: string | null;
  feedSource: 'configured' | 'official' | 'development' | 'none';
  /** Automatic periodic checks are enabled for this installation. Off by default. */
  autoCheck: boolean;
  /** Delay between automatic checks, exposed so the admin UI can explain the cadence. */
  autoCheckIntervalMs: number;
  unavailableReason?: string;
  lastAttempt?: UpdateAttempt;
  lastSuccessful?: UpdateAttempt;
}
