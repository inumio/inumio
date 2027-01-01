import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
const markup = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
const styles = fs.readFileSync(path.join(repoRoot, 'public/styles.css'), 'utf8');

function clientFunction(name: string): string {
  const match = new RegExp(
    `(?:async )?function ${name}\\([^)]*\\): [^{]+\\{([\\s\\S]*?)\\n\\}`,
  ).exec(client);
  assert.ok(match, `${name} exists in the client`);
  return match[1] ?? '';
}

test('camera preview requests a high-resolution video mode rather than the 640x480 default', () => {
  const request = clientFunction('requestCameraStream');
  assert.match(request, /width: \{ ideal: CAMERA_IDEAL_WIDTH \}/);
  assert.match(request, /height: \{ ideal: CAMERA_IDEAL_HEIGHT \}/);
  assert.doesNotMatch(clientFunction('startCamera'), /video: true/);

  const width = Number(/const CAMERA_IDEAL_WIDTH = (\d+);/.exec(client)?.[1]);
  const height = Number(/const CAMERA_IDEAL_HEIGHT = (\d+);/.exec(client)?.[1]);
  assert.ok(width >= 1920, `the requested camera width is at least 1920 (got ${width})`);
  assert.ok(height >= 1080, `the requested camera height is at least 1080 (got ${height})`);
});

test('camera capture uses a full-resolution still and falls back to the high-resolution preview frame', () => {
  const capture = clientFunction('captureCameraPhoto');
  assert.match(capture, /new ImageCapture\(track\)\.takePhoto\(\)/);
  assert.match(capture, /if \(!blob\) blob = await captureCameraFrame\(\);/);
  assert.match(capture, /cameraCaptureId !== captureId/);

  const frame = clientFunction('captureCameraFrame');
  assert.match(frame, /canvas\.width = cameraVideo\.videoWidth;/);
  assert.match(frame, /canvas\.height = cameraVideo\.videoHeight;/);
  assert.match(frame, /'image\/jpeg',\s*CAMERA_JPEG_QUALITY/);
});

