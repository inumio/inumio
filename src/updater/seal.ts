import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { KeyObject } from 'node:crypto';
import { readPackageVersion } from '../server/version.js';
import {
  collectReleaseFiles,
  loadReleaseTree,
  parseReleaseManifest,
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_FORMAT,
  RELEASE_MANIFEST_KIND,
  ReleaseError,
  verifyReleaseManifestDocument,
  type ReleaseContentEntry,
  type ReleaseManifest,
  type ReleaseMigration,
  type ReleaseArch,
} from './release.js';
import { keyIdForPublicKey, signUpdateEnvelope } from './signing.js';

export interface ReleaseSigner {
  keyId: string;
  privateKey: KeyObject;
}

export interface SealReleaseOptions {
  releaseId: string;
  channel: string;
  runtimeNode?: string;
  publishedAt?: Date;
  sourceCommit?: string;
  upgradeDirectFrom?: string[];
  uploadsMayChange?: boolean;
  configurationMayChange?: boolean;
  notes?: string;
  signer: ReleaseSigner;
}

export interface SealedRelease {
  manifest: ReleaseManifest;
  manifestSha256: string;
}

export class ReleaseSealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseSealError';
  }
}

function exists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function readBuildInfo(root: string): Record<string, unknown> | undefined {
  const file = path.join(root, 'BUILD-INFO.json');
  if (!exists(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ReleaseSealError('BUILD-INFO.json is not valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ReleaseSealError('BUILD-INFO.json is not an object');
  }
  return raw as Record<string, unknown>;
}

function migrationsFromFiles(files: ReleaseContentEntry[]): {
  migrations: ReleaseMigration[];
  schemaVersion: number;
} {
  const migrations: ReleaseMigration[] = [];
  for (const entry of files) {
    if (entry.type !== 'file' || !entry.path.startsWith('migrations/')) continue;
    const file = entry.path.slice('migrations/'.length);
    const match = /^(\d+)_(.+)\.sql$/.exec(file);
    if (!match) continue;
    migrations.push({ version: Number(match[1]), file, sha256: entry.sha256 });
  }
  migrations.sort((left, right) => left.version - right.version);
  if (migrations.length === 0) throw new ReleaseSealError('the release tree has no migrations');
  for (let index = 1; index < migrations.length; index += 1) {
    if (migrations[index]!.version === migrations[index - 1]!.version) {
      throw new ReleaseSealError('the release tree has duplicate migration versions');
    }
  }
  return { migrations, schemaVersion: migrations[migrations.length - 1]!.version };
}

function deriveSigner(signer: ReleaseSigner): { keyId: string; publicKey: string; privateKey: KeyObject } {
  if (!signer || typeof signer !== 'object') throw new ReleaseSealError('a release signing key is required');
  if (typeof signer.keyId !== 'string' || signer.keyId.length === 0) {
    throw new ReleaseSealError('the signing key has no key id');
  }
  let publicKey: KeyObject;
  try {
    publicKey = crypto.createPublicKey(signer.privateKey);
  } catch {
    throw new ReleaseSealError('the release signing key is not a usable private key');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new ReleaseSealError('the release signing key must be Ed25519');
  }
  if (keyIdForPublicKey(publicKey) !== signer.keyId) {
    throw new ReleaseSealError('the signing key id does not match its public key');
  }
  return {
    keyId: signer.keyId,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: signer.privateKey,
  };
}

/**
 * Seal an already staged release tree. This is an offline release-authoring operation,
 * not part of application boot. The manifest is written only after it validates and
 * its signature verifies with the public half of the supplied key; the full tree is
 * then verified once more with that key as the sole trust anchor.
 */
export function sealReleaseTree(root: string, options: SealReleaseOptions): SealedRelease {
  const base = path.resolve(root);
  const manifestPath = path.join(base, RELEASE_MANIFEST_FILE);
  if (exists(manifestPath)) {
    throw new ReleaseSealError('the release tree already has a signed manifest');
  }
  let packageValue: { name: string; version: string };
  try {
    packageValue = readPackageVersion(base);
  } catch (error) {
    throw new ReleaseSealError(error instanceof Error ? error.message : String(error));
  }
  if (packageValue.name !== 'inumio') {
    throw new ReleaseSealError(`the package name is ${packageValue.name}, expected inumio`);
  }
  const buildInfo = readBuildInfo(base);
  if (buildInfo) {
    if (buildInfo.name !== undefined && buildInfo.name !== packageValue.name) {
      throw new ReleaseSealError('BUILD-INFO.json names a different package');
    }
    if (buildInfo.version !== undefined && buildInfo.version !== packageValue.version) {
      throw new ReleaseSealError('BUILD-INFO.json names a different version');
    }
  }
  // The sealed manifest's platform comes from the build target. A tree without
  // BUILD-INFO.json keeps the historical x64 identity; a tree with one must name a
  // supported target so an arm64 tree can never be sealed as x64 by omission.
  let arch: ReleaseArch = 'x64';
  if (buildInfo) {
    if (buildInfo.target === 'linux-arm64') arch = 'arm64';
    else if (buildInfo.target !== 'linux-x64') {
      throw new ReleaseSealError(
        'BUILD-INFO.json must declare a supported target (linux-x64 or linux-arm64)',
      );
    }
  }
  let runtimeNode = options.runtimeNode?.replace(/^v/, '');
  if (buildInfo && typeof buildInfo.nodeVersion === 'string') {
    const buildNode = buildInfo.nodeVersion.replace(/^v/, '');
    if (runtimeNode !== undefined && runtimeNode !== buildNode) {
      throw new ReleaseSealError('the runtime Node version disagrees with BUILD-INFO.json');
    }
    runtimeNode = buildNode;
  }
  if (!runtimeNode) {
    throw new ReleaseSealError('the bundled Node runtime version is required');
  }
  let sourceCommit = options.sourceCommit;
  if (buildInfo && typeof buildInfo.commit === 'string') {
    if (sourceCommit !== undefined && sourceCommit !== buildInfo.commit) {
      throw new ReleaseSealError('the source commit disagrees with BUILD-INFO.json');
    }
    sourceCommit = buildInfo.commit;
  }
  const files = collectReleaseFiles(base);
  if (!files.some((entry) => entry.path === 'runtime/node' && entry.type === 'file')) {
    throw new ReleaseSealError('the release tree has no bundled runtime/node');
  }
  const migrations = migrationsFromFiles(files);
  const signer = deriveSigner(options.signer);
  const publishedAt = (options.publishedAt ?? new Date()).toISOString();
  const payload: ReleaseManifest = {
    kind: RELEASE_MANIFEST_KIND,
    formatVersion: RELEASE_MANIFEST_FORMAT,
    product: 'inumio',
    releaseId: options.releaseId,
    version: packageValue.version,
    channel: options.channel,
    publishedAt,
    ...(sourceCommit === undefined ? {} : { sourceCommit }),
    platform: { os: 'linux', arch },
    runtime: { node: runtimeNode },
    schemaVersion: migrations.schemaVersion,
    migrations: migrations.migrations,
    files,
    upgrade: { directFrom: [...(options.upgradeDirectFrom ?? [])] },
    data: {
      uploadsMayChange: options.uploadsMayChange ?? false,
      configurationMayChange: options.configurationMayChange ?? false,
    },
    ...(options.notes === undefined ? {} : { notes: options.notes }),
  };
  const manifest = parseReleaseManifest(payload);
  const envelope = signUpdateEnvelope(manifest, [
    { keyId: signer.keyId, privateKey: signer.privateKey },
  ]);
  try {
    verifyReleaseManifestDocument(envelope, {
      trustedKeys: [{ keyId: signer.keyId, role: 'release', publicKey: signer.publicKey }],
    });
  } catch (error) {
    if (error instanceof ReleaseError) throw new ReleaseSealError(error.message);
    throw error;
  }
  const bytes = Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
  const temporary = path.join(
    base,
    `.${RELEASE_MANIFEST_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o644);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, manifestPath);
    loadReleaseTree(base, {
      trustedKeys: [{ keyId: signer.keyId, role: 'release', publicKey: signer.publicKey }],
    });
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try {
      fs.rmSync(temporary, { force: true });
      fs.rmSync(manifestPath, { force: true });
    } catch {
      // Leave the explicit error below as the useful result.
    }
    if (error instanceof ReleaseError) throw new ReleaseSealError(error.message);
    throw error;
  }
  return {
    manifest,
    manifestSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}
