import assert from 'node:assert/strict';
import test from 'node:test';
import { planUpgradePath, type PathRelease } from '../src/updater/path.js';

function chain(last: number): PathRelease[] {
  const releases: PathRelease[] = [];
  for (let minor = 3; minor <= last; minor += 1) {
    releases.push({
      version: `0.${minor}.0`,
      releaseId: `release-0.${minor}.0`,
      channel: 'stable',
      directFrom: minor === 3 ? [] : [`0.${minor - 1}.0`],
    });
  }
  return releases;
}

test('a thirteen-release bridge chain resolves to thirteen ordered direct steps', () => {
  const path = planUpgradePath(chain(16), '0.3.0', '0.16.0');
  assert.ok(path);
  assert.equal(path.steps.length, 13);
  assert.deepEqual(
    path.steps.map((step) => [step.fromVersion, step.release.version]),
    Array.from({ length: 13 }, (_, index) => [`0.${index + 3}.0`, `0.${index + 4}.0`]),
  );
});

test('a target that declares the installed version is a one-step path', () => {
  const path = planUpgradePath(
    [
      { version: '0.3.0', releaseId: 'release-a', channel: 'stable', directFrom: [] },
      { version: '0.16.0', releaseId: 'release-b', channel: 'stable', directFrom: ['0.3.0'] },
    ],
    '0.3.0',
    '0.16.0',
  );
  assert.ok(path);
  assert.equal(path.steps.length, 1);
  assert.equal(path.steps[0]?.release.releaseId, 'release-b');
});

test('missing edges, duplicate versions and channel mismatches are refused', () => {
  const releases = chain(6);
  assert.throws(() => planUpgradePath(releases, '0.3.0', '0.6.0', 'beta'), /selected channel/);
  assert.equal(planUpgradePath(releases, '0.3.0', '0.9.0'), undefined);
  assert.deepEqual(planUpgradePath(releases, '0.6.0', '0.6.0'), {
    fromVersion: '0.6.0',
    targetVersion: '0.6.0',
    steps: [],
  });
  assert.throws(
    () =>
      planUpgradePath(
        [...releases, { version: '0.6.0', releaseId: 'duplicate', channel: 'stable', directFrom: [] }],
        '0.3.0',
        '0.6.0',
      ),
    /more than one release/,
  );
  assert.throws(
    () =>
      planUpgradePath(
        [{ version: '0.6.0', releaseId: 'release-b', channel: 'beta', directFrom: ['0.3.0'] }],
        '0.3.0',
        '0.6.0',
        'stable',
      ),
    /selected channel/,
  );
});
