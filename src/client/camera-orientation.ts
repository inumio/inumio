/**
 * Geometry shared by the camera preview and captured stills.
 *
 * Mobile browsers can keep the camera stream in the device's natural orientation
 * while the tablet is held sideways, so the preview and the canvas fallback are
 * both turned to match the screen. Resolve the screen rotation from both the modern
 * and the legacy orientation APIs, then turn a mismatched image clockwise to match
 * the screen. A browser that already rotated the stream is left untouched.
 *
 * Tablets such as the iPad have a landscape natural orientation. There, a landscape
 * screen is either unrotated (0 degrees) or upside down (180 degrees) relative to the
 * device, so a landscape camera image can need a half turn rather than a quarter turn.
 * The orientation APIs report that case differently: the modern API reports the
 * angle from the landscape natural orientation (0/180), while the legacy
 * `window.orientation` is still measured from portrait (90/-90).
 */
export interface CameraImageSize {
  width: number;
  height: number;
}

export interface CameraScreenState {
  landscape: boolean;
  /** Clockwise rotation from the device's natural orientation. */
  angle: number;
}

export interface CameraPhotoGeometry {
  width: number;
  height: number;
  /** Canvas transform in `[a, b, c, d, e, f]` order. */
  matrix: [number, number, number, number, number, number];
}

