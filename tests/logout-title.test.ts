import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

test('signing out clears the unread count from the tab title', () => {
  const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
  const showLogin = /function showLogin\(message\?: string\): void \{([\s\S]*?)\n\}/.exec(client)?.[1] ?? '';
  assert.match(showLogin, /state\.rooms = \[\];/);
  assert.match(
    showLogin,
    /updateUnreadTitle\(\);/,
    'the login view must reset the title after the workspace room state is cleared',
  );
});
