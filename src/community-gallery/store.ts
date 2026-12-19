import crypto from 'node:crypto';
import type { DB } from '../server/db.js';
import type { PublicUser } from '../shared/types.js';
import { userAvatarUrl } from '../server/store.js';
import type {
  CommunityGalleryContributionState,
  CommunityGallerySort,
  CommunityGalleryVote,
  CommunityGalleryVoteSummary,
  ImagePlaygroundCommunityState,
} from '../shared/community-gallery.js';
import { emptyCommunityGalleryVotes } from '../shared/community-gallery.js';

export interface CommunityGalleryContributionRow {
  id: string;
  image_id: string;
  state: CommunityGalleryContributionState;
  added_at: string;
  added_seq: number;
  unpublished_at: string | null;
  blocked_at: string | null;
  blocked_by: string | null;
}

export interface CommunityGalleryImageReference {
  contribution: CommunityGalleryContributionRow;
  image_id: string;
  user_id: string;
  stored_name: string;
  mime: string;
  prompt: string;
  seed: number;
}

export interface CommunityGalleryListingRow {
  id: string;
  image_id: string;
  added_at: string;
  added_seq: number;
  prompt: string;
  seed: number;
  user_id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  avatar_color: string;
  avatar_version: string | null;
  upvotes: number;
  downvotes: number;
  /** The listing viewer's own vote as the stored +/-1 value, or null. */
  viewer_vote: number | null;
}

export interface CommunityGalleryModerationRow {
  id: string;
  added_at: string;
  blocked_at: string | null;
  blocked_by: string | null;
  prompt: string;
  seed: number;
  contributor_id: string;
  contributor_username: string;
  contributor_display_name: string;
  contributor_role: 'admin' | 'member';
  contributor_avatar_color: string;
  contributor_avatar_version: string | null;
  blocker_username: string | null;
  blocker_display_name: string | null;
  blocker_role: 'admin' | 'member' | null;
  blocker_avatar_color: string | null;
  blocker_avatar_version: string | null;
}

function itemById(db: DB, id: string): CommunityGalleryContributionRow | undefined {
  return db
    .prepare('SELECT * FROM community_gallery_items WHERE id = ?')
    .get(id) as CommunityGalleryContributionRow | undefined;
}

function itemByImageId(db: DB, imageId: string): CommunityGalleryContributionRow | undefined {
  return db
    .prepare('SELECT * FROM community_gallery_items WHERE image_id = ?')
    .get(imageId) as CommunityGalleryContributionRow | undefined;
}

function imageOwnerAndSaved(
  db: DB,
  imageId: string,
): { user_id: string; saved_at: string | null } | undefined {
  return db
    .prepare('SELECT user_id, saved_at FROM image_playground_images WHERE id = ?')
    .get(imageId) as { user_id: string; saved_at: string | null } | undefined;
}

function galleryMaxSequence(db: DB): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(added_seq), 0) AS seq FROM community_gallery_items')
    .get() as { seq: number };
  return Number(row.seq);
}

function nextPublicationSeq(db: DB): number {
  return galleryMaxSequence(db) + 1;
}

/**
 * One contribution per image, keyed by image id. The private gallery attaches this state
 * to every saved card so the Share control reflects one of three states.
 */