export function normalizeCameraAngle(angle: unknown): number | undefined {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return undefined;
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

/**
 * Whether the screen's natural orientation is landscape, inferred from the modern
 * screen angle. A landscape viewport with an even angle (0 or 180) or a portrait
 * viewport with an odd angle (90 or 270) can only come from a landscape-natural device.
 */
export function cameraScreenNaturalLandscape(screen: CameraScreenState): boolean {
  const angle = normalizeCameraAngle(screen.angle) ?? 0;
  return (angle % 180 === 0) === screen.landscape;
}

function angleMatchesOrientation(
  angle: number,
  naturalLandscape: boolean,
  landscape: boolean,
): boolean {
  return (angle % 180 === 0) === naturalLandscape === landscape;
}

function orientationTypeAngle(
  orientationType: string | undefined,
  naturalLandscape: boolean,
): number | undefined {
  if (naturalLandscape) {
    switch (orientationType) {
      case 'landscape-primary':
        return 0;
      case 'portrait-primary':
        return 90;
      case 'landscape-secondary':
        return 180;
      case 'portrait-secondary':
        return 270;
      default:
        return undefined;
    }
  }
  switch (orientationType) {
    case 'portrait-primary':
      return 0;
    case 'landscape-primary':
      return 90;
    case 'portrait-secondary':
      return 180;
    case 'landscape-secondary':
      return 270;
    default:
      return undefined;
  }
}

/**
 * The screen orientation APIs disagree on some tablets: Safari can report a landscape
 * orientation type with angle 0 while `window.orientation` still has the quarter turn.
 * Compare both readings to tell which natural orientation the device uses. A portrait
 * natural device reports the two as opposites; a landscape natural tablet measures the
 * legacy value from portrait, so the two readings differ by a quarter turn. Prefer the
 * modern angle when it fits that natural orientation, then the orientation type, then
 * the legacy reading.
 */
export function resolveCameraScreenAngle(input: {
  landscape: boolean;
  modernAngle?: unknown;
  legacyAngle?: unknown;
  orientationType?: string;
}): number {
  const modern = normalizeCameraAngle(input.modernAngle);
  const legacy = normalizeCameraAngle(input.legacyAngle);

  if (modern !== undefined && legacy !== undefined) {
    const naturalLandscape = (modern + legacy) % 180 === 90;
    if (naturalLandscape) {
      if (angleMatchesOrientation(modern, true, input.landscape)) return modern;
      const fromType = orientationTypeAngle(input.orientationType, true);
      if (
        fromType !== undefined &&
        angleMatchesOrientation(fromType, true, input.landscape)
      ) {
        return fromType;
      }
      return input.landscape ? 0 : 90;
    }
    if (angleMatchesOrientation(modern, false, input.landscape)) return modern;
    if (angleMatchesOrientation(legacy, false, input.landscape)) return legacy;
    const fromType = orientationTypeAngle(input.orientationType, false);
    if (
      fromType !== undefined &&
      angleMatchesOrientation(fromType, false, input.landscape)
    ) {
      return fromType;
    }
    return input.landscape ? 90 : 0;
  }

  if (modern !== undefined) return modern;
  if (legacy !== undefined) {
    if (legacy === 180) return 180;
    if (angleMatchesOrientation(legacy, false, input.landscape)) return legacy;
    return legacy;
  }
  if (input.landscape) return input.orientationType === 'landscape-secondary' ? 270 : 90;
  return input.orientationType === 'portrait-secondary' ? 180 : 0;
}

/**
 * Clockwise turn needed to fix an image whose shape disagrees with the screen.
 * A half-turn screen adds another 180 degrees, turning 90 into 270.
 */
function screenTurn(screen: CameraScreenState): number {
  const angle = normalizeCameraAngle(screen.angle) ?? 0;
  if (angle === 90 || angle === 270) return angle;
  return angle === 180 ? 270 : 90;
}

function screenIsUpsideDown(screen: CameraScreenState): boolean {
  return normalizeCameraAngle(screen.angle) === 180;
}

/** Clockwise turn needed to make a captured still match the screen. */
export function cameraCaptureRotation(
  image: CameraImageSize,
  screen: CameraScreenState,
): number {
  if (!(image.width > 0) || !(image.height > 0)) return 0;
  if (image.width > image.height === screen.landscape) {
    // The shape already matches the screen. A half-turn cannot be hidden by a
    // browser that rotated the stream to the screen, so only 180 can remain.
    return screenIsUpsideDown(screen) ? 180 : 0;
  }
  return screenTurn(screen);
}

/**
 * The live preview only needs a turn when the stream itself disagrees with the
 * screen. A portrait screen whose track reports landscape dimensions is already
 * painted upright by the browser, so that case is left alone. On a landscape screen
 * a landscape stream can still be upside down on a landscape-natural tablet.
 */
export function cameraPreviewRotation(
  video: CameraImageSize,
  screen: CameraScreenState,
): number {
  if (!(video.width > 0) || !(video.height > 0)) return 0;
  const angle = normalizeCameraAngle(screen.angle) ?? 0;
  if (!screen.landscape) {
    if (video.width > video.height) return 0;
    return angle === 180 ? 180 : 0;
  }
  if (video.width > video.height) {
    return angle === 180 ? 180 : 0;
  }
  return screenTurn(screen);
}

/**
 * The canvas transform that makes raw pixels upright for an EXIF orientation value.
 * Orientations 5-8 swap the width and height. Values outside 1-8 are left alone.
 */
export function exifOrientationTransform(
  orientation: number,
  image: CameraImageSize,
): CameraPhotoGeometry {
  const width = image.width;
  const height = image.height;
  switch (orientation) {
    case 2:
      return { width, height, matrix: [-1, 0, 0, 1, width, 0] };
    case 3:
      return { width, height, matrix: [-1, 0, 0, -1, width, height] };
    case 4:
      return { width, height, matrix: [1, 0, 0, -1, 0, height] };
    case 5:
      return { width: height, height: width, matrix: [0, 1, 1, 0, 0, 0] };
    case 6:
      return { width: height, height: width, matrix: [0, 1, -1, 0, height, 0] };
    case 7:
      return {
        width: height,
        height: width,
        matrix: [0, -1, -1, 0, height, width],
      };
    case 8:
      return { width: height, height: width, matrix: [0, -1, 1, 0, 0, width] };
    default:
      return { width, height, matrix: [1, 0, 0, 1, 0, 0] };
  }
}

/** The clockwise rotation part of an EXIF orientation transform. */
export function exifOrientationRotation(orientation: number): number {
  switch (orientation) {
    case 3:
    case 4:
      return 180;
    case 5:
    case 6:
      return 90;
    case 7:
    case 8:
      return 270;
    default:
      return 0;
  }
}

/** Compose a second transform after the first one, both in canvas matrix order. */
export function composeCameraGeometry(
  first: CameraPhotoGeometry,
  second: CameraPhotoGeometry,
): CameraPhotoGeometry {
  const [a1, b1, c1, d1, e1, f1] = first.matrix;
  const [a2, b2, c2, d2, e2, f2] = second.matrix;
  const clean = (value: number) => (value === 0 ? 0 : value);
  return {
    width: second.width,
    height: second.height,
    matrix: [
      clean(a2 * a1 + c2 * b1),
      clean(b2 * a1 + d2 * b1),
      clean(a2 * c1 + c2 * d1),
      clean(b2 * c1 + d2 * d1),
      clean(a2 * e1 + c2 * f1 + e2),
      clean(b2 * e1 + d2 * f1 + f2),
    ],
  };
}

/** The canvas transform for a clockwise rotation computed by the camera geometry. */
export function cameraRotationTransform(
  rotation: number,
  image: CameraImageSize,
): CameraPhotoGeometry {
  switch (normalizeCameraAngle(rotation)) {
    case 90:
      return {
        width: image.height,
        height: image.width,
        matrix: [0, 1, -1, 0, image.height, 0],
      };
    case 180:
      return {
        width: image.width,
        height: image.height,
        matrix: [-1, 0, 0, -1, image.width, image.height],
      };
    case 270:
      return {
        width: image.height,
        height: image.width,
        matrix: [0, -1, 1, 0, 0, image.width],
      };
    default:
      return {
        width: image.width,
        height: image.height,
        matrix: [1, 0, 0, 1, 0, 0],
      };
  }
}

function u16(bytes: Uint8Array, offset: number, little: boolean): number | undefined {
  if (offset < 0 || offset + 2 > bytes.length) return undefined;
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  return little ? a | (b << 8) : (a << 8) | b;
}

function u32(bytes: Uint8Array, offset: number, little: boolean): number | undefined {
  if (offset < 0 || offset + 4 > bytes.length) return undefined;
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return little
    ? (a | (b << 8) | (c << 16) | (d << 24)) >>> 0
    : ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function isJpegExifSegment(
  bytes: Uint8Array,
  dataStart: number,
  dataEnd: number,
): boolean {
  return (
    dataEnd - dataStart >= 6 &&
    bytes[dataStart] === 0x45 &&
    bytes[dataStart + 1] === 0x78 &&
    bytes[dataStart + 2] === 0x69 &&
    bytes[dataStart + 3] === 0x66 &&
    bytes[dataStart + 4] === 0 &&
    bytes[dataStart + 5] === 0
  );
}

function parseJpegExifOrientation(
  bytes: Uint8Array,
  start: number,
  end: number,
): number | undefined {
  if (end - start < 8) return undefined;
  const little =
    bytes[start] === 0x49 && bytes[start + 1] === 0x49
      ? true
      : bytes[start] === 0x4d && bytes[start + 1] === 0x4d
        ? false
        : undefined;
  if (little === undefined || u16(bytes, start + 2, little) !== 42) return undefined;
  const ifdOffset = u32(bytes, start + 4, little);
  if (ifdOffset === undefined) return undefined;
  const ifdStart = start + ifdOffset;
  if (ifdStart < start || ifdStart + 2 > end) return undefined;
  const entries = u16(bytes, ifdStart, little);
  if (entries === undefined) return undefined;
  for (let index = 0; index < entries; index += 1) {
    const entry = ifdStart + 2 + index * 12;
    if (entry + 12 > end) break;
    const tag = u16(bytes, entry, little);
    const type = u16(bytes, entry + 2, little);
    const count = u32(bytes, entry + 4, little);
    if (tag !== 0x0112 || type !== 3 || !count) continue;
    const value = u16(bytes, entry + 8, little);
    if (value !== undefined && value >= 1 && value <= 8) return value;
  }
  return undefined;
}

/** Read the EXIF Orientation tag from JPEG bytes, if it is present. */
export function readJpegExifOrientation(bytes: Uint8Array): number | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) {
      markerOffset += 1;
    }
    if (markerOffset >= bytes.length) return undefined;
    const marker = bytes[markerOffset] ?? 0;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset = markerOffset + 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    if (markerOffset + 2 >= bytes.length) return undefined;
    const length = ((bytes[markerOffset + 1] ?? 0) << 8) | (bytes[markerOffset + 2] ?? 0);
    if (length < 2) return undefined;
    const dataStart = markerOffset + 3;
    const segmentEnd = markerOffset + 1 + length;
    if (segmentEnd > bytes.length) return undefined;
    if (marker === 0xe1 && isJpegExifSegment(bytes, dataStart, segmentEnd)) {
      return parseJpegExifOrientation(bytes, dataStart + 6, segmentEnd);
    }
    offset = segmentEnd;
  }
  return undefined;
}

