import type { DB } from '../server/db.js';
import type { ImagePlaygroundImage } from '../shared/image-playground.js';
import type {
  CommunityGalleryVoteSummary,
  ImagePlaygroundCommunityState,
} from '../shared/community-gallery.js';
import { emptyCommunityGalleryVotes } from '../shared/community-gallery.js';

export const IMAGE_PLAYGROUND_DIRECTORY = 'image-playground';
export const IMAGE_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;

export interface ImageRow {
  id: string;
  user_id: string;
  prompt: string;
  seed: number;
  stored_name: string;
  filename: string;
  mime: string;
  file_size: number;
  width: number;
  height: number;
  workflow_name: string;
  workflow_label: string;
  model_name: string;
  generation_settings: string;
  created_at: string;
  saved_at: string | null;
  expires_at: string | null;
}

export interface NewPlaygroundImage {
  id: string;
  userId: string;
  prompt: string;
  seed: number;
  storedName: string;
  filename: string;
  mime: string;
  fileSize: number;
  width: number;
  height: number;
  workflowName: string;
  workflowLabel: string;
  modelName: string;
  generationSettings: string;
  createdAt: string;
  expiresAt: string;
}

export interface SavedPlaygroundImage {
  row: ImageRow;
  alreadySaved: boolean;
}

export type SavePlaygroundResult =
  | { kind: 'saved'; image: SavedPlaygroundImage; pruned: ImageRow[] }
  | { kind: 'full'; pruneCount: number; oldest: ImageRow | undefined }
  | { kind: 'missing' }
  | { kind: 'expired' }
  | { kind: 'disabled' };

function rowById(db: DB, id: string): ImageRow | undefined {
  return db
    .prepare('SELECT * FROM image_playground_images WHERE id = ?')
    .get(id) as ImageRow | undefined;
}

export function createPlaygroundImage(db: DB, image: NewPlaygroundImage): void {
  db.prepare(
    `INSERT INTO image_playground_images
      (id, user_id, prompt, seed, stored_name, filename, mime, file_size, width, height,
       workflow_name, workflow_label, model_name, generation_settings, created_at, saved_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    image.id,
    image.userId,
    image.prompt,
    image.seed,
    image.storedName,
    image.filename,
    image.mime,
    image.fileSize,
    image.width,
    image.height,
    image.workflowName,
    image.workflowLabel,
    image.modelName,
    image.generationSettings,
    image.createdAt,
    image.expiresAt,
  );
}

export function getPlaygroundImageForUser(
  db: DB,
  userId: string,
  id: string,
): ImageRow | undefined {
  return db
    .prepare('SELECT * FROM image_playground_images WHERE id = ? AND user_id = ?')
    .get(id, userId) as ImageRow | undefined;
}

export function countSavedPlaygroundImages(db: DB, userId: string): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n FROM image_playground_images WHERE user_id = ? AND saved_at IS NOT NULL',
    )
    .get(userId) as { n: number };
  return row.n;
}

export function listSavedPlaygroundImages(db: DB, userId: string): ImageRow[] {
  return db
    .prepare(
      `SELECT * FROM image_playground_images
        WHERE user_id = ? AND saved_at IS NOT NULL
        ORDER BY saved_at DESC, created_at DESC, rowid DESC`,
    )
    .all(userId) as unknown as ImageRow[];
}

export function listRecentSavedPlaygroundImages(db: DB, userId: string, limit: number): ImageRow[] {
  return db
    .prepare(
      `SELECT * FROM image_playground_images
        WHERE user_id = ? AND saved_at IS NOT NULL
        ORDER BY saved_at DESC, created_at DESC, rowid DESC
        LIMIT ?`,
    )
    .all(userId, limit) as unknown as ImageRow[];
}

function oldestSavedPlaygroundImages(db: DB, userId: string, limit: number): ImageRow[] {
  if (limit <= 0) return [];
  return db
    .prepare(
      `SELECT * FROM image_playground_images
        WHERE user_id = ? AND saved_at IS NOT NULL
        ORDER BY saved_at ASC, created_at ASC, rowid ASC
        LIMIT ?`,
    )
    .all(userId, limit) as unknown as ImageRow[];
}

/**
 * Save a preview to the gallery. The quota check and transition are one statement pair
 * in a transaction, and the result is idempotent for a preview that is already saved.
 *
 * When the gallery is full, the default result is `full` with the oldest image and how
 * many images would have to be pruned. Only a caller that passes `pruneOldest` deletes
 * those rows, so no save can silently destroy a private image.
 */
export function savePlaygroundImage(
  db: DB,
  userId: string,
  id: string,
  maxImages: number,
  at = new Date().toISOString(),
  options: {
    pruneOldest?: boolean;
    expectedPruneCount?: number;
    expectedOldestId?: string;
  } = {},
): SavePlaygroundResult {
  const ownTransaction = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (ownTransaction) db.exec('BEGIN');
  try {
    const row = rowById(db, id);
    if (!row || row.user_id !== userId) {
      if (ownTransaction) db.exec('COMMIT');
      return { kind: 'missing' };
    }
    if (row.saved_at) {
      if (ownTransaction) db.exec('COMMIT');
      return { kind: 'saved', image: { row, alreadySaved: true }, pruned: [] };
    }
    if (!row.expires_at || row.expires_at <= at) {
      if (ownTransaction) db.exec('COMMIT');
      return { kind: 'expired' };
    }
    const savedCount = countSavedPlaygroundImages(db, userId);
    if (maxImages <= 0) {
      if (ownTransaction) db.exec('COMMIT');
      return { kind: 'disabled' };
    }
    let pruned: ImageRow[] = [];
    if (savedCount >= maxImages) {
      const pruneCount = savedCount - maxImages + 1;
      const oldest = oldestSavedPlaygroundImages(db, userId, 1)[0];
      const planChanged =
        (options.expectedPruneCount !== undefined &&
          options.expectedPruneCount !== pruneCount) ||
        (options.expectedOldestId !== undefined && oldest?.id !== options.expectedOldestId);
      if (!options.pruneOldest || planChanged) {
        if (ownTransaction) db.exec('COMMIT');
        return { kind: 'full', pruneCount, oldest };
      }
      pruned = oldestSavedPlaygroundImages(db, userId, pruneCount);
      if (pruned.length !== pruneCount) {
        throw new Error('could not make room in the gallery');
      }
      const placeholders = pruned.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM image_playground_images WHERE user_id = ? AND id IN (${placeholders})`,
      ).run(userId, ...pruned.map((item) => item.id));
    }
    db.prepare(
      'UPDATE image_playground_images SET saved_at = ?, expires_at = NULL WHERE id = ? AND user_id = ? AND saved_at IS NULL',
    ).run(at, id, userId);
    const saved = rowById(db, id);
    if (ownTransaction) db.exec('COMMIT');
    if (!saved?.saved_at) throw new Error('the image could not be saved');
    return { kind: 'saved', image: { row: saved, alreadySaved: false }, pruned };
  } catch (error) {
    if (ownTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The original error is the useful one.
      }
    }
    throw error;
  }
}

