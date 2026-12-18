import crypto from 'node:crypto';
import type { DB } from './db.js';
import type { CustomEmoji } from '../shared/types.js';

export class CustomEmojiConflictError extends Error {}

interface CustomEmojiRow {
  id: string;
  name: string;
  file: string;
  mime: CustomEmoji['mime'];
  extension: CustomEmoji['extension'];
  size: number;
  width: number | null;
  height: number | null;
  animated: number;
  created_at: string;
  updated_at: string;
}

export interface NewCustomEmoji {
  name: string;
  aliases: string[];
  file: string;
  mime: CustomEmoji['mime'];
  extension: CustomEmoji['extension'];
  size: number;
  width: number | null;
  height: number | null;
  animated: boolean;
  createdBy: string;
}

export function customEmojiUrl(id: string, updatedAt: string): string {
  return `/emoji-custom/${encodeURIComponent(id)}?v=${encodeURIComponent(updatedAt)}`;
}

function toCustomEmoji(row: CustomEmojiRow, aliases: string[]): CustomEmoji {
  return {
    id: row.id,
    name: row.name,
    aliases,
    url: customEmojiUrl(row.id, row.updated_at),
    mime: row.mime,
    extension: row.extension,
    size: Number(row.size),
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    animated: row.animated === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function aliasMap(db: DB): Map<string, string[]> {
  const rows = db
    .prepare('SELECT emoji_id, alias_lower FROM custom_emoji_alias ORDER BY alias_lower')
    .all() as Array<{ emoji_id: string; alias_lower: string }>;
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.emoji_id) ?? [];
    list.push(row.alias_lower);
    map.set(row.emoji_id, list);
  }
  return map;
}

export function listCustomEmoji(db: DB): CustomEmoji[] {
  const rows = db
    .prepare('SELECT * FROM custom_emoji ORDER BY name_lower')
    .all() as unknown as CustomEmojiRow[];
  const aliases = aliasMap(db);
  return rows.map((row) => toCustomEmoji(row, aliases.get(row.id) ?? []));
}

export function countCustomEmoji(db: DB): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM custom_emoji').get() as { n: number };
  return Number(row.n);
}

export function getCustomEmoji(db: DB, id: string): CustomEmoji | undefined {
  const row = db.prepare('SELECT * FROM custom_emoji WHERE id = ?').get(id) as
    | CustomEmojiRow
    | undefined;
  if (!row) return undefined;
  const aliases = db
    .prepare('SELECT alias_lower FROM custom_emoji_alias WHERE emoji_id = ? ORDER BY alias_lower')
    .all(id) as Array<{ alias_lower: string }>;
  return toCustomEmoji(row, aliases.map((entry) => entry.alias_lower));
}

export function getCustomEmojiFile(db: DB, id: string): { file: string; mime: string } | undefined {
  const row = db.prepare('SELECT file, mime FROM custom_emoji WHERE id = ?').get(id) as
    | { file: string; mime: string }
    | undefined;
  return row;
}

/**
 * A shortcode may be a primary name or an alias, but only one row may own it. The checks run
 * in the caller's transaction immediately before the write, so a second request cannot slip
 * a colliding alias in between.
 */
function assertAvailable(
  db: DB,
  name: string,
  aliases: string[],
  excludeId?: string,
): void {
  const nameOwner = db
    .prepare('SELECT id FROM custom_emoji WHERE name_lower = ?')
    .get(name) as { id: string } | undefined;
  if (nameOwner && nameOwner.id !== excludeId) {
    throw new CustomEmojiConflictError(`:${name}: is already a custom emoji`);
  }
  const aliasOwner = db
    .prepare('SELECT emoji_id FROM custom_emoji_alias WHERE alias_lower = ?')
    .get(name) as { emoji_id: string } | undefined;
  if (aliasOwner && aliasOwner.emoji_id !== excludeId) {
    throw new CustomEmojiConflictError(`:${name}: is already an alias`);
  }
  for (const alias of aliases) {
    const ownerName = db
      .prepare('SELECT id FROM custom_emoji WHERE name_lower = ?')
      .get(alias) as { id: string } | undefined;
    if (ownerName && ownerName.id !== excludeId) {
      throw new CustomEmojiConflictError(`:${alias}: is already a custom emoji`);
    }
    const ownerAlias = db
      .prepare('SELECT emoji_id FROM custom_emoji_alias WHERE alias_lower = ?')
      .get(alias) as { emoji_id: string } | undefined;
    if (ownerAlias && ownerAlias.emoji_id !== excludeId) {
      throw new CustomEmojiConflictError(`:${alias}: is already an alias`);
    }
  }
}

function writeAliases(db: DB, emojiId: string, aliases: string[]): void {
  db.prepare('DELETE FROM custom_emoji_alias WHERE emoji_id = ?').run(emojiId);
  const insert = db.prepare(
    'INSERT INTO custom_emoji_alias (emoji_id, alias_lower) VALUES (?, ?)',
  );
  for (const alias of aliases) insert.run(emojiId, alias);
}

