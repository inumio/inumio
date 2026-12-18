import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateTrustedKey } from '../../src/shared/updater.js';
import { sealReleaseTree, type SealedRelease } from '../../src/updater/seal.js';
import { releaseTrustKey, type ReleaseSigningKey } from './release-key.js';

export interface BuiltReleaseSigningOptions {
  signer: ReleaseSigningKey;
  releaseId: string;
  channel: string;
  directFrom: string[];
  uploadsMayChange?: boolean;
  configurationMayChange?: boolean;
  notes?: string;
  publishedAt?: Date;
  trustOut?: string;
}

export interface SignedPackageResult {
  sealed: SealedRelease;
  trust: UpdateTrustedKey;
  trustOut?: string;
}

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

/**
 * Write the outer package checksum list before sealing. The signed manifest is added
 * afterwards and lists this checksum file; the checksum list does not need to list the
 * manifest, because the manifest is authenticated by its own signature and the updater
 * verifies it separately.
 */
export function writePackageChecksums(stage: string): void {
  const files = walk(stage)
    .map((file) => path.relative(stage, file).split(path.sep).join('/'))
    .filter((file) => file !== 'SHA256SUMS')
    .sort();
  const lines = files.map((file) => {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(stage, file))).digest('hex');
    return `${digest}  ${file}`;
  });
  fs.writeFileSync(path.join(stage, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

/** Seal an already-checksummed release stage and optionally emit its public trust file. */
export function sealBuiltRelease(
  stage: string,
  options: BuiltReleaseSigningOptions,
): SignedPackageResult {
  const sealed = sealReleaseTree(stage, {
    releaseId: options.releaseId,
    channel: options.channel,
    signer: { keyId: options.signer.keyId, privateKey: options.signer.privateKey },
    upgradeDirectFrom: options.directFrom,
    uploadsMayChange: options.uploadsMayChange ?? false,
    configurationMayChange: options.configurationMayChange ?? false,
    ...(options.notes === undefined ? {} : { notes: options.notes }),
    ...(options.publishedAt === undefined ? {} : { publishedAt: options.publishedAt }),
  });
  const trust = releaseTrustKey(options.signer);
  let trustOut = options.trustOut;
  if (trustOut) {
    trustOut = path.resolve(trustOut);
    const parent = fs.lstatSync(path.dirname(trustOut));
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new Error('the trust output directory is not a directory');
    }
    fs.writeFileSync(
      trustOut,
      `${JSON.stringify({ formatVersion: 1, keys: [trust] }, null, 2)}\n`,
      { mode: 0o644 },
    );
    fs.chmodSync(trustOut, 0o644);
  }
  return { sealed, trust, ...(trustOut ? { trustOut } : {}) };
}
