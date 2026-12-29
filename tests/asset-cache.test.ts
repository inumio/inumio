import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestApp, destroyTestApp } from './helpers.js';

test('static assets revalidate cheaply and versioned images cache immutably', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  // Unversioned shell assets keep no-cache, but carry validators so a repeat visit
  // revalidates to an empty 304 instead of downloading the whole response again.
  const styles = await fetch(`${context.baseUrl}/styles.css`);
  assert.equal(styles.status, 200);
  assert.equal(styles.headers.get('cache-control'), 'no-cache');
  const stylesEtag = styles.headers.get('etag');
  assert.ok(stylesEtag, 'static files carry an ETag');
  const stylesModified = styles.headers.get('last-modified');
  assert.ok(stylesModified, 'static files carry Last-Modified');
  await styles.arrayBuffer();

  const revalidated = await fetch(`${context.baseUrl}/styles.css`, {
    headers: { 'If-None-Match': stylesEtag! },
  });
  assert.equal(revalidated.status, 304);
  assert.equal((await revalidated.arrayBuffer()).byteLength, 0);

  const revalidatedByDate = await fetch(`${context.baseUrl}/styles.css`, {
    headers: { 'If-Modified-Since': stylesModified! },
  });
  assert.equal(revalidatedByDate.status, 304);
  assert.equal((await revalidatedByDate.arrayBuffer()).byteLength, 0);

  const brand = await fetch(`${context.baseUrl}/brand/inumio-mark-512.png`);
  assert.equal(brand.status, 200);
  assert.equal(brand.headers.get('cache-control'), 'no-cache');
  const brandEtag = brand.headers.get('etag');
  assert.ok(brandEtag, 'brand images carry an ETag');
  await brand.arrayBuffer();
  const brandRevalidated = await fetch(`${context.baseUrl}/brand/inumio-mark-512.png`, {
    headers: { 'If-None-Match': brandEtag! },
  });
  assert.equal(brandRevalidated.status, 304);
  assert.equal((await brandRevalidated.arrayBuffer()).byteLength, 0);

  // The client versions sprite URLs with the catalog version, so the sheet is safe
  // to keep in the browser cache for a year.
  const sprite = await fetch(
    `${context.baseUrl}/emoji/sheets/people-sprites.png?v=${encodeURIComponent('test-version')}`,
  );
  assert.equal(sprite.status, 200);
  assert.match(
    sprite.headers.get('cache-control') ?? '',
    /public, max-age=31536000, immutable/,
  );
  const spriteEtag = sprite.headers.get('etag');
  assert.ok(spriteEtag, 'emoji sprites carry an ETag');
  await sprite.arrayBuffer();
  const spriteRevalidated = await fetch(
    `${context.baseUrl}/emoji/sheets/people-sprites.png?v=${encodeURIComponent('test-version')}`,
    { headers: { 'If-None-Match': spriteEtag! } },
  );
  assert.equal(spriteRevalidated.status, 304);
  assert.equal((await spriteRevalidated.arrayBuffer()).byteLength, 0);

  const catalog = await fetch(`${context.baseUrl}/emoji/catalog.json`);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get('cache-control'), 'no-cache');
  assert.ok(catalog.headers.get('etag'), 'the emoji catalog carries an ETag');
  await catalog.arrayBuffer();
});
