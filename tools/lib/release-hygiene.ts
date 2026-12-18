import fs from 'node:fs';
import path from 'node:path';

export interface ReleaseHygienePattern {
  label: string;
  test: RegExp;
}

/**
 * Checks that are safe to ship in the public release tool. They must never contain a
 * private deployment address, hostname or workspace name; a deployment-specific denylist
 * lives outside this public tree. These catch development/reference material that a
 * public release should not carry even after a source export.
 */
export const PUBLIC_RELEASE_PATTERNS: ReleaseHygienePattern[] = [
  {
    label: 'internal documentation reference',
    test: /\bdocs\/(?:design|evidence|spec)\b|\b(?:TASKS|MIGRATION|AGENTS)\.md\b/,
  },
  { label: 'developer home path', test: /\/home\/[A-Za-z0-9._-]+\// },
];

export function releaseTextFiles(stage: string): string[] {
  const files: string[] = [];
  const roots = ['dist', 'public', 'migrations', 'updates'];
  const rootFiles = [
    'README.md',
    'INSTALL.md',
    'install.sh',
    'network-prompt.sh',
    'package.json',
    'package-lock.json',
    'LICENSE',
    'NOTICE',
    'THIRD-PARTY-NOTICES.md',
  ];
  for (const file of rootFiles) {
    const full = path.join(stage, file);
    if (fs.existsSync(full) && fs.lstatSync(full).isFile()) files.push(full);
  }
  const extensions = new Set(['.js', '.mjs', '.json', '.html', '.css', '.sql', '.md', '.txt', '.sh', '.map']);
  const walk = (directory: string): void => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) files.push(full);
    }
  };
  for (const root of roots) walk(path.join(stage, root));
  return files;
}

/**
 * Scan the staged archive with the given policy; the public package build uses the
 * public-safe default. A match fails the build.
 */
export function verifyReleaseHygiene(
  stage: string,
  patterns: ReleaseHygienePattern[] = PUBLIC_RELEASE_PATTERNS,
): void {
  for (const file of releaseTextFiles(stage)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      if (pattern.test.test(content)) {
        throw new Error(`release contains ${pattern.label}: ${path.relative(stage, file)}`);
      }
    }
  }
}