export function getCommunityContributionStatesForImages(
  db: DB,
  imageIds: string[],
): Map<string, ImagePlaygroundCommunityState> {
  const states = new Map<string, ImagePlaygroundCommunityState>();
  if (imageIds.length === 0) return states;
  const unique = [...new Set(imageIds)];
  const placeholders = unique.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, image_id, state FROM community_gallery_items WHERE image_id IN (${placeholders})`,
    )
    .all(...unique) as unknown as Array<{
    id: string;
    image_id: string;
    state: CommunityGalleryContributionState;
  }>;
  for (const row of rows) {
    states.set(row.image_id, { contributionId: row.id, state: row.state });
  }
  return states;
}

export function getCommunityContributionForImage(
  db: DB,
  imageId: string,
): CommunityGalleryContributionRow | undefined {
  return itemByImageId(db, imageId);
}

function voteSummaryFromRow(row: {
  upvotes: number | bigint;
  downvotes: number | bigint;
  viewer_vote: number | bigint | null;
}): CommunityGalleryVoteSummary {
  return {
    up: Number(row.upvotes),
    down: Number(row.downvotes),
    mine:
      row.viewer_vote === null || row.viewer_vote === undefined
        ? null
        : Number(row.viewer_vote) === 1
          ? 'up'
          : 'down',
  };
}

/**
 * Tallies for a set of images, keyed by image id, including whether `viewerId` has an
 * active vote. Images without any vote rows are simply absent from the map.
 */
export function getCommunityGalleryVotesForImages(
  db: DB,
  imageIds: string[],
  viewerId = '',
): Map<string, CommunityGalleryVoteSummary> {
  const summaries = new Map<string, CommunityGalleryVoteSummary>();
  if (imageIds.length === 0) return summaries;
  const unique = [...new Set(imageIds)];
  const placeholders = unique.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT image_id,
              COALESCE(SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END), 0) AS upvotes,
              COALESCE(SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END), 0) AS downvotes,
              MAX(CASE WHEN user_id = ? THEN value END) AS viewer_vote
         FROM community_gallery_votes
        WHERE image_id IN (${placeholders})
        GROUP BY image_id`,
    )
    .all(viewerId, ...unique) as unknown as Array<{
    image_id: string;
    upvotes: number | bigint;
    downvotes: number | bigint;
    viewer_vote: number | bigint | null;
  }>;
  for (const row of rows) {
    summaries.set(row.image_id, voteSummaryFromRow(row));
  }
  return summaries;
}

export function getCommunityGalleryVoteSummary(
  db: DB,
  imageId: string,
  viewerId = '',
): CommunityGalleryVoteSummary {
  return (
    getCommunityGalleryVotesForImages(db, [imageId], viewerId).get(imageId) ??
    emptyCommunityGalleryVotes()
  );
}

export type CommunityGalleryVoteResult =
  | {
      kind: 'updated';
      contributionId: string;
      imageId: string;
      /** False when the account already had this vote (or had none to clear). */
      changed: boolean;
      votes: CommunityGalleryVoteSummary;
    }
  | { kind: 'missing' }
  | { kind: 'unpublished' };

/**
 * Set, switch or clear one account's vote on a currently published image. Votes are
 * stored against the image, so they survive the contribution being unpublished, blocked
 * and published again, and later votes add to the same tallies.
 */
