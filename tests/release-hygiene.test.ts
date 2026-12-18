import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyPublicSourceMarker, verifyReleaseHygiene } from '../tools/package-release.js';

const internalDocs = ['docs', 'design'].join('/');
const homePath = ['', 'home', 'someone', 'project'].join('/');

test('the public release hygiene check rejects internal documentation and home paths', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-release-hygiene-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'dist', 'ai');
  fs.mkdirSync(app, { recursive: true });
  const file = path.join(app, 'settings.js');
  fs.writeFileSync(file, 'const endpoint = "";\nconst room = "general";\n');
  assert.doesNotThrow(() => verifyReleaseHygiene(root));
  fs.writeFileSync(file, `// See ${internalDocs}/typing.md.\n`);
  assert.throws(() => verifyReleaseHygiene(root), /internal documentation reference/);
  fs.writeFileSync(file, `const path = '${homePath}';\n`);
  assert.throws(() => verifyReleaseHygiene(root), /developer home path/);
  fs.writeFileSync(file, 'const endpoint = "";\n');
  fs.writeFileSync(path.join(app, 'settings.js.map'), `{"sourcesContent":["${internalDocs}/typing.md"]}\n`);
  assert.throws(() => verifyReleaseHygiene(root), /internal documentation reference/);
});

test('a publishable package requires a matching public-source marker', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-public-marker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => verifyPublicSourceMarker(root, '0.3.0-rc.2.6'), /exported public source/);
  fs.writeFileSync(path.join(root, '.inumio-public-source.json'), '{"formatVersion":1,"version":"0.3.0-rc.2.6"}\n');
  assert.doesNotThrow(() => verifyPublicSourceMarker(root, '0.3.0-rc.2.6'));
  assert.throws(() => verifyPublicSourceMarker(root, '0.3.0-rc.2.7'), /does not match/);
});
