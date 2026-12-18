/**
 * Build the standard emoji catalog and sprite sheets.
 *
 * Artwork: Noto Emoji 2D, pinned to the commit in `tools/emoji/standard.json`
 * (Apache-2.0). Source PNGs are fetched once and cached under the ignored
 * `state/emoji-src/noto-<commit>/`, then packed into per-category 32 px sprite sheets so
 * the running app never needs a CDN — production egress is allowlisted.
 *
 * The codepoints, display names, shortcodes, aliases, keywords and ordering are the
 * product's preserved standard vocabulary (`tools/emoji/standard.json`); see
 * `public/emoji/NOTICE.md` for the metadata licence.
 *
 * Run with `npm run emoji:build`. The generated `public/emoji/` files are committed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { repoRoot } from '../src/server/config.js';

const CELL = 32;
const FIXTURE_FILE = path.join(repoRoot, 'tools', 'emoji', 'standard.json');
const outDir = path.join(repoRoot, 'public', 'emoji');
const sheetDir = path.join(outDir, 'sheets');

const CATEGORIES: Array<{ key: string; label: string; pickable: boolean }> = [
  { key: 'people', label: 'Smileys & People', pickable: true },
  { key: 'nature', label: 'Animals & Nature', pickable: true },
  { key: 'food', label: 'Food & Drink', pickable: true },
  { key: 'activity', label: 'Activity', pickable: true },
  { key: 'travel', label: 'Travel & Places', pickable: true },
  { key: 'objects', label: 'Objects', pickable: true },
  { key: 'symbols', label: 'Symbols', pickable: true },
  { key: 'flags', label: 'Flags', pickable: true },
  // Not picker tabs: needed to render a tone or regional-indicator sequence that appears
  // in history or is produced by another client.
  { key: 'modifier', label: 'Skin tones', pickable: false },
  { key: 'regional', label: 'Regional indicators', pickable: false },
];

interface StandardFixture {
  version: string;
  notoCommit: string;
  entries: Array<{
    c: string;
    s: string;
    n: string;
    cat: string;
    o: number;
    a: string[];
    k: string[];
    d: number;
    /** Path inside the pinned Noto repository, e.g. 2D/png/32/emoji_u1f600.png. */
    img: string;
  }>;
}

function fetchWithRetry(url: string, attempts = 3): Promise<Buffer> {
  return (async () => {
    let last: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(url, { redirect: 'follow' });
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        return Buffer.from(await response.arrayBuffer());
      } catch (error) {
        last = error;
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }
    throw new Error(`could not fetch ${url}: ${String(last)}`);
  })();
}

async function cached(url: string, file: string): Promise<Buffer> {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const bytes = await fetchWithRetry(url);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return bytes;
}

async function mapLimit<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await work(item);
    }
  });
  await Promise.all(workers);
}