/** Remove one image the user owns, returning its stored name for file cleanup. */
export function deletePlaygroundImageForUser(
  db: DB,
  userId: string,
  id: string,
): ImageRow | undefined {
  const row = getPlaygroundImageForUser(db, userId, id);
  if (!row) return undefined;
  db.prepare('DELETE FROM image_playground_images WHERE id = ? AND user_id = ?').run(id, userId);
  return row;
}

/**
 * A new generation supersedes the user's other unsaved previews. Saved images are never
 * touched. Return stored names only after their rows are gone.
 */
export function pruneUnsavedPlaygroundImages(
  db: DB,
  userId: string,
  keepId: string,
): string[] {
  const rows = db
    .prepare(
      'SELECT id, stored_name FROM image_playground_images WHERE user_id = ? AND saved_at IS NULL AND id != ?',
    )
    .all(userId, keepId) as unknown as Array<{ id: string; stored_name: string }>;
  if (rows.length === 0) return [];
  db.prepare(
    'DELETE FROM image_playground_images WHERE user_id = ? AND saved_at IS NULL AND id != ?',
  ).run(userId, keepId);
  return rows.map((row) => row.stored_name);
}

/** Expired previews are rows only; a saved image has no expiry. */
export function deleteExpiredPlaygroundPreviews(db: DB, cutoff: string): string[] {
  const rows = db
    .prepare(
      'SELECT stored_name FROM image_playground_images WHERE saved_at IS NULL AND expires_at <= ?',
    )
    .all(cutoff) as unknown as Array<{ stored_name: string }>;
  if (rows.length === 0) return [];
  db.prepare(
    'DELETE FROM image_playground_images WHERE saved_at IS NULL AND expires_at <= ?',
  ).run(cutoff);
  return rows.map((row) => row.stored_name);
}

/** Used when an account is deleted: no saved or pending private image may remain. */
export function deleteAllPlaygroundImagesForUser(db: DB, userId: string): string[] {
  const rows = db
    .prepare('SELECT stored_name FROM image_playground_images WHERE user_id = ?')
    .all(userId) as unknown as Array<{ stored_name: string }>;
  if (rows.length > 0) {
    db.prepare('DELETE FROM image_playground_images WHERE user_id = ?').run(userId);
  }
  return rows.map((row) => row.stored_name);
}

export function imagePlaygroundImageFromRow(
  row: ImageRow,
  community: ImagePlaygroundCommunityState | null = null,
  votes: CommunityGalleryVoteSummary = emptyCommunityGalleryVotes(),
): ImagePlaygroundImage {
  return {
    id: row.id,
    prompt: row.prompt,
    seed: row.seed,
    width: row.width,
    height: row.height,
    workflowName: row.workflow_name,
    workflowLabel: row.workflow_label,
    modelName: row.model_name,
    filename: row.filename,
    fileSize: row.file_size,
    createdAt: row.created_at,
    savedAt: row.saved_at,
    expiresAt: row.expires_at,
    imageUrl: `/api/image-playground/images/${encodeURIComponent(row.id)}/content`,
    community,
    votes,
    upvotes: votes.up,
    downvotes: votes.down,
    myVote: votes.mine,
  };
}

export function isPlaygroundImageExpired(row: ImageRow, now = new Date().toISOString()): boolean {
  return !row.saved_at && (!row.expires_at || row.expires_at <= now);
}