export function setCommunityGalleryVote(
  db: DB,
  userId: string,
  contributionId: string,
  vote: CommunityGalleryVote | null,
  at = new Date().toISOString(),
): CommunityGalleryVoteResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const reference = getCommunityContributionReference(db, contributionId);
    if (!reference) {
      db.exec('COMMIT');
      return { kind: 'missing' };
    }
    if (reference.contribution.state !== 'published') {
      db.exec('COMMIT');
      return { kind: 'unpublished' };
    }
    const previous = db
      .prepare('SELECT value FROM community_gallery_votes WHERE image_id = ? AND user_id = ?')
      .get(reference.image_id, userId) as { value: number | bigint } | undefined;
    let changed = false;
    if (vote === null) {
      if (previous) {
        db.prepare(
          'DELETE FROM community_gallery_votes WHERE image_id = ? AND user_id = ?',
        ).run(reference.image_id, userId);
        changed = true;
      }
    } else {
      const value = vote === 'up' ? 1 : -1;
      if (!previous || Number(previous.value) !== value) {
        if (previous) {
          db.prepare(
            `UPDATE community_gallery_votes
                SET value = ?, updated_at = ?
              WHERE image_id = ? AND user_id = ?`,
          ).run(value, at, reference.image_id, userId);
        } else {
          db.prepare(
            `INSERT INTO community_gallery_votes
              (image_id, user_id, value, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          ).run(reference.image_id, userId, value, at, at);
        }
        changed = true;
      }
    }
    const votes = getCommunityGalleryVoteSummary(db, reference.image_id, userId);
    db.exec('COMMIT');
    return {
      kind: 'updated',
      contributionId,
      imageId: reference.image_id,
      changed,
      votes,
    };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The original error is the useful one.
    }
    throw error;
  }
}

export function getCommunityContributionById(
  db: DB,
  contributionId: string,
): CommunityGalleryContributionRow | undefined {
  return itemById(db, contributionId);
}

/** The contribution, its private image and the current owner, for authorization checks. */
export function getCommunityContributionReference(
  db: DB,
  contributionId: string,
): CommunityGalleryImageReference | undefined {
  const row = db
    .prepare(
      `SELECT g.id, g.image_id, g.state, g.added_at, g.added_seq, g.unpublished_at, g.blocked_at,
              g.blocked_by, i.user_id, i.stored_name, i.mime, i.prompt, i.seed
         FROM community_gallery_items g
         JOIN image_playground_images i ON i.id = g.image_id
        WHERE g.id = ?`,
    )
    .get(contributionId) as
    | {
        id: string;
        image_id: string;
        state: CommunityGalleryContributionState;
        added_at: string;
        added_seq: number;
        unpublished_at: string | null;
        blocked_at: string | null;
        blocked_by: string | null;
        user_id: string;
        stored_name: string;
        mime: string;
        prompt: string;
        seed: number;
      }
    | undefined;
  if (!row) return undefined;
  return {
    contribution: {
      id: row.id,
      image_id: row.image_id,
      state: row.state,
      added_at: row.added_at,
      added_seq: Number(row.added_seq),
      unpublished_at: row.unpublished_at,
      blocked_at: row.blocked_at,
      blocked_by: row.blocked_by,
    },
    image_id: row.image_id,
    user_id: row.user_id,
    stored_name: row.stored_name,
    mime: row.mime,
    prompt: row.prompt,
    seed: row.seed,
  };
}

export function getCommunityContributionForAdmin(
  db: DB,
  contributionId: string,
): CommunityGalleryImageReference | undefined {
  return getCommunityContributionReference(db, contributionId);
}

/** A published contribution any approved member may read. */
export function getPublishedCommunityContribution(
  db: DB,
  contributionId: string,
): CommunityGalleryImageReference | undefined {
  const reference = getCommunityContributionReference(db, contributionId);
  return reference?.contribution.state === 'published' ? reference : undefined;
}

export function getPublishedContributionForImage(
  db: DB,
  imageId: string,
): CommunityGalleryContributionRow | undefined {
  const row = itemByImageId(db, imageId);
  return row?.state === 'published' ? row : undefined;
}

export function countPublishedContributions(db: DB): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM community_gallery_items WHERE state = 'published'")
    .get() as { n: number };
  return Number(row.n);
}

/** Any contribution at all for this owner: used to decide live-refresh fan-out. */
export function countContributionsForUser(db: DB, userId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM community_gallery_items g
         JOIN image_playground_images i ON i.id = g.image_id
        WHERE i.user_id = ?`,
    )
    .get(userId) as { n: number };
  return Number(row.n);
}

export function countPublishedContributionsForUser(db: DB, userId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM community_gallery_items g
         JOIN image_playground_images i ON i.id = g.image_id
        WHERE i.user_id = ? AND g.state = 'published'`,
    )
    .get(userId) as { n: number };
  return Number(row.n);
}

export type CommunityShareResult =
  | { kind: 'published'; contributionId: string; addedAt: string; alreadyPublished: boolean }
  | { kind: 'missing' }
  | { kind: 'unsaved' }
  | { kind: 'blocked' }
  | { kind: 'full' };

/**
 * Share or republish one saved private image. The row and the publication sequence are
 * written in one transaction; the unique image_id constraint is the final guard against a
 * duplicate contribution.
 */
export function publishCommunityGalleryImage(
  db: DB,
  userId: string,
  imageId: string,
  maxImages: number,
  at = new Date().toISOString(),
): CommunityShareResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const image = imageOwnerAndSaved(db, imageId);
    if (!image || image.user_id !== userId) {
      db.exec('COMMIT');
      return { kind: 'missing' };
    }
    if (!image.saved_at) {
      db.exec('COMMIT');
      return { kind: 'unsaved' };
    }
    const existing = itemByImageId(db, imageId);
    if (existing?.state === 'published') {
      db.exec('COMMIT');
      return {
        kind: 'published',
        contributionId: existing.id,
        addedAt: existing.added_at,
        alreadyPublished: true,
      };
    }
    if (existing?.state === 'blocked') {
      db.exec('COMMIT');
      return { kind: 'blocked' };
    }
    if (countPublishedContributions(db) >= maxImages) {
      db.exec('COMMIT');
      return { kind: 'full' };
    }
    const seq = nextPublicationSeq(db);
    if (existing) {
      db.prepare(
        `UPDATE community_gallery_items
            SET state = 'published', added_at = ?, added_seq = ?, unpublished_at = NULL,
                blocked_at = NULL, blocked_by = NULL
          WHERE id = ?`,
      ).run(at, seq, existing.id);
      db.exec('COMMIT');
      return {
        kind: 'published',
        contributionId: existing.id,
        addedAt: at,
        alreadyPublished: false,
      };
    }
    const contributionId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO community_gallery_items
        (id, image_id, state, added_at, added_seq, unpublished_at, blocked_at, blocked_by)
       VALUES (?, ?, 'published', ?, ?, NULL, NULL, NULL)`,
    ).run(contributionId, imageId, at, seq);
    db.exec('COMMIT');
    return {
      kind: 'published',
      contributionId,
      addedAt: at,
      alreadyPublished: false,
    };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The original error is the useful one.
    }
    throw error;
  }
}

