import path from 'node:path';
import { loadReleaseTree } from '../src/updater/release.js';
import { planUpgradePath, type PathRelease } from '../src/updater/path.js';
import { readUpdateTrust } from '../src/updater/trust.js';

interface Args {
  trust?: string;
  current?: string;
  target?: string;
  channel?: string;
  releases: string[];
  help: boolean;
}

function parse(argv: string[]): Args {
  const args: Args = { releases: [], help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      args.releases.push(path.resolve(arg));
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    index += 1;
    if (arg === '--trust') args.trust = path.resolve(value);
    else if (arg === '--current') args.current = value;
    else if (arg === '--target') args.target = value;
    else if (arg === '--channel') args.channel = value;
    else throw new Error(`unknown option: ${arg}`);
  }
  return args;
}

function main(): void {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: npm run release:path -- --trust <file> --current <version> --target <version> [--channel stable] <release-tree>...

Reads signed release trees and finds a shortest chain of direct upgrade edges from the
installed version to the target. Each step must appear in the next release's signed
upgrade.directFrom. The updater still installs one signed direct step at a time; this
command only plans the offline/feed bridge path and verifies the tree manifests.`);
    return;
  }
  if (!args.trust) throw new Error('--trust is required');
  if (!args.current) throw new Error('--current is required');
  if (!args.target) throw new Error('--target is required');
  if (args.releases.length === 0) throw new Error('at least one signed release tree is required');
  const trustedKeys = readUpdateTrust(args.trust);
  if (!trustedKeys.some((key) => key.role === 'release')) throw new Error('the trust file has no release key');
  const loaded: PathRelease[] = [];
  for (const tree of args.releases) {
    const release = loadReleaseTree(tree, { trustedKeys });
    loaded.push({
      version: release.manifest.version,
      releaseId: release.manifest.releaseId,
      channel: release.manifest.channel,
      directFrom: release.manifest.upgrade.directFrom,
    });
  }
  const plan = planUpgradePath(loaded, args.current, args.target, args.channel);
  if (!plan) throw new Error(`no signed direct-upgrade path from ${args.current} to ${args.target}`);
  console.log(`current: ${plan.fromVersion}`);
  console.log(`target:  ${plan.targetVersion}`);
  console.log(`steps:   ${plan.steps.length}`);
  for (const step of plan.steps) {
    console.log(`  v${step.fromVersion} -> v${step.release.version} (${step.release.releaseId})`);
  }
  if (plan.steps.length > 0) {
    console.log('Apply these signed releases in order through the updater; each step keeps its own safety snapshot.');
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