export function createCustomEmoji(db: DB, input: NewCustomEmoji): CustomEmoji {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    assertAvailable(db, input.name, input.aliases);
    db.prepare(
      `INSERT INTO custom_emoji
         (id, name, name_lower, file, mime, extension, size, width, height, animated,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.name,
      input.name,
      input.file,
      input.mime,
      input.extension,
      input.size,
      input.width,
      input.height,
      input.animated ? 1 : 0,
      input.createdBy,
      now,
      now,
    );
    writeAliases(db, id, input.aliases);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof CustomEmojiConflictError) throw error;
    throw error;
  }
  const created = getCustomEmoji(db, id);
  if (!created) throw new Error('created custom emoji disappeared');
  return created;
}

export function updateCustomEmoji(
  db: DB,
  id: string,
  changes: { name?: string; aliases?: string[] },
): CustomEmoji | undefined {
  const existing = getCustomEmoji(db, id);
  if (!existing) return undefined;
  const name = changes.name ?? existing.name.toLowerCase();
  const aliases = changes.aliases ?? existing.aliases;
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    assertAvailable(db, name, aliases, id);
    db.prepare('UPDATE custom_emoji SET name = ?, name_lower = ?, updated_at = ? WHERE id = ?').run(
      name,
      name,
      now,
      id,
    );
    writeAliases(db, id, aliases);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getCustomEmoji(db, id);
}

export function setCustomEmojiImage(
  db: DB,
  id: string,
  image: {
    file: string;
    mime: CustomEmoji['mime'];
    extension: CustomEmoji['extension'];
    size: number;
    width: number | null;
    height: number | null;
    animated: boolean;
  },
): { emoji: CustomEmoji; previousFile: string } | undefined {
  const current = db.prepare('SELECT file FROM custom_emoji WHERE id = ?').get(id) as
    | { file: string }
    | undefined;
  if (!current) return undefined;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE custom_emoji
        SET file = ?, mime = ?, extension = ?, size = ?, width = ?, height = ?,
            animated = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    image.file,
    image.mime,
    image.extension,
    image.size,
    image.width,
    image.height,
    image.animated ? 1 : 0,
    now,
    id,
  );
  const emoji = getCustomEmoji(db, id);
  if (!emoji) return undefined;
  return { emoji, previousFile: current.file };
}

export function deleteCustomEmoji(
  db: DB,
  id: string,
): { emoji: CustomEmoji; file: string } | undefined {
  const row = db.prepare('SELECT file FROM custom_emoji WHERE id = ?').get(id) as
    | { file: string }
    | undefined;
  if (!row) return undefined;
  const emoji = getCustomEmoji(db, id);
  if (!emoji) return undefined;
  db.prepare('DELETE FROM custom_emoji WHERE id = ?').run(id);
  return { emoji, file: row.file };
}

/**
 * Animated GIFs have more than one image descriptor; animated WebP declares an ANIM chunk.
 * We only use this for an admin badge — the file itself is never re-encoded.
 */
export function isAnimatedImage(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'image/gif') {
    let offset = 6;
    if (bytes.length < 13) return false;
    const packed = bytes[10] ?? 0;
    offset += 7;
    if (packed & 0x80) offset += 3 * 2 ** ((packed & 0x07) + 1);
    let frames = 0;
    while (offset < bytes.length) {
      const marker = bytes[offset];
      if (marker === 0x3b) break;
      if (marker === 0x21) {
        offset += 2;
        while (offset < bytes.length) {
          const length = bytes[offset] ?? 0;
          offset += 1;
          if (length === 0) break;
          offset += length;
        }
        continue;
      }
      if (marker === 0x2c) {
        frames += 1;
        if (frames > 1) return true;
        if (offset + 10 > bytes.length) return false;
        const localPacked = bytes[offset + 9] ?? 0;
        offset += 10;
        if (localPacked & 0x80) offset += 3 * 2 ** ((localPacked & 0x07) + 1);
        offset += 1; // LZW minimum code size
        while (offset < bytes.length) {
          const length = bytes[offset] ?? 0;
          offset += 1;
          if (length === 0) break;
          offset += length;
        }
        continue;
      }
      break;
    }
    return false;
  }
  if (mime === 'image/webp') {
    // RIFF....WEBP then a sequence of chunks; ANIM/ANMF mean animation.
    for (let offset = 12; offset + 4 <= bytes.length; ) {
      const type = String.fromCharCode(
        bytes[offset] ?? 0,
        bytes[offset + 1] ?? 0,
        bytes[offset + 2] ?? 0,
        bytes[offset + 3] ?? 0,
      );
      if (type === 'ANIM' || type === 'ANMF') return true;
      const length =
        (bytes[offset + 4] ?? 0) |
        ((bytes[offset + 5] ?? 0) << 8) |
        ((bytes[offset + 6] ?? 0) << 16) |
        ((bytes[offset + 7] ?? 0) << 24);
      offset += 8 + length + (length % 2);
    }
  }
  return false;
}
