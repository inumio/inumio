import sharp, { type Metadata, type OutputInfo } from 'sharp';

/** The encoder quality every optimized image is written with. */
export const IMAGE_OPTIMIZATION_QUALITY = 80;
/** Longest edge for images we know to be photographs. */
export const IMAGE_OPTIMIZATION_MAX_EDGE = 2048;

// Do not replace a file for a negligible saving: a lossy re-encode should only be
// paid for when it makes a meaningful difference.
const MIN_SAVING_BYTES = 16 * 1024;
const MIN_SAVING_RATIO = 0.1;
const MAX_INPUT_PIXELS = 100_000_000;
const PROCESS_TIMEOUT_SECONDS = 10;
const MAX_CONCURRENT_OPTIMIZATIONS = 2;

/**
 * A camera image taken through the app is marked at upload. Camera EXIF upgrades a
 * file upload that carries it. Image Playground output is known to be generated.
 * Everything else is treated as a graphic that may contain text; it keeps its pixel
 * dimensions and is only recompressed.
 */
export type ImageOptimizationOrigin = 'camera' | 'generated' | 'upload';
export type ImageOptimizationProfile = 'photo' | 'text';

export interface OptimizedImage {
  bytes: Buffer;
  mime: 'image/webp';
  extension: 'webp';
  width: number;
  height: number;
  profile: ImageOptimizationProfile;
}

// BMP is not always built into libvips, but this list is a deliberate raster-only
// gate: a mislabelled document or vector file must not be rasterized just because it
// was sent with an image/* Content-Type.
const RASTER_FORMATS = new Set([
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'tiff',
  'heif',
  'bmp',
]);

let activeOptimizations = 0;
const optimizationWaiters: Array<() => void> = [];

async function acquireOptimizationSlot(): Promise<void> {
  if (activeOptimizations < MAX_CONCURRENT_OPTIMIZATIONS) {
    activeOptimizations += 1;
    return;
  }
  await new Promise<void>((resolve) => optimizationWaiters.push(resolve));
}

function releaseOptimizationSlot(): void {
  const next = optimizationWaiters.shift();
  if (next) next();
  else activeOptimizations -= 1;
}

function u16(buffer: Uint8Array, offset: number, little: boolean): number | undefined {
  if (offset < 0 || offset + 2 > buffer.length) return undefined;
  const a = buffer[offset] ?? 0;
  const b = buffer[offset + 1] ?? 0;
  return little ? a | (b << 8) : (a << 8) | b;
}

function u32(buffer: Uint8Array, offset: number, little: boolean): number | undefined {
  if (offset < 0 || offset + 4 > buffer.length) return undefined;
  const a = buffer[offset] ?? 0;
  const b = buffer[offset + 1] ?? 0;
  const c = buffer[offset + 2] ?? 0;
  const d = buffer[offset + 3] ?? 0;
  return little
    ? (a | (b << 8) | (c << 16) | (d << 24)) >>> 0
    : ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function asciiField(buffer: Uint8Array, offset: number, length: number): string {
  let text = '';
  const end = Math.min(buffer.length, offset + length);
  for (let index = offset; index < end; index += 1) {
    const byte = buffer[index] ?? 0;
    if (byte === 0) break;
    text += String.fromCharCode(byte);
  }
  return text.trim();
}

/**
 * APNG's animation control chunk can be missed by an image pipeline that only reports
 * "png"; scanning the PNG chunk sequence keeps the first frame from being extracted
 * as though the image were static.
 */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false;
  }
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = u32(bytes, offset, false);
    const type = asciiField(bytes, offset + 4, 4);
    if (type === 'acTL') return true;
    if (type === 'IEND' || length === undefined) return false;
    offset += 12 + length;
  }
  return false;
}

/**
 * Whether the EXIF directory names a camera as the source. We deliberately require
 * the Make or Model tag rather than merely any EXIF block: orientation and colour
 * profiles are common in screenshots and edited graphics.
 */
