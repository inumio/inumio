import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  IMAGE_OPTIMIZATION_MAX_EDGE,
  hasCameraExif,
  imageOptimizationProfile,
  isAnimatedPng,
  optimizeImage,
} from '../src/server/image-optimize.js';
import { repoRoot } from '../src/server/config.js';

function noise(width: number, height: number, channels: number): Buffer {
  const raw = Buffer.alloc(width * height * channels);
  let state = 0x12345678;
  for (let index = 0; index < raw.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    raw[index] = state & 0xff;
  }
  return raw;
}

async function photoJpeg(options: {
  width?: number;
  height?: number;
  camera?: boolean;
  orientation?: number;
} = {}): Promise<Buffer> {
  const width = options.width ?? 2100;
  const height = options.height ?? 1200;
  let image = sharp(noise(width, height, 3), {
    raw: { width, height, channels: 3 },
  }).jpeg({ quality: 90 });
  if (options.camera) {
    image = image.withExif({ IFD0: { Make: 'Test Camera', Model: 'Model 1' } });
  }
  if (options.orientation) {
    image = image.withMetadata({ orientation: options.orientation });
  }
  return image.toBuffer();
}

async function graphicPng(options: {
  width?: number;
  height?: number;
  transparent?: boolean;
  noisy?: boolean;
} = {}): Promise<Buffer> {
  const width = options.width ?? 2100;
  const height = options.height ?? 1200;
  if (options.noisy) {
    return sharp(noise(width, height, 4), {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();
  }
  let shapes = '';
  for (let index = 0; index < 40; index += 1) {
    const shade = index % 3 === 0 ? '#2b5c8f' : index % 3 === 1 ? '#6b7280' : '#9aa5b1';
    shapes += `<rect x="80" y="${40 + index * 28}" width="${800 + ((index * 137) % 900)}" height="8" rx="4" fill="${shade}"/>`;
  }
  const background = options.transparent ? '' : '<rect width="100%" height="100%" fill="#f4f6fa"/>';
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${background}${shapes}</svg>`,
  );
  return sharp(svg).png().toBuffer();
}

test('graphics without camera metadata keep their pixel dimensions', async () => {
  const source = await graphicPng();
  const optimized = await optimizeImage(source, { origin: 'upload' });
  assert.ok(optimized);
  assert.equal(optimized.mime, 'image/webp');
  assert.equal(optimized.profile, 'text');
  assert.equal(optimized.width, 2100);
  assert.equal(optimized.height, 1200);
  assert.ok(optimized.bytes.length < source.length);
  const metadata = await sharp(optimized.bytes).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.exif, undefined);
});

test('camera captures and camera EXIF use the 2048 photographic limit', async () => {
  const camera = await photoJpeg({ camera: true });
  const fromExif = await optimizeImage(camera, { origin: 'upload' });
  assert.ok(fromExif);
  assert.equal(fromExif.profile, 'photo');
  assert.equal(fromExif.width, IMAGE_OPTIMIZATION_MAX_EDGE);
  assert.ok(fromExif.height <= IMAGE_OPTIMIZATION_MAX_EDGE);

  const noMetadata = await photoJpeg();
  const fromCapture = await optimizeImage(noMetadata, { origin: 'camera' });
  assert.ok(fromCapture);
  assert.equal(fromCapture.profile, 'photo');
  assert.equal(fromCapture.width, IMAGE_OPTIMIZATION_MAX_EDGE);

  const generated = await graphicPng();
  const playback = await optimizeImage(generated, { origin: 'generated' });
  assert.ok(playback);
  assert.equal(playback.profile, 'photo');
  assert.equal(playback.width, IMAGE_OPTIMIZATION_MAX_EDGE);
});

test('a JPEG without camera metadata stays full size but is recompressed', async () => {
  const source = await photoJpeg();
  const optimized = await optimizeImage(source, { origin: 'upload' });
  assert.ok(optimized);
  assert.equal(optimized.profile, 'text');
  assert.equal(optimized.width, 2100);
  assert.equal(optimized.height, 1200);
});

test('only camera EXIF identifies a photo; an orientation tag alone does not', async () => {
  const oriented = await photoJpeg({ orientation: 6 });
  const metadata = await sharp(oriented).metadata();
  assert.equal(metadata.orientation, 6);
  assert.equal(hasCameraExif(metadata.exif), false);
  assert.equal(imageOptimizationProfile('upload', metadata.exif), 'text');

  const camera = await photoJpeg({ camera: true });
  const cameraMetadata = await sharp(camera).metadata();
  assert.equal(hasCameraExif(cameraMetadata.exif), true);
  assert.equal(imageOptimizationProfile('upload', cameraMetadata.exif), 'photo');
});

test('EXIF orientation is applied before the photographic limit and metadata is stripped', async () => {
  const source = await photoJpeg({ camera: true, orientation: 6 });
  const optimized = await optimizeImage(source, { origin: 'upload' });
  assert.ok(optimized);
  assert.equal(optimized.profile, 'photo');
  assert.equal(optimized.height, IMAGE_OPTIMIZATION_MAX_EDGE);
  const metadata = await sharp(optimized.bytes).metadata();
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.exif, undefined);
});

test('transparency survives an image optimization', async () => {
  const source = await graphicPng({ width: 900, height: 600, noisy: true });
  const optimized = await optimizeImage(source, { origin: 'upload' });
  assert.ok(optimized);
  assert.equal(optimized.width, 900);
  assert.equal(optimized.height, 600);
  const metadata = await sharp(optimized.bytes).metadata();
  assert.equal(metadata.hasAlpha, true);
  assert.equal(metadata.channels, 4);
});

test('animated images, SVG and files that would not shrink stay byte-for-byte', async () => {
  const gif = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', 'catjam.gif'));
  assert.equal(await optimizeImage(gif, { origin: 'upload' }), undefined);

  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="2100" height="1200"><rect width="100%" height="100%" fill="#fff"/></svg>',
  );
  assert.equal(await optimizeImage(svg, { origin: 'upload' }), undefined);

  const tiny = await sharp({
    create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
  assert.equal(await optimizeImage(tiny, { origin: 'upload' }), undefined);
  assert.equal(await optimizeImage(Buffer.from('not an image'), { origin: 'camera' }), undefined);
});

test('the PNG animation chunk is detected before a still frame can be extracted', () => {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const acTL = Buffer.alloc(16);
  acTL.writeUInt32BE(8, 0);
  acTL.write('acTL', 4, 'ascii');
  assert.equal(isAnimatedPng(Buffer.concat([signature, acTL])), true);
  assert.equal(isAnimatedPng(Buffer.concat([signature, Buffer.from('not a chunk')])), false);
});