export type CommunityUnpublishResult =
  | { kind: 'unpublished' }
  | { kind: 'unchanged' }
  | { kind: 'blocked' }
  | { kind: 'missing' }
  | { kind: 'forbidden' };

/** An owner takes their own contribution off the public page. The private image stays. */
export function unpublishCommunityGalleryItem(
  db: DB,
  userId: string,
  contributionId: string,
  at = new Date().toISOString(),
): CommunityUnpublishResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const reference = getCommunityContributionReference(db, contributionId);
    if (!reference) {
      db.exec('COMMIT');
      return { kind: 'missing' };
    }
    if (reference.user_id !== userId) {
      db.exec('COMMIT');
      return { kind: 'forbidden' };
    }
    if (reference.contribution.state === 'blocked') {
      db.exec('COMMIT');
      return { kind: 'blocked' };
    }
    if (reference.contribution.state !== 'published') {
      db.exec('COMMIT');
      return { kind: 'unchanged' };
    }
    db.prepare(
      `UPDATE community_gallery_items
          SET state = 'unpublished', unpublished_at = ?
        WHERE id = ? AND state = 'published'`,
    ).run(at, contributionId);
    db.exec('COMMIT');
    return { kind: 'unpublished' };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Original error is more useful.
    }
    throw error;
  }
}

/**
 * An administrator takes a contribution down and blocks re-sharing. It is deliberately
 * allowed from either published or unpublished state so an owner's concurrent unshare
 * cannot defeat the take-down, and it never touches the private image file.
 */
export function blockCommunityGalleryItem(
  db: DB,
  adminId: string,
  contributionId: string,
  at = new Date().toISOString(),
): CommunityGalleryContributionRow | undefined {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = itemById(db, contributionId);
    if (!existing) {
      db.exec('COMMIT');
      return undefined;
    }
    db.prepare(
      `UPDATE community_gallery_items
          SET state = 'blocked', blocked_at = ?, blocked_by = ?
        WHERE id = ?`,
    ).run(at, adminId, contributionId);
    const blocked = itemById(db, contributionId);
    db.exec('COMMIT');
    return blocked;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Original error is more useful.
    }
    throw error;
  }
}

