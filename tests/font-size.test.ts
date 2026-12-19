import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_MAX,
  FONT_SIZE_STEPS,
  fontSizeScale,
  nextFontSize,
  parseFontSize,
  type FontSizePercent,
} from '../src/shared/font-size.js';

test('the page font-size button steps up by 10 and wraps at the top', () => {
  assert.deepEqual([...FONT_SIZE_STEPS], [100, 110, 120, 130, 140, 150]);
  assert.equal(DEFAULT_FONT_SIZE, 100);
  assert.equal(FONT_SIZE_MAX, 150);

  let current: FontSizePercent = DEFAULT_FONT_SIZE;
  const seen: FontSizePercent[] = [current];
  for (let index = 0; index < FONT_SIZE_STEPS.length; index += 1) {
    current = nextFontSize(current);
    seen.push(current);
  }
  assert.deepEqual(seen, [100, 110, 120, 130, 140, 150, 100]);
});

function cssRule(css: string, selector: string): string {
  const pattern = new RegExp(
    '(?:^|\\n)\\s*' +
      selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') +
      '\\s*\\{([^}]*)\\}',
  );
  const match = css.match(pattern);
  assert.ok(match, `the ${selector} rule exists`);
  return match[1] ?? '';
}

test('gallery and shared text controls can grow instead of pinning their line box', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
  // At 150% the glyph line grows while a fixed pixel height does not. The
  // action labels then spill outside their own borders, as the gallery showed.
  for (const selector of [
    '.admin-action',
    '.admin-submit',
    '.admin-input',
    '.image-playground-card-share-action',
    '.image-playground-card-remove',
    '.prompt-copy-button',
    '.community-gallery-sort',
    '.image-playground-generate',
    '.image-playground-save',
    '.composer-input',
    '.message-title',
    '.room-badge',
    '.pending-badge',
  ]) {
    const rule = cssRule(css, selector);
    assert.match(rule, /min-height:/, `${selector} keeps its baseline height through min-height`);
    assert.doesNotMatch(
      rule,
      /(?:^|[;{\s])height:/,
      `${selector} must not pin the text to a fixed pixel height`,
    );
  }
});

test('directory metadata columns scale with the font ladder', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
  // Fixed px columns are narrower than the larger text, so the member count and
  // date run into each other and under the join button at 150%.
  assert.match(cssRule(css, '.directory-members'), /width:\s*5rem/);
  assert.match(cssRule(css, '.directory-created'), /width:\s*7\.375rem/);
});

test('admin rows and emoji size chips wrap their content instead of squeezing it', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
  assert.match(cssRule(css, '.admin-row'), /flex-wrap:\s*wrap/);
  assert.match(cssRule(css, '.admin-emoji-size-head'), /flex-wrap:\s*wrap/);
  assert.match(cssRule(css, '.emoji-size-chips'), /flex-wrap:\s*wrap/);
});

test('sidebar section labels grow with the page font scale instead of clipping', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
  const start = css.indexOf('.sidebar-section-title {');
  assert.ok(start >= 0, 'the sidebar section label rule exists');
  const rule = css.slice(start, css.indexOf('}', start) + 1);
  // A fixed pixel height stays 16px while the label's 1rem line box grows, which
  // cuts the category names in half at the 150% font-size step.
  assert.match(rule, /min-height:\s*var\(--sidebar-section-label-height\)/);
  assert.doesNotMatch(rule, /(?:^|[;{\s])height:/);
});

test('only values on the size ladder are restored; anything else falls back to default', () => {
  assert.equal(parseFontSize(null), 100);
  assert.equal(parseFontSize(undefined), 100);
  assert.equal(parseFontSize(''), 100);
  assert.equal(parseFontSize('0'), 100);
  assert.equal(parseFontSize('105'), 100);
  assert.equal(parseFontSize('110'), 110);
  assert.equal(parseFontSize('150'), 150);
  assert.equal(parseFontSize('nonsense'), 100);
  assert.equal(fontSizeScale(110), '1.1');
  assert.equal(fontSizeScale(150), '1.5');
});
