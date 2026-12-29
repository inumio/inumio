import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { armInstanceSetup } from '../src/server/setup.js';
import { repoRoot } from '../src/server/config.js';
import { createTestApp, destroyTestApp } from './helpers.js';

const publicDir = path.join(repoRoot, 'public');

const STANDARD = [
  ['favicon-16x16.png', 16],
  ['favicon-32x32.png', 32],
  ['favicon-48x48.png', 48],
  ['icon-192.png', 192],
  ['icon-512.png', 512],
] as const;

const FULL_BLEED = [
  ['icon-maskable-192.png', 192],
  ['icon-maskable-512.png', 512],
  ['apple-touch-icon.png', 180],
] as const;

const HEAD_TAGS = [
  '<link rel="icon" href="/favicon.ico" sizes="any">',
  '<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32x32.png">',
  '<link rel="apple-touch-icon" sizes="180x180" href="/brand/apple-touch-icon.png">',
  '<link rel="manifest" href="/brand/site.webmanifest">',
  '<meta name="theme-color" content="#0163eb">',
];

interface IcoEntry {
  size: number;
  png: Buffer;
}

function readPng(file: string): PNG {
  return PNG.sync.read(fs.readFileSync(file));
}

function pixel(image: PNG, x: number, y: number): readonly number[] {
  const offset = (y * image.width + x) * 4;
  return [
    image.data[offset] ?? 0,
    image.data[offset + 1] ?? 0,
    image.data[offset + 2] ?? 0,
    image.data[offset + 3] ?? 0,
  ];
}

function isOpaque(image: PNG): boolean {
  for (let offset = 3; offset < image.data.length; offset += 4) {
    if (image.data[offset] !== 255) return false;
  }
  return true;
}

function whiteGlyphMaximumRadius(image: PNG): number {
  const centerX = (image.width - 1) / 2;
  const centerY = (image.height - 1) / 2;
  let maximum = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [red, green, blue, alpha] = pixel(image, x, y) as [
        number,
        number,
        number,
        number,
      ];
      if (alpha !== 255 || red < 250 || green < 250 || blue < 250) continue;
      maximum = Math.max(maximum, Math.hypot(x - centerX, y - centerY));
    }
  }
  return maximum;
}

function readIco(bytes: Buffer): IcoEntry[] {
  assert.equal(bytes.readUInt16LE(0), 0, 'ICO reserved field');
  assert.equal(bytes.readUInt16LE(2), 1, 'ICO type is icon');
  const count = bytes.readUInt16LE(4);
  assert.ok(count >= 3);
  const entries: IcoEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const base = 6 + index * 16;
    const size = bytes[base] || 256;
    const length = bytes.readUInt32LE(base + 8);
    const offset = bytes.readUInt32LE(base + 12);
    entries.push({ size, png: bytes.subarray(offset, offset + length) });
  }
  return entries;
}