/** Release a block: the contribution becomes unpublished, never publicly visible again. */
export function releaseCommunityGalleryItem(
  db: DB,
  contributionId: string,
  at = new Date().toISOString(),
): 'released' | 'unchanged' | 'missing' {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = itemById(db, contributionId);
    if (!existing) {
      db.exec('COMMIT');
      return 'missing';
    }
    if (existing.state !== 'blocked') {
      db.exec('COMMIT');
      return 'unchanged';
    }
    db.prepare(
      `UPDATE community_gallery_items
          SET state = 'unpublished', blocked_at = NULL, blocked_by = NULL,
              unpublished_at = ?
        WHERE id = ? AND state = 'blocked'`,
    ).run(at, contributionId);
    db.exec('COMMIT');
    return 'released';
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Original error is more useful.
    }
    throw error;
  }
}

/** Highest published sequence right now. The listing snapshot never exceeds this. */
export function communityGalleryPublishedMarker(db: DB): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(added_seq), 0) AS seq FROM community_gallery_items WHERE state = 'published'")
    .get() as { seq: number };
  return Number(row.seq);
}

/**
 * Published contributions at or below the snapshot marker, in the requested order. The
 * marker is read before the list query, so a share that lands during the load is left out
 * of this snapshot and stays unread until the page refreshes.
 */
export function listPublishedCommunityGallery(
  db: DB,
  marker: number,
  sort: CommunityGallerySort,
  viewerId = '',
): CommunityGalleryListingRow[] {
  const order =
    sort === 'shuffle'
      ? 'RANDOM()'
      : sort === 'oldest'
        ? 'g.added_at ASC, g.id ASC'
        : sort === 'popular'
          ? 'popularity DESC, g.added_at DESC, g.id ASC'
          : 'g.added_at DESC, g.id ASC';
  return db
    .prepare(
      `SELECT g.id, g.image_id, g.added_at, g.added_seq,
              i.prompt, i.seed,
              u.id AS user_id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version,
              COALESCE(v.upvotes, 0) AS upvotes,
              COALESCE(v.downvotes, 0) AS downvotes,
              mine.value AS viewer_vote,
              (COALESCE(v.upvotes, 0) - COALESCE(v.downvotes, 0)) AS popularity
         FROM community_gallery_items g
         JOIN image_playground_images i ON i.id = g.image_id
         JOIN users u ON u.id = i.user_id
         LEFT JOIN (
           SELECT image_id,
                  SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END) AS upvotes,
                  SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END) AS downvotes
             FROM community_gallery_votes
            GROUP BY image_id
         ) v ON v.image_id = g.image_id
         LEFT JOIN community_gallery_votes mine
           ON mine.image_id = g.image_id AND mine.user_id = ?
        WHERE g.state = 'published' AND g.added_seq <= ? AND u.deleted_at IS NULL
        ORDER BY ${order}`,
    )
    .all(viewerId, marker) as unknown as CommunityGalleryListingRow[];
}

export function getCommunityGalleryViewMarker(db: DB, userId: string): number | undefined {
  const row = db
    .prepare('SELECT seen_marker FROM community_gallery_views WHERE user_id = ?')
    .get(userId) as { seen_marker: number } | undefined;
  return row === undefined ? undefined : Number(row.seen_marker);
}

/**
 * Advance this account's marker, never past the current published snapshot and never
 * backwards. A read on one device is therefore what clears the hint everywhere.
 */
export function markCommunityGallerySeen(
  db: DB,
  userId: string,
  marker: number,
  at = new Date().toISOString(),
): number {
  // Never past the latest sequence any contribution has received: a marker issued with a
  // listing stays valid even if an item it included was unpublished before this call.
  const capped = Math.max(0, Math.min(marker, galleryMaxSequence(db)));
  db.prepare(
    `INSERT INTO community_gallery_views (user_id, seen_marker, seen_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       seen_marker = MAX(seen_marker, excluded.seen_marker),
       seen_at = excluded.seen_at`,
  ).run(userId, capped, at);
  return Math.max(capped, getCommunityGalleryViewMarker(db, userId) ?? 0);
}

/**
 * Whether a published contribution the viewer did not publish is newer than their last
 * view. A new account with no marker compares against its own creation time, so images
 * that were already public when it arrived are not new.
 */
