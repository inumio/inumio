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
