import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  UPDATE_CHANNEL_PATTERN,
  UPDATE_FEED_FORMAT,
  UPDATE_FEED_KIND,
  UPDATE_PACKAGE_FORMAT,
  type UpdateFeed,
  type UpdateRelease,
  type UpdateTrustedKey,
} from '../src/shared/updater.js';
import { compareSemver } from '../src/server/version.js';
import { extractReleasePackage } from '../src/updater/archive.js';
import { parseUpdateFeed } from '../src/updater/feed.js';
import { signUpdateEnvelope, verifyUpdateEnvelope } from '../src/updater/signing.js';
import { readUpdateTrust } from '../src/updater/trust.js';
import { feedTrustKey, readFeedSigningKey } from './lib/release-key.js';

interface ReleaseInput {
  archive: string;
  url: string;
}

interface Args {
  feedKey?: string;
  releaseTrust?: string;
  sequence?: number;
  channel: string;
  target?: 'linux-x64' | 'linux-arm64';
  publishedAt?: Date;
  expiresAt?: Date;
  output?: string;
  trustOut?: string;
  allowLoopbackHttp: boolean;
  releases: ReleaseInput[];
  help: boolean;
}

function usage(): string {
  return `Build a signed updater channel feed from verified release packages.

Usage:
  npm run feed:build -- --feed-key <feed-key.json> --release-trust <trust.json> \\
    --sequence <n> (--release <package.tar.gz> <https-url>)... --output <feed.json> \\
    [--channel stable] [--target <linux-x64|linux-arm64>] [--published-at <iso>] [--expires-at <iso>] [--trust-out <trust.json>] \\
    [--allow-loopback-http]

Each package is extracted and verified against the release trust before its signed
manifest supplies version/releaseId/directFrom/notes. The package URL is pinned in the
feed with the outer archive size and SHA-256. The feed is signed only by the supplied
offline feed key; release private keys are never read or accepted here. All packages in
one feed must share one target architecture; --target pins the expected one explicitly.`;
}

function parse(argv: string[]): Args {
  const args: Args = { channel: 'stable', allowLoopbackHttp: false, releases: [], help: false };
  const date = (value: string, label: string): Date => {
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new Error(`${label} is not a timestamp`);
    return parsed;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg === '--allow-loopback-http') {
      args.allowLoopbackHttp = true;
      continue;
    }
    if (arg === '--release') {
      const archive = argv[index + 1];
      const url = argv[index + 2];
      if (!archive || !url || archive.startsWith('--') || url.startsWith('--')) {
        throw new Error('--release needs an archive and a URL');
      }
      args.releases.push({ archive: path.resolve(archive), url });
      index += 2;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    index += 1;
    if (arg === '--feed-key') args.feedKey = path.resolve(value);
    else if (arg === '--release-trust') args.releaseTrust = path.resolve(value);
    else if (arg === '--sequence') {
      const sequence = Number(value);
      if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('--sequence must be a non-negative integer');
      args.sequence = sequence;
    } else if (arg === '--channel') args.channel = value;
    else if (arg === '--target') {
      if (value !== 'linux-x64' && value !== 'linux-arm64') {
        throw new Error('--target must be linux-x64 or linux-arm64');
      }
      args.target = value;
    }
    else if (arg === '--published-at') args.publishedAt = date(value, '--published-at');
    else if (arg === '--expires-at') args.expiresAt = date(value, '--expires-at');
    else if (arg === '--output') args.output = path.resolve(value);
    else if (arg === '--trust-out') args.trustOut = path.resolve(value);
    else throw new Error(`unknown option: ${arg}`);
  }
  return args;
}

function packageUrl(raw: string, allowLoopbackHttp: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`package URL is invalid: ${raw}`);
  }
  if (raw.length > 2048) throw new Error('package URL is too long');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('package URL cannot contain credentials, a query or a fragment');
  }
  const loopback =
    url.hostname === '127.0.0.1' ||
    url.hostname === '::1' ||
    url.hostname === '[::1]' ||
    url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && allowLoopbackHttp)) {
    throw new Error('package URL must use HTTPS (loopback HTTP is development-only and explicit)');
  }
  return url.href;
}

function uniqueKeys(keys: UpdateTrustedKey[]): UpdateTrustedKey[] {
  const byId = new Map<string, UpdateTrustedKey>();
  for (const key of keys) byId.set(key.keyId, key);
  return [...byId.values()];
}