/** Fit any source image into one 32 px cell, preserving aspect ratio for flag artwork. */
async function cellPng(bytes: Buffer): Promise<PNG> {
  const metadata = await sharp(bytes).metadata();
  if (metadata.width === CELL && metadata.height === CELL) {
    try {
      return PNG.sync.read(bytes);
    } catch {
      // Fall through to sharp for PNGs whose encoding pngjs rejects.
    }
  }
  const fitted = await sharp(bytes)
    .resize(CELL, CELL, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  return PNG.sync.read(fitted);
}

/** Copy a 32 x 32 PNG into a sprite-sheet cell. */
function pasteCell(sheet: PNG, source: PNG, cellX: number, cellY: number): void {
  const destinationX = cellX * CELL;
  const destinationY = cellY * CELL;
  for (let y = 0; y < CELL; y += 1) {
    for (let x = 0; x < CELL; x += 1) {
      const sourceIndex = (y * source.width + x) * 4;
      const destinationIndex = ((destinationY + y) * sheet.width + destinationX + x) * 4;
      sheet.data[destinationIndex] = source.data[sourceIndex] ?? 0;
      sheet.data[destinationIndex + 1] = source.data[sourceIndex + 1] ?? 0;
      sheet.data[destinationIndex + 2] = source.data[sourceIndex + 2] ?? 0;
      sheet.data[destinationIndex + 3] = source.data[sourceIndex + 3] ?? 0;
    }
  }
}

async function main(): Promise<void> {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8')) as StandardFixture;
  if (!fixture.notoCommit || !Array.isArray(fixture.entries)) {
    throw new Error(`invalid standard emoji fixture: ${FIXTURE_FILE}`);
  }
  const sourceRoot = `https://raw.githubusercontent.com/googlefonts/noto-emoji/${fixture.notoCommit}/`;
  const cacheDir = path.join(repoRoot, 'state', 'emoji-src', `noto-${fixture.notoCommit.slice(0, 8)}`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.rmSync(sheetDir, { recursive: true, force: true });
  fs.mkdirSync(sheetDir, { recursive: true });

  const entries = fixture.entries;
  const images = [...new Set(entries.map((entry) => entry.img))];
  if (images.some((image) => !image)) {
    throw new Error('every standard emoji entry must have an image path');
  }
  console.log(`emoji: ${entries.length} entries, ${images.length} Noto images to cache`);

  let done = 0;
  await mapLimit(images, 16, async (image) => {
    await cached(sourceRoot + image.split('/').map(encodeURIComponent).join('/'), path.join(cacheDir, image));
    done += 1;
    if (done % 250 === 0) console.log(`emoji: cached ${done}/${images.length}`);
  });

  const rows: Array<Record<string, unknown>> = [];
  const sheets: Record<string, { file: string; cols: number; rows: number; count: number }> = {};

  for (const category of CATEGORIES) {
    const group = entries
      .filter((entry) => entry.cat === category.key)
      .sort((a, b) => a.o - b.o || a.n.localeCompare(b.n));
    if (group.length === 0) continue;

    const cols = Math.ceil(Math.sqrt(group.length));
    const rowsCount = Math.ceil(group.length / cols);
    const sheet = new PNG({ width: cols * CELL, height: rowsCount * CELL });
    sheet.data.fill(0);

    for (const [index, entry] of group.entries()) {
      const file = path.join(cacheDir, entry.img);
      if (!fs.existsSync(file)) {
        throw new Error(`missing Noto image for ${entry.c} (${entry.s}): ${entry.img}`);
      }
      const image = await cellPng(fs.readFileSync(file));
      pasteCell(sheet, image, index % cols, Math.floor(index / cols));
      rows.push({
        c: entry.c,
        s: entry.s,
        n: entry.n,
        cat: entry.cat,
        sh: category.key,
        x: index % cols,
        y: Math.floor(index / cols),
        o: entry.o,
        a: entry.a,
        k: entry.k,
        d: entry.d,
      });
    }

    const name = `${category.key}-sprites.png`;
    fs.writeFileSync(path.join(sheetDir, name), PNG.sync.write(sheet));
    sheets[category.key] = { file: name, cols, rows: rowsCount, count: group.length };
    console.log(`emoji: packed ${group.length} into ${name} (${cols}x${rowsCount})`);
  }

  rows.sort((a, b) => {
    const categoryA = CATEGORIES.findIndex((category) => category.key === a.cat);
    const categoryB = CATEGORIES.findIndex((category) => category.key === b.cat);
    return categoryA - categoryB || Number(a.o) - Number(b.o);
  });

  const catalog = {
    version: fixture.version,
    cell: CELL,
    source: 'Noto Emoji 2D (Apache-2.0); preserved shortcode metadata (MIT)',
    categories: CATEGORIES.filter((category) => category.pickable).map((category) => ({
      key: category.key,
      label: category.label,
    })),
    sheets,
    emojis: rows,
  };
  fs.writeFileSync(path.join(outDir, 'catalog.json'), `${JSON.stringify(catalog)}\n`);
  console.log(`emoji: wrote ${rows.length} rows and ${Object.keys(sheets).length} sheets`);
}

await main();