export function communityGalleryHasNew(db: DB, userId: string): boolean {
  const marker = getCommunityGalleryViewMarker(db, userId);
  if (marker !== undefined) {
    const row = db
      .prepare(
        `SELECT EXISTS(
           SELECT 1 FROM community_gallery_items g
             JOIN image_playground_images i ON i.id = g.image_id
             JOIN users u ON u.id = i.user_id
            WHERE g.state = 'published'
              AND g.added_seq > ?
              AND i.user_id != ?
              AND u.deleted_at IS NULL
         ) AS n`,
      )
      .get(marker, userId) as { n: number };
    return Number(row.n) === 1;
  }
  const row = db
    .prepare(
      `SELECT EXISTS(
         SELECT 1 FROM community_gallery_items g
           JOIN image_playground_images i ON i.id = g.image_id
           JOIN users u ON u.id = i.user_id
           JOIN users viewer ON viewer.id = ?
          WHERE g.state = 'published'
            AND g.added_at > viewer.created_at
            AND i.user_id != ?
            AND u.deleted_at IS NULL
       ) AS n`,
    )
    .get(userId, userId) as { n: number };
  return Number(row.n) === 1;
}

export function getCommunityGallerySortPreference(
  db: DB,
  userId: string,
): CommunityGallerySort | undefined {
  const row = db
    .prepare('SELECT sort_mode FROM community_gallery_preferences WHERE user_id = ?')
    .get(userId) as { sort_mode: CommunityGallerySort } | undefined;
  return row?.sort_mode;
}

export function saveCommunityGallerySortPreference(
  db: DB,
  userId: string,
  sort: CommunityGallerySort,
  at = new Date().toISOString(),
): void {
  db.prepare(
    `INSERT INTO community_gallery_preferences (user_id, sort_mode, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET sort_mode = excluded.sort_mode, updated_at = excluded.updated_at`,
  ).run(userId, sort, at);
}

export function listBlockedCommunityGallery(
  db: DB,
): CommunityGalleryModerationRow[] {
  return db
    .prepare(
      `SELECT g.id, g.added_at, g.blocked_at, g.blocked_by,
              i.prompt, i.seed,
              u.id AS contributor_id, u.username AS contributor_username,
              u.display_name AS contributor_display_name, u.role AS contributor_role,
              u.avatar_color AS contributor_avatar_color,
              u.avatar_version AS contributor_avatar_version,
              b.username AS blocker_username, b.display_name AS blocker_display_name,
              b.role AS blocker_role, b.avatar_color AS blocker_avatar_color,
              b.avatar_version AS blocker_avatar_version
         FROM community_gallery_items g
         JOIN image_playground_images i ON i.id = g.image_id
         JOIN users u ON u.id = i.user_id
         LEFT JOIN users b ON b.id = g.blocked_by
        WHERE g.state = 'blocked'
        ORDER BY g.blocked_at DESC, g.id ASC`,
    )
    .all() as unknown as CommunityGalleryModerationRow[];
}

export function contributorFromListingRow(row: {
  user_id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  avatar_color: string;
  avatar_version: string | null;
}): PublicUser {
  return {
    id: row.user_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    avatarColor: row.avatar_color,
    avatarUrl: userAvatarUrl(row.user_id, row.avatar_version),
  };
}

export function moderationContributor(row: CommunityGalleryModerationRow): PublicUser {
  return {
    id: row.contributor_id,
    username: row.contributor_username,
    displayName: row.contributor_display_name,
    role: row.contributor_role,
    avatarColor: row.contributor_avatar_color,
    avatarUrl: userAvatarUrl(row.contributor_id, row.contributor_avatar_version),
  };
}

export function moderationBlocker(
  row: CommunityGalleryModerationRow,
): PublicUser | null {
  if (!row.blocked_by || !row.blocker_username || !row.blocker_display_name || !row.blocker_role) {
    return null;
  }
  return {
    id: row.blocked_by,
    username: row.blocker_username,
    displayName: row.blocker_display_name,
    role: row.blocker_role,
    avatarColor: row.blocker_avatar_color ?? '#1D74F5',
    avatarUrl: userAvatarUrl(row.blocked_by, row.blocker_avatar_version),
  };
}
