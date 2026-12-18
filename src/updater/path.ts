import { compareSemver } from '../server/version.js';

export interface PathRelease {
  version: string;
  releaseId: string;
  channel: string;
  directFrom: string[];
}

export interface PathStep {
  fromVersion: string;
  release: PathRelease;
}

export interface UpgradePath {
  fromVersion: string;
  targetVersion: string;
  steps: PathStep[];
}

/**
 * Find a shortest chain of direct upgrade edges from the installed version to the target.
 * Every step names a version that appears in the next release's signed upgrade.directFrom.
 * This is an offline planning helper; the updater still installs one direct edge at a time.
 */
export function planUpgradePath(
  releases: PathRelease[],
  currentVersion: string,
  targetVersion: string,
  channel?: string,
): UpgradePath | undefined {
  const byVersion = new Map<string, PathRelease>();
  for (const release of releases) {
    if (byVersion.has(release.version)) {
      throw new Error(`more than one release declares version ${release.version}`);
    }
    byVersion.set(release.version, release);
  }
  const target = byVersion.get(targetVersion);
  if (!target) return undefined;
  if (channel !== undefined && target.channel !== channel) {
    throw new Error('the target release is not in the selected channel');
  }
  const allowedChannel = channel ?? target.channel;
  if (currentVersion === targetVersion) {
    return { fromVersion: currentVersion, targetVersion, steps: [] };
  }
  if (compareSemver(targetVersion, currentVersion) <= 0) return undefined;

  const previous = new Map<string, PathStep>();
  const visited = new Set<string>([currentVersion]);
  const queue: string[] = [currentVersion];
  for (let index = 0; index < queue.length; index += 1) {
    const fromVersion = queue[index]!;
    for (const release of releases) {
      if (
        release.channel !== allowedChannel ||
        visited.has(release.version) ||
        !release.directFrom.includes(fromVersion) ||
        compareSemver(release.version, fromVersion) <= 0
      ) {
        continue;
      }
      visited.add(release.version);
      previous.set(release.version, { fromVersion, release });
      if (release.version === targetVersion) {
        const steps: PathStep[] = [];
        let cursor = targetVersion;
        while (cursor !== currentVersion) {
          const step = previous.get(cursor);
          if (!step) return undefined;
          steps.push(step);
          cursor = step.fromVersion;
        }
        steps.reverse();
        return { fromVersion: currentVersion, targetVersion, steps };
      }
      queue.push(release.version);
    }
  }
  return undefined;
}
