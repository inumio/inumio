import fs from 'node:fs';
import path from 'node:path';

/**
 * SemVer 2.0.0 (https://semver.org). `v` prefixes, leading zeroes in numeric
 * identifiers and four-part versions are deliberately rejected: package.json is the
 * machine-readable source, so it must be canonical.
 */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export interface PackageVersion {
  name: string;
  version: string;
}

export function isSemver(value: string): boolean {
  return SEMVER.test(value);
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(value: string): ParsedSemver {
  const match = SEMVER.exec(value);
  if (!match) throw new Error(`${JSON.stringify(value)} is not SemVer`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * SemVer 2.0.0 precedence. Build metadata is deliberately ignored, as the standard
 * specifies. A pre-release sorts before the corresponding release.
 */
export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const partA = a.prerelease[index];
    const partB = b.prerelease[index];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;
    if (partA === partB) continue;
    const numericA = /^\d+$/.test(partA);
    const numericB = /^\d+$/.test(partB);
    if (numericA && numericB) return Number(partA) < Number(partB) ? -1 : 1;
    if (numericA) return -1;
    if (numericB) return 1;
    return partA < partB ? -1 : 1;
  }
  return 0;
}

/**
 * Read the one source of truth. The server does this at boot; the browser only ever
 * sees the value through `/api/health` (the sign-in page and the admin panel).
 */
export function readPackageVersion(root: string): PackageVersion {
  const file = path.join(root, 'package.json');
  let parsed: { name?: unknown; version?: unknown };
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      name?: unknown;
      version?: unknown;
    };
  } catch (error) {
    throw new Error(`cannot read package.json at ${file}: ${String(error)}`);
  }
  if (typeof parsed.name !== 'string' || parsed.name.trim() === '') {
    throw new Error(`package.json at ${file} must declare a name`);
  }
  if (typeof parsed.version !== 'string' || !isSemver(parsed.version)) {
    throw new Error(
      `package.json at ${file} has version ${JSON.stringify(parsed.version)}; it must be SemVer (for example 0.1.0)`,
    );
  }
  return { name: parsed.name, version: parsed.version };
}
