import type { DB } from '../server/db.js';
import {
  COMMUNITY_GALLERY_DEFAULT_SORT,
  COMMUNITY_GALLERY_MAX_DEFAULT,
  COMMUNITY_GALLERY_MAX_LIMIT,
  COMMUNITY_GALLERY_MAX_MIN,
  COMMUNITY_GALLERY_SORTS,
  type CommunityGallerySettings,
  type CommunityGallerySort,
} from '../shared/community-gallery.js';

export const COMMUNITY_GALLERY_SETTINGS_KEY = 'community_gallery';

export const DEFAULT_COMMUNITY_GALLERY_SETTINGS: CommunityGallerySettings = {
  enabled: true,
  membersCanShare: true,
  defaultSort: COMMUNITY_GALLERY_DEFAULT_SORT,
  maxImages: COMMUNITY_GALLERY_MAX_DEFAULT,
};

export interface CommunityGallerySettingsSave {
  settings: CommunityGallerySettings;
  errors: string[];
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function sortMode(value: unknown): CommunityGallerySort | undefined {
  return typeof value === 'string' && (COMMUNITY_GALLERY_SORTS as readonly string[]).includes(value)
    ? (value as CommunityGallerySort)
    : undefined;
}

function maxImages(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= COMMUNITY_GALLERY_MAX_MIN &&
    value <= COMMUNITY_GALLERY_MAX_LIMIT
    ? value
    : undefined;
}

function parseRecord(value: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Community Gallery record is independent of the image-generation record: a bad or
 * old community value falls back field by field and never prevents image settings from
 * loading, and vice versa.
 */
export function getCommunityGallerySettings(db: DB): CommunityGallerySettings {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(COMMUNITY_GALLERY_SETTINGS_KEY) as { value: string } | undefined;
  const stored = row ? parseRecord(row.value) : undefined;
  return {
    enabled: boolean(stored?.enabled) ?? DEFAULT_COMMUNITY_GALLERY_SETTINGS.enabled,
    membersCanShare:
      boolean(stored?.membersCanShare) ?? DEFAULT_COMMUNITY_GALLERY_SETTINGS.membersCanShare,
    defaultSort:
      sortMode(stored?.defaultSort) ?? DEFAULT_COMMUNITY_GALLERY_SETTINGS.defaultSort,
    maxImages: maxImages(stored?.maxImages) ?? DEFAULT_COMMUNITY_GALLERY_SETTINGS.maxImages,
  };
}

export function saveCommunityGallerySettings(
  db: DB,
  input: Record<string, unknown>,
  userId: string,
  at = new Date().toISOString(),
): CommunityGallerySettingsSave {
  const current = getCommunityGallerySettings(db);
  const errors: string[] = [];
  let enabled = current.enabled;
  let membersCanShare = current.membersCanShare;
  let defaultSort = current.defaultSort;
  let max = current.maxImages;

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') errors.push('enabled must be true or false');
    else enabled = input.enabled;
  }
  if (input.membersCanShare !== undefined) {
    if (typeof input.membersCanShare !== 'boolean') {
      errors.push('membersCanShare must be true or false');
    } else {
      membersCanShare = input.membersCanShare;
    }
  }
  if (input.defaultSort !== undefined) {
    const value = sortMode(input.defaultSort);
    if (!value) errors.push('defaultSort must be shuffle, newest, oldest or popular');
    else defaultSort = value;
  }
  if (input.maxImages !== undefined) {
    const value = maxImages(input.maxImages);
    if (value === undefined) {
      errors.push(
        `maxImages must be a whole number from ${COMMUNITY_GALLERY_MAX_MIN} to ${COMMUNITY_GALLERY_MAX_LIMIT}`,
      );
    } else {
      max = value;
    }
  }

  if (errors.length > 0) return { settings: current, errors };
  const settings: CommunityGallerySettings = { enabled, membersCanShare, defaultSort, maxImages: max };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(COMMUNITY_GALLERY_SETTINGS_KEY, JSON.stringify(settings), at, userId);
  return { settings, errors: [] };
}
