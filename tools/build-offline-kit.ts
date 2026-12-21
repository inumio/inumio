import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  UPDATE_CHANNEL_PATTERN,
  type UpdateTrustedKey,
} from '../src/shared/updater.js';
import { planUpgradePath } from '../src/updater/path.js';
import { extractReleasePackage } from '../src/updater/archive.js';
import { signUpdateEnvelope, verifyUpdateEnvelope } from '../src/updater/signing.js';
import { readUpdateTrust } from '../src/updater/trust.js';
import { feedTrustKey, readFeedSigningKey } from './lib/release-key.js';

interface Args {
  feedKey?: string;
  releaseTrust?: string;
  current?: string;
  target?: string;
  channel: string;
  output?: string;
  createdAt?: Date;
  releases: string[];
  help: boolean;
}

function usage(): string {
  return `Build a signed offline kit for a chosen multi-release upgrade path.

Usage:
  npm run kit:build -- --feed-key <feed-key.json> --release-trust <trust.json> \\
    --current <version> --target <version> --output <directory> \\
    --release <package.tar.gz>... [--channel stable] [--created-at <iso>]

Every package is extracted and verified against the release trust. The signed
inumio-offline-kit.json records only the resolved direct chain and outer package identity.
An operator uploads the packages in order through the normal browser control; the kit
itself does not bypass package, release or current-target verification.`;
}

function parse(argv: string[]): Args {
  const args: Args = { channel: 'stable', releases: [], help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg === '--release') {
      const archive = argv[index + 1];
      if (!archive || archive.startsWith('--')) throw new Error('--release needs an archive');
      args.releases.push(path.resolve(archive));
      index += 1;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    index += 1;
    if (arg === '--feed-key') args.feedKey = path.resolve(value);
    else if (arg === '--release-trust') args.releaseTrust = path.resolve(value);
    else if (arg === '--current') args.current = value;
    else if (arg === '--target') args.target = value;
    else if (arg === '--channel') args.channel = value;
    else if (arg === '--output') args.output = path.resolve(value);
    else if (arg === '--created-at') {
      const created = new Date(value);
      if (!Number.isFinite(created.getTime())) throw new Error('--created-at is not a timestamp');
      args.createdAt = created;
    } else throw new Error(`unknown option: ${arg}`);
  }
  return args;
}

interface VerifiedPackage {
  archive: string;
  version: string;
  releaseId: string;
  channel: string;
  directFrom: string[];
  bytes: number;
  sha256: string;
  arch: string;
  notes?: string;
}

