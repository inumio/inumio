import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';
import { isSemver, readPackageVersion } from '../src/server/version.js';
import { createTestApp, destroyTestApp, request } from './helpers.js';

test('package.json is the SemVer source and /api/health surfaces it', async (t) => {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as { name: string; version: string };
  const declared = readPackageVersion(repoRoot);
  assert.equal(declared.name, packageJson.name);
  assert.equal(declared.version, packageJson.version);
  assert.equal(isSemver(packageJson.version), true);

  for (const valid of ['0.1.0', '1.2.3', '1.2.3-rc.1', '1.2.3-alpha.1+build.5']) {
    assert.equal(isSemver(valid), true, `${valid} should be valid SemVer`);
  }
  for (const invalid of ['1.2', '1.2.3.4', '01.2.3', 'v1.2.3', '1.2.3-01', '1.2.3-']) {
    assert.equal(isSemver(invalid), false, `${invalid} should be rejected`);
  }

  const context = await createTestApp();
  t.after(() => destroyTestApp(context));
  const health = await request(context, '/api/health');
  assert.equal(health.status, 200);
  const body = health.body as { name?: string; version?: string };
  assert.equal(body.name, packageJson.name);
  assert.equal(body.version, packageJson.version);
});

test('the left sidebar footer carries the version slot filled from /api/health', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  const page = await fetch(`${context.baseUrl}/login`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(
    html,
    /<footer class="sidebar-footer">\s*<p class="sidebar-version" id="sidebar-version" hidden>\s*<img class="sidebar-version-mark" src="\/brand\/favicon-16x16.png" alt="" width="16" height="16">\s*<span class="sidebar-version-text" id="sidebar-version-text"><\/span>\s*<\/p>\s*<\/footer>/,
  );
  assert.doesNotMatch(html, /id="login-version"/);

  // Every page that renders the left sidebar must carry the footer slot.
  const pages = fs
    .readdirSync(path.join(repoRoot, 'public'))
    .filter((name) => name.endsWith('.html'))
    .map((name) => ({ name, markup: fs.readFileSync(path.join(repoRoot, 'public', name), 'utf8') }))
    .filter(({ markup }) => /<aside class="sidebar"/.test(markup));
  assert.ok(pages.length > 0);
  for (const { name, markup } of pages) {
    assert.match(markup, /id="sidebar-version"/, `${name} is missing the sidebar version slot`);
  }

  const health = await request(context, '/api/health');
  assert.equal(health.status, 200);
  const body = health.body as { version?: string };
  assert.match(body.version ?? '', /^\d+\.\d+\.\d+/);
});
