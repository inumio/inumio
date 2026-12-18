import crypto from 'node:crypto';

/**
 * Recovery codes are the only self-service fallback when a password is forgotten:
 * Inumio has no verified email or phone to send a reset link to. Each code is 80 bits
 * from an unambiguous base-32 alphabet, formatted in four groups of four. The server
 * stores only a SHA-256 hash; the plaintext is shown once, at generation time.
 */

export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const GROUP_LENGTH = 4;
const GROUPS = 4;

function randomCharacter(): string {
  // randomInt is rejection-sampled, so a 32-character alphabet has no modulo bias.
  return ALPHABET[crypto.randomInt(0, ALPHABET.length)] ?? '2';
}

export function generateRecoveryCode(): string {
  const groups: string[] = [];
  for (let group = 0; group < GROUPS; group += 1) {
    let chunk = '';
    for (let index = 0; index < GROUP_LENGTH; index += 1) chunk += randomCharacter();
    groups.push(chunk);
  }
  return groups.join('-');
}

/** Accept "abcd efgh", lower case, or a pasted form; return the canonical A-Z0-9 value. */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(code: string): string {
  return crypto.createHash('sha256').update(normalizeRecoveryCode(code), 'utf8').digest('hex');
}

export function generateRecoveryCodeSet(count = RECOVERY_CODE_COUNT): {
  codes: string[];
  hashes: string[];
} {
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < count) {
    const code = generateRecoveryCode();
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  return { codes, hashes: codes.map(hashRecoveryCode) };
}