test('Apple camera stills come from the preview frame instead of the unreliable still exposure', () => {
  const capture = clientFunction('captureCameraPhoto');
  assert.match(client, /function cameraStillUsesPreviewExposure\(\): boolean/);
  assert.match(client, /\/iPhone\|iPad\|iPod\//);
  assert.match(client, /navigator\.maxTouchPoints/);
  // iPadOS reports a Macintosh user agent, so touch input identifies the tablet.
  assert.match(client, /\/Macintosh\/\.test\(userAgent\)/);
  assert.match(capture, /const previewExposure = cameraStillUsesPreviewExposure\(\);/);
  // Skip ImageCapture entirely on Apple so takePhoto's separate exposure cannot run.
  assert.match(
    capture,
    /if \(!previewExposure && track && typeof ImageCapture === 'function'\)/,
  );
});

test('a still captured much darker than the live preview falls back to the preview frame', () => {
  const capture = clientFunction('captureCameraPhoto');
  assert.match(
    capture,
    /const previewLuminance = previewExposure \? undefined : cameraPreviewLuminance\(\);/,
  );
  assert.match(capture, /const stillLuminance = await cameraBlobLuminance\(blob\);/);
  assert.match(capture, /stillLuminance < previewLuminance \* CAMERA_STILL_DARKER_RATIO/);
  assert.match(capture, /blob = undefined;/);
  assert.match(capture, /if \(!blob\) blob = await captureCameraFrame\(\);/);

  const luminance = clientFunction('cameraFrameLuminance');
  assert.match(luminance, /context\.getImageData\(0, 0, canvas\.width, canvas\.height\)/);
  assert.match(client, /const CAMERA_STILL_DARKER_RATIO = 0\.6;/);
});

test('a captured camera photo or video keeps its MIME type and gets a matching extension', () => {
  const useCapture = clientFunction('useCameraCapture');
  assert.match(useCapture, /const fallbackType = cameraCaptureKind === 'video' \? 'video\/webm' : 'image\/jpeg';/);
  assert.match(useCapture, /cameraBlob\.type\.split\(';'\)/);
  assert.match(useCapture, /new File\(\[cameraBlob\], `camera-\$\{stamp\}\.\$\{extension\}`, \{ type \}\)/);

  const extension = clientFunction('cameraFileExtension');
  assert.match(extension, /case 'video\/mp4':\s*\n\s*return 'mp4';/);
  assert.match(extension, /case 'video\/webm':\s*\n\s*return 'webm';/);
});

test('a captured camera photo marks its upload as a camera image', () => {
  const useCapture = clientFunction('useCameraCapture');
  // closeModal() stops the camera and clears cameraCaptureKind before uploadFiles
  // runs, so the origin must be captured while the modal is still open.
  assert.match(useCapture, /const cameraPhoto = cameraCaptureKind === 'photo';/);
  const closed = useCapture.indexOf('closeModal(uploadModal)');
  assert.ok(closed > 0);
  assert.ok(useCapture.indexOf('const cameraPhoto = cameraCaptureKind') < closed);
  assert.doesNotMatch(useCapture.slice(closed), /cameraCaptureKind/);
  assert.match(useCapture, /uploadFiles\(\[file\], \{ camera: cameraPhoto \}\)/);
  const send = clientFunction('uploadFiles');
  assert.match(send, /options\.camera\s*\?\s*\{ 'X-Image-Origin': 'camera' \}/);
});

test('the uploader camera offers a video mode and keeps it gated by the video setting', () => {
  assert.match(markup, /id="camera-mode-photo"/);
  assert.match(markup, /id="camera-mode-video"/);
  assert.match(markup, /id="camera-clip"[^>]*controls/);
  assert.match(markup, /id="camera-recording-timer"/);
  assert.match(client, /return state\.media\.allowVideo && cameraVideoCaptureSupported\(\);/);
  assert.match(client, /uploadCamera\.disabled = !cameraCaptureAllowed\(\);/);
  assert.match(client, /cameraMode === 'photo' \? 'Capture' : 'Start recording'/);
});

test('video capture records the live stream with audio when the microphone is available', () => {
  const open = clientFunction('openCameraStream');
  assert.match(open, /requestCameraStream\(true\)/);
  assert.match(open, /return requestCameraStream\(false\);/);

  const request = clientFunction('requestCameraStream');
  assert.match(request, /audio,/);

  const recording = clientFunction('startCameraRecording');
  assert.match(recording, /cameraStream\.getAudioTracks\(\)\.length > 0/);
  assert.match(recording, /options\.audioBitsPerSecond = CAMERA_AUDIO_BITS_PER_SECOND;/);
  assert.match(recording, /options\.videoBitsPerSecond = bitsPerSecond;/);
  assert.match(recording, /new MediaRecorder\(cameraStream, options\)/);
  assert.match(recording, /recorder\.addEventListener\('stop'/);
  assert.match(recording, /showCameraCapture\(blob, 'video'\)/);

  const bits = clientFunction('cameraRecordingBitsPerSecond');
  assert.match(bits, /const uploadLimit = state\.media\.maxUploadBytes;/);
  assert.match(bits, /Math\.max\(1_000_000, budget\)/);

  const mime = clientFunction('cameraRecordingMimeType');
  assert.match(mime, /MediaRecorder\.isTypeSupported/);
  assert.match(client, /'video\/webm;codecs=vp8,opus'/);
});

test('camera stills bake the device orientation into upright pixels before upload', () => {
  const capture = clientFunction('captureCameraPhoto');
  assert.match(capture, /blob = await normalizeCameraPhoto\(blob\);/);
  assert.match(client, /createImageBitmap\(blob, \{ imageOrientation: 'from-image' \}\)/);
  assert.match(client, /cameraCaptureRotation\(/);
  assert.match(client, /cameraPreviewRotation\(/);
  assert.match(client, /legacyAngle: legacy/);
  assert.match(client, /cameraVideo\.classList\.toggle\('camera-rotated'/);
  assert.match(styles, /\.camera-stage video\.camera-rotated/);
});
