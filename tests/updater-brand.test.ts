import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repoRoot } from '../src/server/config.js';

test('the updater surfaces show the product mark, not a letter avatar', () => {
  const wizard = fs.readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
  assert.match(
    wizard,
    /<div class="update-wizard-brand">\s*<img class="update-wizard-mark" src="\/brand\/inumio-mark-512\.png" alt="" width="30" height="30">\s*<span class="update-wizard-name">Inumio<\/span>/,
  );
  assert.doesNotMatch(wizard, /class="update-wizard-mark"[^>]*>\s*I\s*</);

  const maintenance = fs.readFileSync(path.join(repoRoot, 'public', 'updating.html'), 'utf8');
  assert.match(
    maintenance,
    /<div class="brand"><img class="mark" src="\/brand\/inumio-mark-512\.png" alt="" width="34" height="34"><span class="name">Inumio<\/span><\/div>/,
  );
  assert.doesNotMatch(maintenance, /class="mark"[^>]*>\s*I\s*</);
});
