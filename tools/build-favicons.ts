/**
 * Build the Inumio favicon set from the canonical product mark.
 *
 * The master (public/brand/inumio-mark-512.png) is the only source of the glyph and
 * registration. Standard icons are high-quality resizes that keep the master's transparent
 * rounded corners. The maskable and Apple icons need a full-bleed background: the master's
 * cobalt gradient is extended into the transparent corners by a harmonic fill from the known
 * edge colours, leaving every opaque master pixel (including the glyph) untouched.
 *
 * This script writes generated files only. It never writes the master.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PNG } from 'pngjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const brandDir = path.join(publicDir, 'brand');
const masterPath = path.join(brandDir, 'inumio-mark-512.png');

const STANDARD_ICONS: ReadonlyArray<readonly [string, number]> = [
  ['favicon-16x16.png', 16],
  ['favicon-32x32.png', 32],
  ['favicon-48x48.png', 48],
  ['icon-192.png', 192],
];

const FULL_BLEED_ICONS: ReadonlyArray<readonly [string, number]> = [
  ['icon-maskable-192.png', 192],
  ['icon-maskable-512.png', 512],
  ['apple-touch-icon.png', 180],
];

const ICO_SIZES = [16, 32, 48] as const;

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function pngOptions(): { compressionLevel: number; adaptiveFiltering: boolean } {
  return { compressionLevel: 9, adaptiveFiltering: true };
}

async function resizePng(source: Buffer, size: number): Promise<Buffer> {
  return sharp(source, { limitInputPixels: false })
    .resize(size, size, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .png(pngOptions())
    .toBuffer();
}

/**
 * Extend the cobalt gradient into the master's transparent corners.
 *
 * Alpha > 0 pixels already carry the background or glyph colour; only fully transparent pixels
 * lack colour. The unknown region (the four transparent corners) is filled with the harmonic
 * extension of the known boundary colours. That continues the supplied gradient smoothly
 * without repainting the rounded-square edge or the white glyph. The result is opaque at every
 * pixel, as maskable and Apple artwork requires.
 */
function makeFullBleedPng(source: Buffer): PNG {
  const png = PNG.sync.read(source);
  const { width, height, data } = png;
  const pixelCount = width * height;
  const values = new Float32Array(pixelCount * 3);
  const unknown: number[] = [];
  const known: boolean[] = new Array<boolean>(pixelCount).fill(false);

  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const alpha = data[offset + 3] ?? 0;
    if (alpha === 0) {
      unknown.push(index);
      continue;
    }
    known[index] = true;
    values[index * 3] = data[offset] ?? 0;
    values[index * 3 + 1] = data[offset + 1] ?? 0;
    values[index * 3 + 2] = data[offset + 2] ?? 0;
  }

  // Start each unknown pixel with the nearest known colour in its own row. That follows the
  // vertical gradient closely and gives the relaxation below a sensible starting point.
  for (const index of unknown) {
    const y = Math.floor(index / width);
    const x = index % width;
    let left = -1;
    let right = -1;
    for (let probe = x - 1; probe >= 0; probe -= 1) {
      if (known[y * width + probe]) {
        left = y * width + probe;
        break;
      }
    }
    for (let probe = x + 1; probe < width; probe += 1) {
      if (known[y * width + probe]) {
        right = y * width + probe;
        break;
      }
    }
    for (let channel = 0; channel < 3; channel += 1) {
      let value = 0;
      let count = 0;
      if (left >= 0) {
        value += values[left * 3 + channel] ?? 0;
        count += 1;
      }
      if (right >= 0) {
        value += values[right * 3 + channel] ?? 0;
        count += 1;
      }
      values[index * 3 + channel] = count > 0 ? value / count : 0;
    }
  }

  // Gauss–Seidel relaxation of Laplace's equation over the transparent corners, with the
  // rounded square's edge as the fixed boundary and the canvas border left free.
  const neighbors: Array<{ index: number; count: number; list: number[] }> = [];
  for (const index of unknown) {
    const y = Math.floor(index / width);
    const x = index % width;
    const list: number[] = [];
    if (x > 0) list.push(index - 1);
    if (x + 1 < width) list.push(index + 1);
    if (y > 0) list.push(index - width);
    if (y + 1 < height) list.push(index + width);
    neighbors.push({ index, count: list.length, list });
  }

  for (let iteration = 0; iteration < 5000; iteration += 1) {
    let maxDelta = 0;
    for (const entry of neighbors) {
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 0;
        for (const neighbor of entry.list) sum += values[neighbor * 3 + channel] ?? 0;
        const next = sum / entry.count;
        const current = values[entry.index * 3 + channel] ?? 0;
        const delta = Math.abs(next - current);
        if (delta > maxDelta) maxDelta = delta;
        values[entry.index * 3 + channel] = next;
      }
    }
    if (maxDelta < 0.01) break;
  }

  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    if (!known[index]) {
      data[offset] = Math.max(0, Math.min(255, Math.round(values[index * 3] ?? 0)));
      data[offset + 1] = Math.max(0, Math.min(255, Math.round(values[index * 3 + 1] ?? 0)));
      data[offset + 2] = Math.max(0, Math.min(255, Math.round(values[index * 3 + 2] ?? 0)));
    }
    data[offset + 3] = 255;
  }

  return png;
}

