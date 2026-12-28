import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(repoRoot, 'public', 'styles.css'), 'utf8');
const client = fs.readFileSync(path.join(repoRoot, 'src', 'client', 'app.ts'), 'utf8');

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

test('the compact topbar stays pinned when the message list is overscrolled', () => {
  const app = cssRule(css, '.app');
  assert.match(app, /position:\s*fixed/);
  assert.match(app, /height:\s*100dvh/, 'the shell follows the dynamic mobile viewport');
  assert.match(app, /overflow:\s*hidden/);

  const header = cssRule(css, '.room-header');
  assert.match(header, /position:\s*sticky/);
  assert.match(header, /top:\s*0/);

  assert.match(cssRule(css, '.messages-scroll'), /overscroll-behavior:\s*contain/);
});

test('the open workspace cannot scroll the document behind the app', () => {
  assert.match(css, /html,\s*body\s*\{[^}]*overscroll-behavior:\s*none/);
  assert.match(cssRule(css, 'body.app-open'), /overflow:\s*hidden/);
  assert.match(client, /appView\.hidden = false;\s*document\.body\.classList\.add\('app-open'\)/);
  assert.match(client, /appView\.hidden = true;\s*document\.body\.classList\.remove\('app-open'\)/);
});
