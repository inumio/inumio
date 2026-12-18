/**
 * Seal a staged release tree with an offline release key:
 *
 *   npm run release:seal -- --root <staged tree> --key <key.json> \
 *     --release-id <id> --channel stable --from <older version>
 *
 * The key file is { formatVersion: 1, role: "release", keyId, privateKey: "<base64url PKCS8 DER>" } and
 * must be owner-only. This does not create an archive or upload anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sealReleaseTree } from '../src/updater/seal.js';
import { readReleaseSigningKey } from './lib/release-key.js';

function parse(argv: string[]): {
  root: string;
  key: string;
  releaseId: string;
  channel: string;
  from: string[];
  uploadsMayChange: boolean;
  configurationMayChange: boolean;
  nodeVersion?: string;
  sourceCommit?: string;
  publishedAt?: Date;
  notes?: string;
} {
  let root: string | undefined;
  let key: string | undefined;
  let releaseId: string | undefined;
  let channel = 'stable';
  let nodeVersion: string | undefined;
  let sourceCommit: string | undefined;
  let publishedAt: Date | undefined;
  let notes: string | undefined;
  let uploadsMayChange = false;
  let configurationMayChange = false;
  const from: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    const value = (): string => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === '--help') {
      console.log(
        'Usage: npm run release:seal -- --root <dir> --key <key.json> --release-id <id> [--channel stable] [--from <version>]... [--uploads-may-change] [--configuration-may-change] [--node-version <version>] [--source-commit <hash>] [--published-at <iso>] [--notes <file>]',
      );
      process.exit(0);
    }
    if (arg === '--root') root = path.resolve(value());
    else if (arg === '--key') key = path.resolve(value());
    else if (arg === '--release-id') releaseId = value();
    else if (arg === '--channel') channel = value();
    else if (arg === '--from') from.push(value());
    else if (arg === '--uploads-may-change') uploadsMayChange = true;
    else if (arg === '--configuration-may-change') configurationMayChange = true;
    else if (arg === '--node-version') nodeVersion = value();
    else if (arg === '--source-commit') sourceCommit = value();
    else if (arg === '--published-at') {
      publishedAt = new Date(value());
      if (!Number.isFinite(publishedAt.getTime())) throw new Error('--published-at is not a timestamp');
    } else if (arg === '--notes') notes = fs.readFileSync(path.resolve(value()), 'utf8');
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!root) throw new Error('--root is required');
  if (!key) throw new Error('--key is required');
  if (!releaseId) throw new Error('--release-id is required');
  return {
    root,
    key,
    releaseId,
    channel,
    from,
    uploadsMayChange,
    configurationMayChange,
    ...(nodeVersion ? { nodeVersion } : {}),
    ...(sourceCommit ? { sourceCommit } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

function main(): void {
  const parsed = parse(process.argv.slice(2));
  const signer = readReleaseSigningKey(parsed.key);
  const sealed = sealReleaseTree(parsed.root, {
    releaseId: parsed.releaseId,
    channel: parsed.channel,
    signer,
    upgradeDirectFrom: parsed.from,
    uploadsMayChange: parsed.uploadsMayChange,
    configurationMayChange: parsed.configurationMayChange,
    ...(parsed.nodeVersion ? { runtimeNode: parsed.nodeVersion } : {}),
    ...(parsed.sourceCommit ? { sourceCommit: parsed.sourceCommit } : {}),
    ...(parsed.publishedAt ? { publishedAt: parsed.publishedAt } : {}),
    ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
  });
  console.log(`release:  ${sealed.manifest.version} (${sealed.manifest.releaseId})`);
  console.log(`manifest: ${sealed.manifestSha256}`);
  console.log(`files:    ${sealed.manifest.files.length}; migrations: ${sealed.manifest.migrations.length}`);
  console.log('The tree now contains a signed inumio-release.json; no archive was created.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