function writePublic(file: string, value: unknown): void {
  const target = path.resolve(file);
  const parent = path.dirname(target);
  if (!fs.lstatSync(parent).isDirectory()) throw new Error('the output directory is not a directory');
  const temporary = path.join(parent, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
    fs.chmodSync(temporary, 0o644);
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (!args.feedKey) throw new Error('--feed-key is required');
  if (!args.releaseTrust) throw new Error('--release-trust is required');
  if (args.sequence === undefined) throw new Error('--sequence is required');
  if (!args.output) throw new Error('--output is required');
  if (!UPDATE_CHANNEL_PATTERN.test(args.channel)) throw new Error('--channel is not a valid updater channel');
  if (args.releases.length === 0) throw new Error('at least one --release package is required');
  const publishedAt = args.publishedAt ?? new Date();
  const expiresAt = args.expiresAt ?? new Date(publishedAt.getTime() + 24 * 60 * 60 * 1000);
  if (expiresAt.getTime() <= publishedAt.getTime()) throw new Error('--expires-at must be after --published-at');

  const feedSigningKey = readFeedSigningKey(args.feedKey);
  const feedKey = feedTrustKey(feedSigningKey);
  const releaseKeys = readUpdateTrust(args.releaseTrust);
  if (!releaseKeys.some((key) => key.role === 'release' && !key.revoked)) {
    throw new Error('the release trust file has no active release key');
  }
  const releases: UpdateRelease[] = [];
  const seenVersions = new Set<string>();
  let feedArch: string | undefined;
  for (const input of args.releases) {
    const url = packageUrl(input.url, args.allowLoopbackHttp);
    const stats = fs.lstatSync(input.archive);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`package is not a regular archive: ${input.archive}`);
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-feed-build-'));
    try {
      const extracted = await extractReleasePackage(input.archive, workspace, {
        trustedKeys: releaseKeys,
        now: publishedAt,
      });
      const manifest = extracted.manifest;
      if (manifest.channel !== args.channel) {
        throw new Error(`package ${manifest.version} belongs to channel ${manifest.channel}`);
      }
      const expectedArch = args.target === undefined ? undefined : args.target === 'linux-arm64' ? 'arm64' : 'x64';
      if (expectedArch !== undefined && manifest.platform.arch !== expectedArch) {
        throw new Error(
          `package ${manifest.version} is built for ${manifest.platform.arch}, but this feed targets ${args.target}`,
        );
      }
      if (feedArch === undefined) feedArch = manifest.platform.arch;
      else if (manifest.platform.arch !== feedArch) {
        throw new Error(
          `this feed mixes ${feedArch} and ${manifest.platform.arch} packages; publish one feed per target`,
        );
      }
      if (seenVersions.has(manifest.version)) throw new Error(`package version ${manifest.version} appears more than once`);
      seenVersions.add(manifest.version);
      releases.push({
        version: manifest.version,
        channel: manifest.channel,
        releaseId: manifest.releaseId,
        publishedAt: manifest.publishedAt,
        ...(manifest.notes === undefined ? {} : { notes: manifest.notes }),
        directFrom: [...manifest.upgrade.directFrom],
        package: {
          format: UPDATE_PACKAGE_FORMAT,
          url,
          size: stats.size,
          sha256: extracted.archiveSha256,
        },
      });
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }
  releases.sort((left, right) => compareSemver(left.version, right.version));
  const payload: UpdateFeed = {
    kind: UPDATE_FEED_KIND,
    formatVersion: UPDATE_FEED_FORMAT,
    channel: args.channel,
    sequence: args.sequence,
    publishedAt: publishedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    releases,
  };
  const envelope = signUpdateEnvelope(payload, [
    { keyId: feedSigningKey.keyId, privateKey: feedSigningKey.privateKey },
  ]);
  const verified = verifyUpdateEnvelope<UpdateFeed>(envelope, {
    kind: UPDATE_FEED_KIND,
    role: 'feed',
    trustedKeys: [feedKey],
    now: publishedAt,
  });
  parseUpdateFeed(verified, { channel: args.channel, now: publishedAt });
  writePublic(args.output, envelope);
  if (args.trustOut) {
    writePublic(args.trustOut, {
      formatVersion: 1,
      keys: uniqueKeys([...releaseKeys, feedKey]),
    });
  }
  console.log(`feed:      ${args.output}`);
  console.log(`channel:   ${args.channel}`);
  console.log(`sequence:  ${args.sequence}`);
  console.log(`releases:  ${releases.length}`);
  console.log(`feed key:  ${feedKey.keyId}`);
  if (args.trustOut) console.log(`trust:     ${args.trustOut}`);
  for (const release of releases) {
    console.log(`  v${release.version} ${release.releaseId} ${release.directFrom?.length ?? 0} direct source(s)`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
