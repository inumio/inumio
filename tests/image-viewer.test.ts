import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampImageViewerPan,
  clampImageViewerScale,
  fitImageViewerTransform,
  imageViewerFitScale,
  imageViewerRotatedSize,
  panImageViewer,
  resizeImageViewer,
  rotateImageViewer,
  zoomImageViewer,
} from '../src/client/image-viewer-geometry.js';

const stage = { width: 1000, height: 800 };
const landscape = { width: 2000, height: 1000 };

test('fit shows the whole image at its natural size for small images and never upscales them', () => {
  assert.equal(imageViewerFitScale(stage, landscape), 0.5);
  assert.equal(imageViewerFitScale(stage, { width: 200, height: 100 }), 1);
  assert.equal(imageViewerFitScale({ width: 400, height: 300 }, { width: 2000, height: 1000 }), 0.2);
  assert.deepEqual(fitImageViewerTransform(0.5), { scale: 0.5, x: 0, y: 0 });
});

test('fit refuses to divide by an unmeasured image or stage', () => {
  assert.equal(imageViewerFitScale({ width: 0, height: 800 }, landscape), 0);
  assert.equal(imageViewerFitScale(stage, { width: 2000, height: 0 }), 0);
});

test('rotating turns the image in quarter steps and wraps around', () => {
  assert.equal(rotateImageViewer(0, 1), 90);
  assert.equal(rotateImageViewer(0, -1), 270);
  assert.equal(rotateImageViewer(270, 1), 0);
  assert.equal(rotateImageViewer(90, -3), 180);
  assert.equal(rotateImageViewer(180, 0.9), 180);
  assert.deepEqual(imageViewerRotatedSize(landscape, 0), { width: 2000, height: 1000 });
  assert.deepEqual(imageViewerRotatedSize(landscape, 90), { width: 1000, height: 2000 });
  assert.deepEqual(imageViewerRotatedSize(landscape, 180), { width: 2000, height: 1000 });
  assert.deepEqual(imageViewerRotatedSize(landscape, 270), { width: 1000, height: 2000 });
});

test('fit uses the rotated dimensions, while a half turn keeps the same fit', () => {
  assert.equal(imageViewerFitScale(stage, landscape, 90), 0.4);
  assert.equal(imageViewerFitScale(stage, landscape, 180), 0.5);
  assert.equal(imageViewerFitScale(stage, landscape, 270), 0.4);
  assert.equal(imageViewerFitScale(stage, { width: 200, height: 100 }, 90), 1);
});

test('zoom bounds start at fit and stop at 400 percent', () => {
  assert.equal(clampImageViewerScale(0.25, 0.5), 0.5);
  assert.equal(clampImageViewerScale(1.5, 0.5), 1.5);
  assert.equal(clampImageViewerScale(12, 0.5), 4);
  assert.equal(clampImageViewerScale(Number.NaN, 0.5), 0.5);
});

test('zooming around a point keeps that image point under the cursor', () => {
  const anchor = { x: 750, y: 400 };
  const before = fitImageViewerTransform(0.5);
  const after = zoomImageViewer(before, 1, anchor, stage, landscape, 0.5);
  assert.deepEqual(after, { scale: 1, x: -250, y: 0 });

  const pointBefore = {
    x: (anchor.x - stage.width / 2 - before.x) / before.scale,
    y: (anchor.y - stage.height / 2 - before.y) / before.scale,
  };
  const pointAfter = {
    x: (anchor.x - stage.width / 2 - after.x) / after.scale,
    y: (anchor.y - stage.height / 2 - after.y) / after.scale,
  };
  assert.ok(Math.abs(pointBefore.x - pointAfter.x) < 1e-9);
  assert.ok(Math.abs(pointBefore.y - pointAfter.y) < 1e-9);
});

test('an anchored zoom is still clamped when its anchor would drag an edge into the stage', () => {
  const image = { width: 1000, height: 1000 };
  const fit = imageViewerFitScale(stage, image);
  const after = zoomImageViewer(
    fitImageViewerTransform(fit),
    10,
    { x: 990, y: 400 },
    stage,
    image,
    fit,
  );
  assert.equal(after.scale, 4);
  assert.equal(after.x, -1500);
  assert.equal(after.y, 0);
});

test('panning stops at the image edge and stays centered on axes that fit', () => {
  const atTwo = { scale: 1, x: 0, y: 0 };
  assert.deepEqual(
    panImageViewer(atTwo, 2000, 2000, stage, landscape),
    { scale: 1, x: 500, y: 100 },
  );
  assert.deepEqual(
    panImageViewer(atTwo, -2000, -2000, stage, landscape),
    { scale: 1, x: -500, y: -100 },
  );
  assert.deepEqual(
    clampImageViewerPan({ scale: 0.5, x: 300, y: 300 }, stage, landscape),
    { scale: 0.5, x: 0, y: 0 },
  );
  assert.deepEqual(
    panImageViewer({ scale: 1, x: 0, y: 0 }, 300, 300, stage, { width: 400, height: 400 }),
    { scale: 1, x: 0, y: 0 },
  );
});

test('a resize preserves a custom zoom and pan, but raises the zoom to a larger new fit', () => {
  const before = { scale: 0.8, x: 300, y: 50 };
  assert.deepEqual(
    resizeImageViewer(before, 0.3, { width: 600, height: 600 }, landscape),
    { scale: 0.8, x: 300, y: 50 },
  );
  const grownStage = { width: 1900, height: 1600 };
  const newFit = imageViewerFitScale(grownStage, landscape);
  assert.deepEqual(
    resizeImageViewer(before, newFit, grownStage, landscape),
    { scale: newFit, x: 0, y: 0 },
  );
});
