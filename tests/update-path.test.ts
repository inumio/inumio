import assert from 'node:assert/strict';
import test from 'node:test';
import { planUpgradePath, type PathRelease } from '../src/updater/path.js';
import {
  UPDATE_PACKAGE_FORMAT,
  checkedUpgradePath,
  type UpdateAttempt,
  type UpdateRelease,
} from '../src/shared/updater.js';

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

test('a checked result without a recorded path falls back only to a direct source', () => {
  const releaseBase = {
    version: '0.5.0',
    channel: 'stable',
    releaseId: 'release-0.5.0',
    publishedAt: '2026-12-29T00:00:00.000Z',
    package: {
      format: UPDATE_PACKAGE_FORMAT,
      url: 'https://example.com/inumio-0.5.0.tar.gz',
      size: 1,
      sha256: 'a'.repeat(64),
    },
  } satisfies UpdateRelease;
  const release = (directFrom?: string[]): UpdateRelease => ({
    ...releaseBase,
    ...(directFrom === undefined ? {} : { directFrom }),
  });
  const attempt = (checked: UpdateRelease, extra: Partial<UpdateAttempt> = {}): UpdateAttempt => ({
    at: '2026-12-29T00:00:00.000Z',
    currentVersion: '0.4.0',
    outcome: 'available',
    release: checked,
    ...extra,
  });

  const direct = release(['0.4.0']);
  assert.deepEqual(checkedUpgradePath(attempt(release(), { path: [direct] }), '0.4.0'), [direct]);
  assert.deepEqual(checkedUpgradePath(attempt(release()), '0.4.0'), [release()]);
  assert.deepEqual(checkedUpgradePath(attempt(direct), '0.4.0'), [direct]);
  assert.equal(checkedUpgradePath(attempt(release(['0.3.0'])), '0.4.0'), undefined);
  assert.equal(checkedUpgradePath(attempt(release()), '0.3.0'), undefined);
});