test('the canonical master centers the brand glyph', () => {
  const master = readPng(path.join(publicDir, 'brand', 'inumio-mark-512.png'));
  let minX = master.width;
  let maxX = -1;
  let minY = master.height;
  let maxY = -1;
  for (let y = 0; y < master.height; y += 1) {
    for (let x = 0; x < master.width; x += 1) {
      const [red, green, blue, alpha] = pixel(master, x, y) as [
        number,
        number,
        number,
        number,
      ];
      if (alpha !== 255 || red < 250 || green < 250 || blue < 250) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  assert.ok(maxX >= minX, 'master contains a visible white glyph');
  assert.equal(minX, master.width - 1 - maxX, 'glyph is horizontally centered');
  assert.equal(minY, master.height - 1 - maxY, 'glyph is vertically centered');
});

test('every app layout uses the centered mark and app icon metadata', () => {
  const pages = [
    'index.html',
    'setup.html',
    'register.html',
    'ai-setup.html',
    'not-found.html',
    'updating.html',
  ];
  for (const name of pages) {
    const html = fs.readFileSync(path.join(publicDir, name), 'utf8');
    assert.match(
      html,
      /<img[^>]+src="\/brand\/inumio-mark-512\.png"[^>]*>/,
      `${name} renders the canonical brand mark`,
    );
    for (const tag of [
      '<link rel="icon" href="/favicon.ico" sizes="any">',
      '<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32x32.png">',
      '<link rel="apple-touch-icon" sizes="180x180" href="/brand/apple-touch-icon.png">',
      '<meta name="theme-color" content="#0163eb">',
    ]) {
      assert.ok(html.includes(tag), `${name} carries ${tag}`);
    }
  }

  const index = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  assert.match(
    index,
    /<div class="aperture-nav-brand"[^>]*>\s*<img src="\/brand\/favicon-32x32\.png" alt="" width="28" height="28">/,
  );
});

test('the favicon and manifest files trace to the canonical master', () => {
  const masterBytes = fs.readFileSync(path.join(publicDir, 'brand', 'inumio-mark-512.png'));
  const master = PNG.sync.read(masterBytes);

  for (const [name, size] of STANDARD) {
    const file = path.join(publicDir, 'brand', name);
    const image = readPng(file);
    assert.equal(image.width, size, `${name} width`);
    assert.equal(image.height, size, `${name} height`);
    // The standard icons keep transparent rounded corners; no matte fills them in.
    for (const [x, y] of [
      [0, 0],
      [size - 1, 0],
      [0, size - 1],
      [size - 1, size - 1],
    ] as const) {
      const alpha = pixel(image, x, y)[3] ?? 255;
      assert.ok(alpha < 255, `${name} corner ${x},${y} must stay transparent, got ${alpha}`);
    }
  }

  // The 512 standard icon is the canonical master, byte for byte.
  assert.deepEqual(
    fs.readFileSync(path.join(publicDir, 'brand', 'icon-512.png')),
    masterBytes,
  );

  for (const [name, size] of FULL_BLEED) {
    const image = readPng(path.join(publicDir, 'brand', name));
    assert.equal(image.width, size, `${name} width`);
    assert.equal(image.height, size, `${name} height`);
    assert.equal(isOpaque(image), true, `${name} must be opaque to every edge`);
    assert.ok(
      whiteGlyphMaximumRadius(image) <= size * 0.4,
      `${name} glyph must stay inside the 80% safe circle`,
    );
  }

  // The 512 maskable icon keeps every opaque master pixel (the glyph and every edge)
  // exactly, and fills only the formerly transparent corners with the extended gradient.
  const maskable = readPng(path.join(publicDir, 'brand', 'icon-maskable-512.png'));
  assert.equal(maskable.width, master.width);
  assert.equal(maskable.height, master.height);
  for (let y = 0; y < master.height; y += 1) {
    for (let x = 0; x < master.width; x += 1) {
      const source = pixel(master, x, y);
      const filled = pixel(maskable, x, y);
      if ((source[3] ?? 0) === 255) {
        assert.deepEqual(filled, source, `opaque master pixel ${x},${y} must stay exact`);
      } else {
        assert.equal(filled[3], 255, `transparent master pixel ${x},${y} must be filled`);
      }
    }
  }

  const ico = readIco(fs.readFileSync(path.join(publicDir, 'favicon.ico')));
  assert.deepEqual(
    ico.map((entry) => entry.size),
    [16, 32, 48],
  );
  for (const entry of ico) {
    const expected = fs.readFileSync(
      path.join(publicDir, 'brand', `favicon-${entry.size}x${entry.size}.png`),
    );
    assert.deepEqual(entry.png, expected, `ICO ${entry.size}px payload`);
    const image = PNG.sync.read(entry.png);
    assert.equal(image.width, entry.size);
    assert.equal(image.height, entry.size);
  }

  const manifest = JSON.parse(
    fs.readFileSync(path.join(publicDir, 'brand', 'site.webmanifest'), 'utf8'),
  ) as {
    name: string;
    short_name: string;
    start_url: string;
    display: string;
    background_color: string;
    theme_color: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };
  assert.deepEqual(
    { ...manifest, icons: undefined },
    {
      name: 'Inumio',
      short_name: 'Inumio',
      start_url: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#0163eb',
      icons: undefined,
    },
  );
  assert.deepEqual(manifest.icons, [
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
  ]);

  for (const name of ['index.html', 'setup.html', 'register.html', 'ai-setup.html', 'not-found.html']) {
    const html = fs.readFileSync(path.join(publicDir, name), 'utf8');
    for (const tag of HEAD_TAGS) {
      assert.ok(html.includes(tag), `${name} must carry ${tag}`);
    }
  }
});

test('the server serves the icon set before login and while setup is pending', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  const index = await fetch(`${context.baseUrl}/`);
  assert.equal(index.status, 200);
  const indexHtml = await index.text();
  for (const tag of HEAD_TAGS) assert.ok(indexHtml.includes(tag));

  const favicon = await fetch(`${context.baseUrl}/favicon.ico`);
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers.get('content-type'), 'image/x-icon');
  assert.deepEqual(
    Buffer.from(await favicon.arrayBuffer()),
    fs.readFileSync(path.join(publicDir, 'favicon.ico')),
  );

  const manifestResponse = await fetch(`${context.baseUrl}/brand/site.webmanifest`);
  assert.equal(manifestResponse.status, 200);
  assert.equal(manifestResponse.headers.get('content-type'), 'application/manifest+json');
  const manifest = (await manifestResponse.json()) as {
    name: string;
    icons: Array<{ src: string; sizes: string; type: string }>;
  };
  assert.equal(manifest.name, 'Inumio');
  for (const icon of manifest.icons) {
    const response = await fetch(`${context.baseUrl}${icon.src}`);
    assert.equal(response.status, 200, `${icon.src} is served`);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const image = PNG.sync.read(Buffer.from(await response.arrayBuffer()));
    const [width, height] = icon.sizes.split('x').map(Number);
    assert.equal(image.width, width);
    assert.equal(image.height, height);
  }

  const { token } = armInstanceSetup(context.app.db);
  assert.ok(token);
  const setup = await fetch(`${context.baseUrl}/setup`, { redirect: 'manual' });
  assert.equal(setup.status, 200);
  const setupHtml = await setup.text();
  for (const tag of HEAD_TAGS) assert.ok(setupHtml.includes(tag));

  const pendingFavicon = await fetch(`${context.baseUrl}/favicon.ico`);
  assert.equal(pendingFavicon.status, 200);
  const pendingManifest = await fetch(`${context.baseUrl}/brand/site.webmanifest`);
  assert.equal(pendingManifest.status, 200);

  const notFound = await fetch(`${context.baseUrl}/room/missing`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(notFound.status, 404);
  const notFoundHtml = await notFound.text();
  for (const tag of HEAD_TAGS) assert.ok(notFoundHtml.includes(tag));
});
