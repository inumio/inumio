import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cameraCaptureRotation,
  cameraPreviewRotation,
  cameraRotationTransform,
  cameraScreenNaturalLandscape,
  composeCameraGeometry,
  exifOrientationRotation,
  exifOrientationTransform,
  normalizeCameraAngle,
  readJpegExifOrientation,
  resolveCameraScreenAngle,
  stripJpegExif,
} from '../src/client/camera-orientation.js';

test('screen angle resolves both portrait-natural and landscape-natural devices', () => {
  assert.equal(normalizeCameraAngle(-90), 270);
  assert.equal(normalizeCameraAngle(450), 90);
  assert.equal(normalizeCameraAngle(undefined), undefined);

  // An iPad has a landscape natural orientation. Its modern angle is measured from
  // that landscape orientation (0 or 180), while window.orientation is still measured
  // from portrait (90 or -90).
  assert.equal(
    resolveCameraScreenAngle({
      landscape: true,
      modernAngle: 0,
      legacyAngle: 90,
      orientationType: 'landscape-primary',
    }),
    0,
  );
  assert.equal(
    resolveCameraScreenAngle({
      landscape: true,
      modernAngle: 180,
      legacyAngle: -90,
      orientationType: 'landscape-secondary',
    }),
    180,
  );
  // A portrait-natural phone reports the two readings as opposites.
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

test('a landscape-natural tablet flips a landscape capture when the device is upside down', () => {
  const upsideDown = { landscape: true, angle: 180 };
  assert.equal(cameraCaptureRotation({ width: 2100, height: 1200 }, upsideDown), 180);
  assert.equal(cameraCaptureRotation({ width: 1200, height: 2100 }, upsideDown), 270);
  assert.equal(
    cameraCaptureRotation({ width: 2100, height: 1200 }, { landscape: true, angle: 0 }),
    0,
  );
});

test('portrait captures are left upright', () => {
  const portrait = { landscape: false, angle: 0 };
  assert.equal(cameraCaptureRotation({ width: 1200, height: 2100 }, portrait), 0);
  assert.equal(cameraCaptureRotation({ width: 2100, height: 1200 }, portrait), 90);
  assert.equal(cameraCaptureRotation({ width: 0, height: 0 }, portrait), 0);
  assert.equal(cameraCaptureRotation({ width: 1200, height: 2100 }, { landscape: false, angle: 180 }), 180);
});

test('the live preview turns a portrait stream on a landscape screen', () => {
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

test('the live preview flips a landscape stream on a landscape-natural tablet', () => {
  const upsideDown = { landscape: true, angle: 180 };
  assert.equal(cameraPreviewRotation({ width: 2100, height: 1200 }, upsideDown), 180);
  assert.equal(cameraPreviewRotation({ width: 1200, height: 2100 }, upsideDown), 270);
  assert.equal(
    cameraPreviewRotation({ width: 2100, height: 1200 }, { landscape: true, angle: 0 }),
    0,
  );
});

test('canvas transforms match the EXIF orientation values', () => {
  const size = { width: 200, height: 100 };
  assert.deepEqual(exifOrientationTransform(1, size), {
    width: 200,
    height: 100,
    matrix: [1, 0, 0, 1, 0, 0],
  });
  assert.deepEqual(exifOrientationTransform(3, size), {
    width: 200,
    height: 100,
    matrix: [-1, 0, 0, -1, 200, 100],
  });
  assert.deepEqual(exifOrientationTransform(6, size), {
    width: 100,
    height: 200,
    matrix: [0, 1, -1, 0, 100, 0],
  });
  assert.deepEqual(cameraRotationTransform(180, size), exifOrientationTransform(3, size));
  assert.deepEqual(cameraRotationTransform(270, size), exifOrientationTransform(8, size));
});

test('a landscape-natural tablet rotates raw landscape captures to the real screen direction', () => {
  assert.equal(cameraScreenNaturalLandscape({ landscape: true, angle: 0 }), true);
  assert.equal(cameraScreenNaturalLandscape({ landscape: true, angle: 180 }), true);
  assert.equal(cameraScreenNaturalLandscape({ landscape: true, angle: 90 }), false);
  assert.equal(cameraScreenNaturalLandscape({ landscape: false, angle: 90 }), true);
  assert.equal(cameraScreenNaturalLandscape({ landscape: false, angle: 0 }), false);

  const raw = { width: 3264, height: 2448 };
  const normalized = (orientation: number, screen: { landscape: boolean; angle: number }) => {
    const base = exifOrientationTransform(orientation, raw);
    if (!cameraScreenNaturalLandscape(screen)) return base;
    const target = normalizeCameraAngle(screen.angle) ?? 0;
    const correction =
      normalizeCameraAngle(target - exifOrientationRotation(orientation)) ?? 0;
    return correction === 0
      ? base
      : composeCameraGeometry(base, cameraRotationTransform(correction, base));
  };

  // An iPad Air in landscape reports a quarter-turn EXIF tag even though the raw
  // sensor frame is already landscape. The result must stay unrotated.
  assert.deepEqual(normalized(6, { landscape: true, angle: 0 }), {
    width: 3264,
    height: 2448,
    matrix: [1, 0, 0, 1, 0, 0],
  });
  // The opposite landscape direction is the same frame turned half a turn.
  assert.deepEqual(normalized(6, { landscape: true, angle: 180 }), {
    width: 3264,
    height: 2448,
    matrix: [-1, 0, 0, -1, 3264, 2448],
  });
  // The portrait iPad already works and must keep its orientation.
  assert.deepEqual(normalized(6, { landscape: false, angle: 90 }), {
    width: 2448,
    height: 3264,
    matrix: [0, 1, -1, 0, 2448, 0],
  });
  // A portrait-natural phone keeps using the EXIF orientation unchanged.
  assert.deepEqual(
    normalized(6, { landscape: true, angle: 90 }),
    exifOrientationTransform(6, raw),
  );
});

function jpegWithExifOrientation(orientation: number): Uint8Array {
  const tiff = [
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ];
  const app1 = [
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00,
    ...tiff,
  ];
  const length = app1.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    length >> 8,
    length & 0xff,
    ...app1,
    0xff,
    0xd9,
  ]);
}

test('JPEG EXIF orientation is read and the metadata segment can be stripped', () => {
  const bytes = jpegWithExifOrientation(3);
  assert.equal(readJpegExifOrientation(bytes), 3);
  const stripped = stripJpegExif(bytes);
  assert.ok(stripped);
  assert.equal(readJpegExifOrientation(stripped), undefined);
  assert.deepEqual([...stripped], [0xff, 0xd8, 0xff, 0xd9]);
  assert.equal(stripJpegExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), undefined);
});
