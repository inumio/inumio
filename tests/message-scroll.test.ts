import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

const client = fs.readFileSync(path.join(repoRoot, 'src', 'client', 'app.ts'), 'utf8');

test('room entry keeps following the latest message while lazy images load', () => {
  assert.match(client, /let followLatest = false;/);
  assert.match(
    client,
    /function scrollToBottom\(\): void \{\s*followLatest = true;\s*messagesScroll\.scrollTop = messagesScroll\.scrollHeight;/,
  );
  assert.match(
    client,
    /new ResizeObserver\(\(\) => \{\s*if \(followLatest\) scrollToBottom\(\);\s*\}\);\s*messageListResizeObserver\.observe\(messageList\);/,
  );
});

test('a deliberate scroll away releases the bottom pin and opening a room resets it', () => {
  assert.match(
    client,
    /messagesScroll\.addEventListener\('scroll', \(\) => \{\s*closeMessageMenu\(\);\s*followLatest = isNearBottom\(\);/,
  );
  assert.match(
    client,
    /state\.messages = \[\];\s*state\.hasMore = false;\s*state\.loadingOlder = false;\s*followLatest = false;/,
  );
});
