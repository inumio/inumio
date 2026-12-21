import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { planPreparedRelease } from '../src/updater/prepare.js';
import type { ReleaseManifest } from '../src/updater/release.js';

function manifest(arch: 'x64' | 'arm64'): ReleaseManifest {
  return {
    version: '0.4.0',
    channel: 'stable',
    upgrade: { directFrom: ['0.3.1'] },
    platform: { os: 'linux', arch },
  } as ReleaseManifest;
}

function plan(arch: 'x64' | 'arm64') {
  return planPreparedRelease({
    manifest: manifest(arch),
    directory: '/nonexistent',
    currentVersion: '0.3.1',
    currentChannel: 'stable',
    databasePath: path.join(os.tmpdir(), 'inumio-gate-missing.sqlite'),
  });
}

const hostArch = process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')
  ? process.arch as 'x64' | 'arm64'
  : undefined;

test('the platform gate names the package and host architectures on a mismatch', () => {
  if (!hostArch) return;
  const other = hostArch === 'x64' ? 'arm64' : 'x64';
  const otherLabel = other === 'x64' ? 'x86_64' : 'aarch64';
  const hostLabel = hostArch === 'x64' ? 'x86_64' : 'aarch64';
  const blockers = plan(other).blockers;
  assert.ok(
    blockers.some(
      (line) =>
        line.includes(`built for Linux ${otherLabel}`) && line.includes(`this host is Linux ${hostLabel}`),
    ),
    blockers.join('\n'),
  );
});

test('a package built for the host architecture clears the platform gate', () => {
  if (!hostArch) return;
  const blockers = plan(hostArch).blockers;
  assert.equal(blockers.some((line) => line.includes('built for Linux')), false);
  assert.equal(blockers.some((line) => line.includes('only be installed on Linux')), false);
});
