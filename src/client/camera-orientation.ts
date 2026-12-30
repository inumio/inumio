/**
 * Geometry shared by the camera preview and captured stills.
 *
 * Mobile browsers can keep the camera stream in the device's natural orientation
 * while the tablet is held sideways, so the preview and the canvas fallback are
 * both turned a quarter turn. Resolve the screen rotation from both the modern and
 * the legacy orientation APIs, then turn a mismatched image clockwise to match the
 * screen. A browser that already rotated the stream is left untouched.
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

export function normalizeCameraAngle(angle: unknown): number | undefined {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return undefined;
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

/**
 * The screen orientation APIs disagree on some tablets: Safari can report a
 * landscape orientation type with angle 0 while `window.orientation` still has
 * the quarter turn. Prefer whichever reading matches the current viewport shape.
 */
export function resolveCameraScreenAngle(input: {
  landscape: boolean;
  modernAngle?: unknown;
  legacyAngle?: unknown;
  orientationType?: string;
}): number {
  const matchesViewport = (angle: number | undefined): angle is number =>
    angle !== undefined && (angle % 180 === 0) !== input.landscape;
  const modern = normalizeCameraAngle(input.modernAngle);
  if (matchesViewport(modern)) return modern;
  const legacy = normalizeCameraAngle(input.legacyAngle);
  if (matchesViewport(legacy)) return legacy;
  if (input.landscape) return input.orientationType === 'landscape-secondary' ? 270 : 90;
  return input.orientationType === 'portrait-secondary' ? 180 : 0;
}

function screenTurn(screen: CameraScreenState): number {
  const angle = normalizeCameraAngle(screen.angle) ?? 0;
  return angle === 90 || angle === 270 ? angle : 90;
}

/** Clockwise quarter turns needed to make a captured still match the screen. */
export function cameraCaptureRotation(
  image: CameraImageSize,
  screen: CameraScreenState,
): number {
  if (!(image.width > 0) || !(image.height > 0)) return 0;
  if (image.width > image.height === screen.landscape) return 0;
  return screenTurn(screen);
}

/**
 * The live preview only needs a turn when the stream itself is portrait while the
 * tablet is sideways. A portrait screen whose track reports landscape dimensions
 * is already painted upright by the browser, so that case is left alone.
 */
export function cameraPreviewRotation(
  video: CameraImageSize,
  screen: CameraScreenState,
): number {
  if (!screen.landscape) return 0;
  if (!(video.width > 0) || !(video.height > 0)) return 0;
  if (video.width > video.height) return 0;
  return screenTurn(screen);
}