export function hasCameraExif(exif: Uint8Array | undefined): boolean {
  if (!exif || exif.length < 8) return false;
  let start = 0;
  if (
    exif.length >= 6 &&
    exif[0] === 0x45 &&
    exif[1] === 0x78 &&
    exif[2] === 0x69 &&
    exif[3] === 0x66 &&
    exif[4] === 0 &&
    exif[5] === 0
  ) {
    start = 6;
  }
  const tiff = exif.subarray(start);
  if (tiff.length < 8) return false;
  const order = asciiField(tiff, 0, 2);
  const little = order === 'II';
  if (!little && order !== 'MM') return false;
  if (u16(tiff, 2, little) !== 42) return false;
  const ifdOffset = u32(tiff, 4, little);
  if (ifdOffset === undefined) return false;
  const entries = u16(tiff, ifdOffset, little);
  if (entries === undefined) return false;

  for (let index = 0; index < entries; index += 1) {
    const entry = ifdOffset + 2 + index * 12;
    if (entry + 12 > tiff.length) break;
    const tag = u16(tiff, entry, little);
    const type = u16(tiff, entry + 2, little);
    const count = u32(tiff, entry + 4, little);
    const valueOffset = u32(tiff, entry + 8, little);
    if ((tag !== 0x010f && tag !== 0x0110) || type !== 2 || count === undefined || count === 0) {
      continue;
    }
    const valueStart = count <= 4 ? entry + 8 : valueOffset;
    if (valueStart === undefined) continue;
    const value = asciiField(tiff, valueStart, count);
    if (value.length > 0) return true;
  }
  return false;
}

export function imageOptimizationProfile(
  origin: ImageOptimizationOrigin,
  exif: Uint8Array | undefined,
): ImageOptimizationProfile {
  if (origin === 'camera' || origin === 'generated' || hasCameraExif(exif)) return 'photo';
  return 'text';
}

/**
 * Optimize one accepted image for storage. Returns undefined when the image is not
 * a supported static raster, is animated, is unreadable, or would not be meaningfully
 * smaller. Callers keep their original bytes in every one of those cases.
 */
export async function optimizeImage(
  input: Buffer,
  options: { origin: ImageOptimizationOrigin },
): Promise<OptimizedImage | undefined> {
  await acquireOptimizationSlot();
  try {
    let metadata: Metadata;
    try {
      metadata = await sharp(input, {
        animated: false,
        failOn: 'error',
        limitInputPixels: MAX_INPUT_PIXELS,
      })
        .timeout({ seconds: PROCESS_TIMEOUT_SECONDS })
        .metadata();
    } catch {
      return undefined;
    }

    if (
      !metadata.format ||
      !RASTER_FORMATS.has(metadata.format) ||
      metadata.format === 'svg' ||
      (metadata.format === 'png' && isAnimatedPng(input)) ||
      !metadata.width ||
      !metadata.height ||
      (metadata.pages ?? 1) > 1
    ) {
      return undefined;
    }

    const profile = imageOptimizationProfile(options.origin, metadata.exif);
    let pipeline = sharp(input, {
      animated: false,
      failOn: 'error',
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .timeout({ seconds: PROCESS_TIMEOUT_SECONDS });
    if (profile === 'photo') {
      pipeline = pipeline.resize({
        width: IMAGE_OPTIMIZATION_MAX_EDGE,
        height: IMAGE_OPTIMIZATION_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }

    let output: { data: Buffer; info: OutputInfo };
    try {
      output = await pipeline
        .keepIccProfile()
        .webp({
          quality: IMAGE_OPTIMIZATION_QUALITY,
          effort: 4,
          smartSubsample: true,
          // Generated images can contain rendered lettering, and the text-safe
          // branch is by definition graphics. Photographs use the photo preset.
          preset: profile === 'text' || options.origin === 'generated' ? 'text' : 'photo',
        })
        .toBuffer({ resolveWithObject: true });
    } catch {
      return undefined;
    }

    const saving = input.length - output.data.length;
    if (
      saving <= 0 ||
      saving < MIN_SAVING_BYTES ||
      saving / input.length < MIN_SAVING_RATIO
    ) {
      return undefined;
    }

    return {
      bytes: output.data,
      mime: 'image/webp',
      extension: 'webp',
      width: output.info.width,
      height: output.info.height,
      profile,
    };
  } finally {
    releaseOptimizationSlot();
  }
}
