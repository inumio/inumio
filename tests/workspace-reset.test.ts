import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');

function functionBody(name: string): string {
  return new RegExp(`function ${name}\\([^)]*\\): void \\{([\\s\\S]*?)\\n\\}`).exec(client)?.[1] ?? '';
}

test('a new account starts from an empty workspace before its data loads', () => {
  const reset = functionBody('resetWorkspaceClient');
  assert.match(reset, /state\.rooms = \[\];/);
  assert.match(reset, /state\.messages = \[\];/);
  assert.match(reset, /state\.room = undefined;/);
  assert.match(reset, /roomList\.replaceChildren\(\);/);
  assert.match(reset, /messageList\.replaceChildren\(\);/);
  assert.match(reset, /directoryList\.replaceChildren\(\);/);
  assert.match(reset, /roomTitle\.textContent = 'Inumio';/);

  const startApp =
    /async function startApp\([\s\S]*?\): Promise<void> \{([\s\S]*?)\n\}/.exec(client)?.[1] ?? '';
  const resetAt = startApp.indexOf('resetWorkspaceClient();');
  assert.ok(resetAt >= 0, 'signing in must clear the previous account workspace');
  const revealAt = startApp.indexOf('appView.hidden = false;');
  assert.ok(
    revealAt > resetAt,
    'the previous workspace must be cleared before the app is made visible',
  );
  const gateAt = startApp.indexOf('showForcedPasswordChange();');
  assert.ok(
    gateAt > resetAt,
    'the forced-password gate must not be able to reveal the previous account workspace',
  );

  const showLogin = functionBody('showLogin');
  assert.match(showLogin, /resetWorkspaceClient\(\);/);
});
