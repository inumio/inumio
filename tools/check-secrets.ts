import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../src/server/config.js';

/**
 * Fail if a live secret from state/ai.env appears in any git-tracked file, or if a
 * tracked file contains a recognizable key literal. Values are never printed.
 *
 * A clean checkout without state/ai.env skips the value scan; the pattern scan still
 * runs so a pasted key cannot land in the repo.
 */

function secretValues(): Array<{ name: string; value: string }> {
  const file = process.env.INUMIO_AI_ENV ?? path.join(repoRoot, 'state', 'ai.env');
  if (!fs.existsSync(file)) return [];
  const found: Array<{ name: string; value: string }> = [];
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const name = match[1] ?? '';
    let value = match[2] ?? '';
    if (value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1);
    }
    if (value.length >= 12 && !/^https?:\/\//i.test(value)) found.push({ name, value });
  }
  return found;
}

function trackedFiles(): string[] {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function main(): void {
  const values = secretValues();
  const files = trackedFiles();
  const problems: string[] = [];
  const patterns: Array<{ name: string; regex: RegExp }> = [
    { name: 'Tavily key literal', regex: /tvly-[A-Za-z0-9_-]{12,}/ },
    { name: 'Engine key assignment', regex: /AI_ENGINE_KEY\s*=\s*[^\s'"`]{12,}/ },
    { name: 'MCP token assignment', regex: /AI_MCP_TOKEN\s*=\s*[^\s'"`]{12,}/ },
  ];
  for (const file of files) {
    const full = path.join(repoRoot, file);
    let text: string;
    try {
      if (fs.statSync(full).size > 2 * 1024 * 1024) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue; // binary
    for (const secret of values) {
      if (text.includes(secret.value)) problems.push(`${secret.name} value in ${file}`);
    }
    for (const pattern of patterns) {
      if (pattern.regex.test(text)) problems.push(`${pattern.name} in ${file}`);
    }
  }
  if (problems.length > 0) {
    console.error('secret check failed:');
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`secret check: ${files.length} tracked files clean${values.length ? ` (${values.length} live values scanned)` : ' (no state/ai.env; pattern scan only)'}`);
}

main();