/**
 * Copy JPEG bytes without their EXIF APP1 segment. Decoding the stripped bytes gives
 * the raw pixels, so the caller can apply the EXIF transform once instead of guessing
 * whether the browser already applied it. Returns undefined when nothing was removed.
 */
export function stripJpegExif(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const parts: Uint8Array[] = [];
  let copyStart = 0;
  let removed = false;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) {
      markerOffset += 1;
    }
    if (markerOffset >= bytes.length) break;
    const marker = bytes[markerOffset] ?? 0;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset = markerOffset + 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (markerOffset + 2 >= bytes.length) break;
    const length = ((bytes[markerOffset + 1] ?? 0) << 8) | (bytes[markerOffset + 2] ?? 0);
    if (length < 2) break;
    const dataStart = markerOffset + 3;
    const segmentEnd = markerOffset + 1 + length;
    if (segmentEnd > bytes.length) break;
    if (marker === 0xe1 && isJpegExifSegment(bytes, dataStart, segmentEnd)) {
      parts.push(bytes.subarray(copyStart, offset));
      copyStart = segmentEnd;
      removed = true;
    }
    offset = segmentEnd;
  }
  if (!removed) return undefined;
  parts.push(bytes.subarray(copyStart));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let position = 0;
  for (const part of parts) {
    output.set(part, position);
    position += part.length;
  }
  return output;
}