async function verifyPackage(archive: string, releaseKeys: UpdateTrustedKey[]): Promise<VerifiedPackage> {
  const stats = fs.lstatSync(archive);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`package is not a regular archive: ${archive}`);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-kit-package-'));
  try {
    const extracted = await extractReleasePackage(archive, workspace, {
      trustedKeys: releaseKeys,
      now: new Date(),
    });
    return {
      archive,
      version: extracted.manifest.version,
      releaseId: extracted.manifest.releaseId,
      channel: extracted.manifest.channel,
      directFrom: [...extracted.manifest.upgrade.directFrom],
      arch: extracted.manifest.platform.arch,
      bytes: stats.size,
      sha256: extracted.archiveSha256,
      ...(extracted.manifest.notes === undefined ? {} : { notes: extracted.manifest.notes }),
    };
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

function copyPackage(source: string, destination: string): string {
  const bytes = fs.readFileSync(source);
  fs.writeFileSync(destination, bytes, { mode: 0o644 });
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (!args.feedKey) throw new Error('--feed-key is required');
  if (!args.releaseTrust) throw new Error('--release-trust is required');
  if (!args.current) throw new Error('--current is required');
  if (!args.target) throw new Error('--target is required');
  if (!args.output) throw new Error('--output is required');
  if (!UPDATE_CHANNEL_PATTERN.test(args.channel)) throw new Error('--channel is not a valid updater channel');
  if (args.releases.length === 0) throw new Error('at least one --release package is required');
  if (fs.existsSync(args.output)) throw new Error('the kit output directory already exists');
  const feedSigningKey = readFeedSigningKey(args.feedKey);
  const feedKey = feedTrustKey(feedSigningKey);
  const releaseKeys = readUpdateTrust(args.releaseTrust);
  if (!releaseKeys.some((key) => key.role === 'release' && !key.revoked)) {
    throw new Error('the release trust file has no active release key');
  }
  const packages = [];
  for (const archive of args.releases) packages.push(await verifyPackage(archive, releaseKeys));
  const versions = new Set(packages.map((item) => item.version));
  if (versions.size !== packages.length) throw new Error('two packages declare the same version');
  const arches = new Set(packages.map((item) => item.arch));
  if (arches.size !== 1) {
    throw new Error('a kit mixes packages for different CPU architectures; build one kit per platform');
  }
  const plan = planUpgradePath(
    packages.map((item) => ({
      version: item.version,
      releaseId: item.releaseId,
      channel: item.channel,
      directFrom: item.directFrom,
    })),
    args.current,
    args.target,
    args.channel,
  );
  if (!plan || plan.steps.length === 0) {
    throw new Error(`no signed direct-upgrade path from ${args.current} to ${args.target}`);
  }
  const byVersion = new Map(packages.map((item) => [item.version, item]));
  const selected = plan.steps.map((step) => byVersion.get(step.release.version)!);
  const createdAt = args.createdAt ?? new Date();
  const staging = fs.mkdtempSync(path.join(path.dirname(args.output), '.inumio-kit-'));
  fs.chmodSync(staging, 0o700);
  let succeeded = false;
  try {
    fs.mkdirSync(path.join(staging, 'packages'), { mode: 0o755 });
    const steps: Array<Record<string, unknown>> = [];
    for (const [index, item] of selected.entries()) {
      const file = `packages/${String(index + 1).padStart(2, '0')}-${item.version}.tar.gz`;
      const copiedSha = copyPackage(item.archive, path.join(staging, file));
      if (copiedSha !== item.sha256) throw new Error(`the copied package ${item.version} changed`);
      steps.push({
        version: item.version,
        releaseId: item.releaseId,
        channel: item.channel,
        directFrom: item.directFrom,
        file,
        size: item.bytes,
        sha256: item.sha256,
        ...(item.notes === undefined ? {} : { notes: item.notes }),
      });
    }
    const payload = {
      kind: 'inumio.offline-kit',
      formatVersion: 1,
      channel: args.channel,
      createdAt: createdAt.toISOString(),
      currentVersion: args.current,
      targetVersion: args.target,
      steps,
    };
    const envelope = signUpdateEnvelope(payload, [
      { keyId: feedSigningKey.keyId, privateKey: feedSigningKey.privateKey },
    ]);
    const verified = verifyUpdateEnvelope<typeof payload>(envelope, {
      kind: 'inumio.offline-kit',
      role: 'feed',
      trustedKeys: [feedKey],
      now: createdAt,
    });
    if (verified.targetVersion !== args.target || verified.steps.length !== selected.length) {
      throw new Error('the kit manifest did not verify');
    }
    fs.writeFileSync(
      path.join(staging, 'inumio-offline-kit.json'),
      `${JSON.stringify(envelope, null, 2)}\n`,
      { mode: 0o644 },
    );
    fs.writeFileSync(
      path.join(staging, 'README.txt'),
      [
        'Inumio offline update kit',
        '',
        `From v${args.current} to v${args.target} (${args.channel})`,
        '',
        'Each package in packages/ is signed and was verified against the release trust when',
        'this kit was built. Upload them in the listed order through Admin -> Server ->',
        'Update Inumio. The updater still verifies each package, its release manifest and the',
        'current-target/direct-upgrade policy. Do not skip a step.',
        '',
        ...steps.map((step, index) => `${index + 1}. v${String(step.version)} (${String(step.file)})`),
        '',
        'inumio-offline-kit.json is signed by the feed key. Verify it with the installation',
        'trust before using the kit on another machine.',
        '',
      ].join('\n'),
      { mode: 0o644 },
    );
    fs.renameSync(staging, args.output);
    succeeded = true;
    console.log(`kit:      ${args.output}`);
    console.log(`from:     ${args.current}`);
    console.log(`target:   ${args.target}`);
    console.log(`steps:    ${selected.length}`);
    console.log(`key:      ${feedKey.keyId}`);
    for (const [index, step] of selected.entries()) {
      console.log(`  ${index + 1}. v${step.version} ${step.releaseId}`);
    }
  } finally {
    if (!succeeded) fs.rmSync(staging, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
