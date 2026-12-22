import assert from 'node:assert/strict';
import test from 'node:test';
import { safeRenderUrl } from '../src/client/safe-url.js';

const ORIGIN = 'https://chat.example.test';

test('safeRenderUrl accepts same-origin root-relative paths', () => {
  assert.equal(safeRenderUrl('/uploads/abc', ORIGIN), `${ORIGIN}/uploads/abc`);
  assert.equal(
    safeRenderUrl('/api/image-playground/images/abc%20def/content?download=1#top', ORIGIN),
    `${ORIGIN}/api/image-playground/images/abc%20def/content?download=1#top`,
  );
  assert.equal(safeRenderUrl('/a/../b', ORIGIN), `${ORIGIN}/b`);
});

test('safeRenderUrl accepts only same-origin blob URLs', () => {
  const blob = `blob:${ORIGIN}/00000000-0000-0000-0000-000000000000`;
  assert.equal(safeRenderUrl(blob, ORIGIN), blob);
  assert.equal(safeRenderUrl('blob:https://evil.example.test/uuid', ORIGIN), undefined);
  assert.equal(safeRenderUrl('blob:javascript:alert(1)', ORIGIN), undefined);
});

test('safeRenderUrl rejects control characters that the URL parser strips', () => {
  for (const value of [
    '/\t/evil.example.test',
    '/\n/evil.example.test',
    '/\r/evil.example.test',
    '/\t\\evil.example.test',
    '/uploads/a\tb',
  ]) {
    assert.equal(safeRenderUrl(value, ORIGIN), undefined, JSON.stringify(value));
  }
});

test('safeRenderUrl rejects off-origin and non-http(s) URLs', () => {
  for (const value of [
    '//evil.example.test/x',
    '/\\evil.example.test/x',
    'https://evil.example.test/x',
    'https://chat.example.test/x',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'relative/path',
    '',
    null,
    undefined,
  ]) {
    assert.equal(safeRenderUrl(value, ORIGIN), undefined, JSON.stringify(value));
  }
});

test('safeRenderUrl rejects an unusable page origin', () => {
  assert.equal(safeRenderUrl('/uploads/a', ''), undefined);
  assert.equal(safeRenderUrl('/uploads/a', 'null'), undefined);
});

test('accepted URLs always resolve to the page origin', () => {
  for (const value of [
    '/uploads/a',
    '/api/rooms/room-1/icon?v=2',
    `blob:${ORIGIN}/00000000-0000-0000-0000-000000000000`,
  ]) {
    const safe = safeRenderUrl(value, ORIGIN);
    assert.ok(safe);
    assert.equal(new URL(safe).origin, ORIGIN);
  }
});
