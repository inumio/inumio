import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestApp, destroyTestApp } from './helpers.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Aperture assets are served before setup and revalidate cheaply', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  for (const [route, type] of [
    ['/aperture.css', /text\/css/],
    ['/layout-boot.js', /javascript/],
  ] as const) {
    const response = await fetch(`${context.baseUrl}${route}`);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type') ?? '', type, route);
    assert.equal(response.headers.get('cache-control'), 'no-cache', route);
    assert.ok(response.headers.get('etag'), `${route} carries an ETag`);
    await response.arrayBuffer();
  }
});

test('every page that renders the client or auth loads the boot script and Aperture stylesheet', () => {
  const pages = [
    'index.html',
    'setup.html',
    'register.html',
    'ai-setup.html',
    'not-found.html',
    'updating.html',
  ];
  for (const page of pages) {
    const html = fs.readFileSync(path.join(repoRoot, 'public', page), 'utf8');
    assert.match(html, /<meta name="viewport" content="[^"]*viewport-fit=cover/, page);
    assert.match(html, /<script src="\/layout-boot\.js"><\/script>/, page);
    assert.match(html, /<link rel="stylesheet" href="\/aperture\.css">/, page);
    if (page !== 'updating.html') {
      const boot = html.indexOf('/layout-boot.js');
      const styles = html.indexOf('/styles.css');
      const aperture = html.indexOf('/aperture.css');
      assert.ok(boot >= 0 && boot < styles && styles < aperture, `${page} loads in order`);
    }
  }
});

test('the single client DOM carries the Aperture navigation, filters and tablet overlay', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
  assert.match(html, /<nav class="aperture-nav" aria-label="Primary">/);
  assert.match(html, /data-aperture-nav="chats"/);
  assert.match(html, /id="aperture-room-list-backdrop"/);
  assert.match(html, /data-aperture-filter="unread"/);
  assert.match(html, /id="aperture-filters"|class="aperture-filters"/);
  assert.match(html, /id="composer-send"/);
  assert.match(html, /id="aperture-settings-modal"/);
  assert.match(html, /id="aperture-settings-notifications"/);
  assert.match(html, /id="aperture-header-notifications"/);
  assert.match(html, /id="aperture-header-search"/);
  assert.match(html, /id="aperture-room-actions-modal"/);
});
