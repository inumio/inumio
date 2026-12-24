import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');

function cssRule(styles: string, selector: string): string {
  const pattern = new RegExp(
    '(?:^|\\n)\\s*' +
      selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') +
      '\\s*\\{([^}]*)\\}',
  );
  const match = styles.match(pattern);
  assert.ok(match, `the ${selector} rule exists`);
  return match[1] ?? '';
}

test('the sidebar keeps its measured width on tablet layouts', () => {
  const root = cssRule(css, ':root');
  // At 1600 px 16% is the measured 256 px. On an iPad Air (820 px wide, or
  // 1180 px in landscape) a plain percentage collapses the sidebar, so it must
  // not fall below the measured width.
  assert.match(root, /--sidebar-width:\s*max\(\s*16%\s*,\s*256px\s*\)/);
  assert.match(cssRule(css, '.sidebar'), /min-width:\s*256px/);
});

test('the narrow-screen drawer still takes over below the mobile breakpoint', () => {
  const mobileStart = css.indexOf('@media (max-width: 640px)');
  assert.ok(mobileStart >= 0, 'the mobile media query exists');
  const mobile = css.slice(mobileStart);
  const sidebar = mobile.slice(mobile.indexOf('.sidebar {'), mobile.indexOf('}', mobile.indexOf('.sidebar {')) + 1);
  assert.match(sidebar, /width:\s*min\(280px,\s*80vw\)/);
  assert.match(sidebar, /min-width:\s*0/);
});
