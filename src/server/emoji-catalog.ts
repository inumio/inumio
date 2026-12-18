import fs from 'node:fs';
import path from 'node:path';
import type { EmojiCatalog } from '../shared/emoji.js';

export interface LoadedEmojiCatalog {
  catalog: EmojiCatalog;
  /** Every standard shortcode and alternate; a custom name may not shadow one. */
  reserved: Set<string>;
}

let cached: { file: string; loaded: LoadedEmojiCatalog } | undefined;

/**
 * Read the generated `public/emoji/catalog.json` once per process.
 *
 * The server needs only the reserved set for validation; the browser fetches the same file
 * as a static asset. A malformed or missing catalog is a startup failure, not a silently
 * empty emoji picker.
 */
export function loadEmojiCatalog(publicDir: string): LoadedEmojiCatalog {
  const file = path.join(publicDir, 'emoji', 'catalog.json');
  if (cached?.file === file) return cached.loaded;

  let parsed: EmojiCatalog;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as EmojiCatalog;
  } catch (error) {
    throw new Error(
      `the emoji catalog is missing or invalid at ${file}; run "npm run emoji:build" (${String(error)})`,
    );
  }
  if (!parsed.version || !Array.isArray(parsed.emojis) || parsed.emojis.length === 0) {
    throw new Error(`the emoji catalog at ${file} has no emoji rows`);
  }
  const reserved = new Set<string>();
  for (const row of parsed.emojis) {
    if (row.s) reserved.add(row.s.toLowerCase());
    for (const alias of row.a ?? []) reserved.add(alias.toLowerCase());
  }
  const loaded = { catalog: parsed, reserved };
  cached = { file, loaded };
  return loaded;
}