function buildIco(entries: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const directory = Buffer.alloc(entries.length * 16);
  let offset = 6 + directory.length;
  entries.forEach((entry, index) => {
    const base = index * 16;
    directory[base] = entry.size === 256 ? 0 : entry.size;
    directory[base + 1] = entry.size === 256 ? 0 : entry.size;
    directory[base + 2] = 0;
    directory[base + 3] = 0;
    directory.writeUInt16LE(1, base + 4);
    directory.writeUInt16LE(32, base + 6);
    directory.writeUInt32LE(entry.png.length, base + 8);
    directory.writeUInt32LE(offset, base + 12);
    offset += entry.png.length;
  });
  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)]);
}

async function main(): Promise<void> {
  fs.mkdirSync(brandDir, { recursive: true });
  const master = fs.readFileSync(masterPath);
  const masterDigest = sha256(master);
  const standard = new Map<number, Buffer>();

  for (const [name, size] of STANDARD_ICONS) {
    const bytes = await resizePng(master, size);
    fs.writeFileSync(path.join(brandDir, name), bytes);
    standard.set(size, bytes);
    console.log(`${name}\t${size}x${size}\t${bytes.length} bytes\t${sha256(bytes)}`);
  }

  // The 512 standard icon is the master itself: no resampling is needed or wanted.
  fs.writeFileSync(path.join(brandDir, 'icon-512.png'), master);
  standard.set(512, master);
  console.log(`icon-512.png\t512x512\t${master.length} bytes\t${masterDigest}`);

  const fullBleed = PNG.sync.write(makeFullBleedPng(master), { deflateLevel: 9 });
  for (const [name, size] of FULL_BLEED_ICONS) {
    const bytes = size === 512 ? fullBleed : await resizePng(fullBleed, size);
    fs.writeFileSync(path.join(brandDir, name), bytes);
    console.log(`${name}\t${size}x${size}\t${bytes.length} bytes\t${sha256(bytes)}`);
  }

  const icoEntries = ICO_SIZES.map((size) => {
    const png = standard.get(size);
    if (!png) throw new Error(`missing generated ${size}px icon`);
    return { size, png };
  });
  const ico = buildIco(icoEntries);
  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), ico);
  console.log(`favicon.ico\t16,32,48\t${ico.length} bytes\t${sha256(ico)}`);

  const manifest = {
    name: 'Inumio',
    short_name: 'Inumio',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#0163eb',
    icons: [
      { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
      {
        src: '/brand/icon-maskable-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/brand/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(brandDir, 'site.webmanifest'), manifestBytes);
  console.log(
    `site.webmanifest\t${manifestBytes.length} bytes\t${sha256(manifestBytes)}`,
  );

  if (sha256(fs.readFileSync(masterPath)) !== masterDigest) {
    throw new Error('the canonical master changed while generating favicons');
  }
  console.log(`master\t${masterDigest}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
