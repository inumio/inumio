import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cameraCaptureRotation,
  cameraPreviewRotation,
  normalizeCameraAngle,
  resolveCameraScreenAngle,
} from '../src/client/camera-orientation.js';

test('screen angle prefers the orientation reading that matches the viewport', () => {
  assert.equal(normalizeCameraAngle(-90), 270);
  assert.equal(normalizeCameraAngle(450), 90);
  assert.equal(normalizeCameraAngle(undefined), undefined);

  // Safari on iPad can report a landscape type with angle 0 while the legacy API
  // still carries the quarter turn.
  assert.equal(
    resolveCameraScreenAngle({
      landscape: true,
      modernAngle: 0,
      legacyAngle: 90,
      orientationType: 'landscape-primary',
    }),
    90,
  );
  assert.equal(
    resolveCameraScreenAngle({
      landscape: true,
      modernAngle: 90,
      legacyAngle: -90,
      orientationType: 'landscape-primary',
    }),
    90,
  );
  assert.equal(
    resolveCameraScreenAngle({
      landscape: true,
      modernAngle: 270,
      legacyAngle: 90,
      orientationType: 'landscape-secondary',
    }),
    270,
  );
  assert.equal(
    resolveCameraScreenAngle({ landscape: false, modernAngle: 0, legacyAngle: 0 }),
    0,
  );
});

test('a portrait camera image on a sideways tablet turns to match the screen', () => {
  const landscape = { landscape: true, angle: 90 };
  assert.equal(cameraCaptureRotation({ width: 1200, height: 2100 }, landscape), 90);
  assert.equal(
    cameraCaptureRotation({ width: 1200, height: 2100 }, { landscape: true, angle: 270 }),
    270,
  );
  assert.equal(cameraCaptureRotation({ width: 2100, height: 1200 }, landscape), 0);
});

test('portrait captures are left upright', () => {
  const portrait = { landscape: false, angle: 0 };
  assert.equal(cameraCaptureRotation({ width: 1200, height: 2100 }, portrait), 0);
  assert.equal(cameraCaptureRotation({ width: 2100, height: 1200 }, portrait), 90);
  assert.equal(cameraCaptureRotation({ width: 0, height: 0 }, portrait), 0);
});

test('the live preview only turns a portrait stream on a landscape screen', () => {
  const landscape = { landscape: true, angle: 90 };
  assert.equal(cameraPreviewRotation({ width: 1200, height: 2100 }, landscape), 90);
  assert.equal(cameraPreviewRotation({ width: 2100, height: 1200 }, landscape), 0);
  // A portrait screen whose track reports landscape dimensions is already painted
  // upright by the browser; do not turn that preview.
  assert.equal(
    cameraPreviewRotation({ width: 2100, height: 1200 }, { landscape: false, angle: 0 }),
    0,
  );
});
