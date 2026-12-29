/**
 * Layout arithmetic for the image viewer. The image is drawn at its natural size,
 * centered in the stage, then scaled around that center and moved by the pan offset.
 * Offsets are CSS pixels from the center of the stage, independent of the image size.
 */

export interface ImageViewerSize {
  readonly width: number;
  readonly height: number;
}

export interface ImageViewerPoint {
  readonly x: number;
  readonly y: number;
}

export interface ImageViewerTransform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** Clockwise rotation in degrees. */
export type ImageViewerRotation = 0 | 90 | 180 | 270;

export const IMAGE_VIEWER_MAX_SCALE = 4;
export const IMAGE_VIEWER_ZOOM_STEP = 1.25;

/** Rotate by whole quarter turns; positive values rotate clockwise. */
export function rotateImageViewer(
  rotation: ImageViewerRotation,
  quarterTurns: number,
): ImageViewerRotation {
  const turns = Number.isFinite(quarterTurns) ? Math.trunc(quarterTurns) : 0;
  const next = (((rotation + turns * 90) % 360) + 360) % 360;
  return next as ImageViewerRotation;
}

/** The on-screen width and height swap for quarter turns. */
export function imageViewerRotatedSize(
  image: ImageViewerSize,
  rotation: ImageViewerRotation,
): ImageViewerSize {
  if (rotation % 180 === 0) return { width: image.width, height: image.height };
  return { width: image.height, height: image.width };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Scale that shows the whole image without enlarging a small one. Fit is also the
 * lower zoom limit, so the image can never shrink to a speck that is hard to pan back.
 */
export function imageViewerFitScale(
  stage: ImageViewerSize,
  image: ImageViewerSize,
  rotation: ImageViewerRotation = 0,
): number {
  const display = imageViewerRotatedSize(image, rotation);
  if (
    !(stage.width > 0) ||
    !(stage.height > 0) ||
    !(display.width > 0) ||
    !(display.height > 0)
  ) {
    return 0;
  }
  return Math.min(stage.width / display.width, stage.height / display.height, 1);
}

export function clampImageViewerScale(scale: number, fitScale: number): number {
  if (!Number.isFinite(scale)) return fitScale;
  return clamp(scale, fitScale, IMAGE_VIEWER_MAX_SCALE);
}

/** Keep the image centered on an axis where it fits, and prevent edge gaps where it does not. */
export function clampImageViewerPan(
  transform: ImageViewerTransform,
  stage: ImageViewerSize,
  image: ImageViewerSize,
): ImageViewerTransform {
  const maxX = Math.max(0, (image.width * transform.scale - stage.width) / 2);
  const maxY = Math.max(0, (image.height * transform.scale - stage.height) / 2);
  return {
    scale: transform.scale,
    x: clamp(transform.x, -maxX, maxX),
    y: clamp(transform.y, -maxY, maxY),
  };
}

export function fitImageViewerTransform(fitScale: number): ImageViewerTransform {
  return { scale: fitScale, x: 0, y: 0 };
}

/**
 * Zoom while keeping the image point under `anchor` (stage coordinates) in place.
 * Every zoom path goes through this function so buttons, wheel, pinch, and Fit agree
 * on the same bounds and edge clamping.
 */
export function zoomImageViewer(
  transform: ImageViewerTransform,
  targetScale: number,
  anchor: ImageViewerPoint,
  stage: ImageViewerSize,
  image: ImageViewerSize,
  fitScale: number,
): ImageViewerTransform {
  const scale = clampImageViewerScale(targetScale, fitScale);
  const current = Math.max(transform.scale, fitScale);
  if (current <= 0) return fitImageViewerTransform(fitScale);
  const ratio = scale / current;
  const centerX = stage.width / 2;
  const centerY = stage.height / 2;
  const anchorX = anchor.x - centerX;
  const anchorY = anchor.y - centerY;
  return clampImageViewerPan(
    {
      scale,
      x: anchorX - (anchorX - transform.x) * ratio,
      y: anchorY - (anchorY - transform.y) * ratio,
    },
    stage,
    image,
  );
}

export function panImageViewer(
  transform: ImageViewerTransform,
  deltaX: number,
  deltaY: number,
  stage: ImageViewerSize,
  image: ImageViewerSize,
): ImageViewerTransform {
  return clampImageViewerPan(
    { scale: transform.scale, x: transform.x + deltaX, y: transform.y + deltaY },
    stage,
    image,
  );
}

/** A viewport change re-fits only when Fit was selected; a custom zoom keeps its scale. */
export function resizeImageViewer(
  transform: ImageViewerTransform,
  fitScale: number,
  stage: ImageViewerSize,
  image: ImageViewerSize,
): ImageViewerTransform {
  return clampImageViewerPan(
    { ...transform, scale: clampImageViewerScale(transform.scale, fitScale) },
    stage,
    image,
  );
}
