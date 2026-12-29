import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestApp, destroyTestApp, request } from './helpers.js';

test('unknown browser paths return the Inumio not-found page without leaking the path', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  const page = await fetch(`${context.baseUrl}/room/announcements`, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
  });
  assert.equal(page.status, 404);
  assert.match(page.headers.get('content-type') ?? '', /^text\/html; charset=utf-8$/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.match(html, /Page not found/);
  assert.match(html, /Inumio/);
  assert.match(html, /\/room\/announcements/);
  assert.match(html, /href="\/"/);
  assert.match(html, /<script src="\/layout-boot\.js"><\/script>/);
  assert.equal(
    /<script(?![^>]*src="\/layout-boot\.js")/.test(html),
    false,
    'the 404 page carries only the static layout boot script',
  );

  const escaped = await fetch(`${context.baseUrl}/room/ranch&chat`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(escaped.status, 404);
  const escapedHtml = await escaped.text();
  assert.match(escapedHtml, /\/room\/ranch&amp;chat/);
  assert.equal(escapedHtml.includes('/room/ranch&chat'), false, 'the attempted path is escaped');

  const api = await request(context, '/api/definitely-missing', {
    headers: { Accept: 'text/html' },
  });
  assert.equal(api.status, 404);
  assert.match(api.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(api.body, { error: 'not found' });

  const appPage = await fetch(`${context.baseUrl}/channel/announcements`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(appPage.status, 200);
  assert.match(appPage.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(await appPage.text(), /<div id="app" class="app" hidden>/);

  const unknownChannel = await fetch(`${context.baseUrl}/channel/no-such-channel`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(unknownChannel.status, 200, 'the client owns the in-app room not-found state');
  assert.match(await unknownChannel.text(), /<div id="app" class="app" hidden>/);

  const asset = await fetch(`${context.baseUrl}/assets/definitely-missing.js`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(asset.status, 404);
  assert.equal(
    (asset.headers.get('content-type') ?? '').startsWith('text/html'),
    false,
    'a missing asset keeps its non-HTML miss',
  );
});

test('a non-browser request for an unknown path keeps the JSON 404', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  const response = await request(context, '/room/announcements', {
    headers: { Accept: 'application/json' },
  });
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(response.body, { error: 'not found' });
});
