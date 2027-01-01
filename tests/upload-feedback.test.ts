import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
const styles = fs.readFileSync(path.join(repoRoot, 'public/styles.css'), 'utf8');
const server = fs.readFileSync(path.join(repoRoot, 'src/server/app.ts'), 'utf8');

function clientFunction(name: string): string {
  const match = new RegExp(
    `(?:async )?function ${name}\\([^)]*\\): [^{]+\\{([\\s\\S]*?)\\n\\}`,
  ).exec(client);
  assert.ok(match, `${name} exists in the client`);
  return match[1] ?? '';
}

test('a file upload shows an optimistic message before the slow request starts', () => {
  const upload = clientFunction('uploadFiles');
  const draft = upload.indexOf('state.uploadDraft = draft');
  const firstRequest = upload.indexOf('await fetch(');
  assert.ok(draft > 0, 'uploadFiles installs the draft');
  assert.ok(firstRequest > draft, 'the draft renders before the upload request begins');
  assert.match(upload, /const following = isNearBottom\(\);\s*renderUploadDraft\(\);\s*if \(following\) scrollToBottom\(\);/);
  assert.match(upload, /draft\.uploadedCount \+= 1;\s*if \(state\.uploadDraft === draft\) renderUploadDraft\(\);/);
  assert.match(upload, /draft\.posting = true;\s*if \(state\.uploadDraft === draft\) renderUploadDraft\(\);/);
  assert.ok(
    upload.indexOf('discardUploadDraft(draft)') < upload.indexOf('appendMessage(posted.message)'),
    'the placeholder is removed before the real message is appended',
  );
  assert.match(upload, /discardUploadDraft\(draft\);\s*renderMessages\(\);/);
});

test('the optimistic message previews images and videos with a visible status', () => {
  const element = clientFunction('makeUploadDraftElement');
  assert.match(element, /isPreviewableImage\(file\.mime\)/);
  assert.match(element, /isPreviewableVideo\(file\.mime\)/);
  assert.match(element, /image\.src = file\.previewUrl;/);
  assert.match(element, /video\.src = file\.previewUrl;/);
  assert.match(element, /upload-draft-spinner/);
  assert.match(element, /setAttribute\('role', 'status'\)/);
  assert.match(clientFunction('uploadDraftStatusText'), /Uploading/);
  assert.match(clientFunction('uploadDraftStatusText'), /Sending…/);
  assert.match(clientFunction('createUploadDraft'), /URL\.createObjectURL\(file\)/);
  assert.match(clientFunction('discardUploadDraft'), /URL\.revokeObjectURL\(file\.previewUrl\)/);
});

test('the upload message renders in an otherwise empty room and is cleaned up on reset', () => {
  const render = clientFunction('renderMessages');
  assert.doesNotMatch(render, /No messages yet\.'\);\s*return;/);
  assert.match(render, /syncMessageGrouping\(\);\s*renderUploadDraft\(\);/);
  assert.match(client, /state\.pendingUpload = undefined;\s*discardUploadDraft\(\);/);
  assert.match(clientFunction('renderUploadDraft'), /state\.room\?\.id !== draft\.roomId/);
});

test('the upload status stays legible with reduced motion', () => {
  assert.match(styles, /\.upload-draft-status\s*\{[^}]*display:\s*flex/);
  assert.match(styles, /\.upload-draft-spinner\s*\{[^}]*animation:\s*setup-spin/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.upload-draft-spinner\s*\{\s*animation:\s*none;/);
});

test('the CSP allows the local blob video preview used while a video uploads', () => {
  assert.match(server, /"media-src 'self' blob:"/);
});
