/**
 * Password policy shared by the server and the browser. There is no external identity
 * provider in Inumio, so the rules are deliberately simple and length-first: a long
 * passphrase is allowed, but a short or obviously-guessed value is not.
 *
 * The server is the authority; the client calls the same function only to explain a
 * refusal before a round trip.
 */

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 200;

/** Small list of the values that show up first in every credential-stuffing run. */
const COMMON_PASSWORDS = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '111111111111',
  '000000000000',
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'passw0rdpassw0rd',
  'qwertyuiop',
  'qwerty123456',
  'qwertyuiop123',
  'letmeinletmein',
  'welcomewelcome',
  'administrator',
  'administrator1',
  'changeme1234',
  'iloveyou1234',
  'monkeymonkey',
  'dragon123456',
  'football1234',
  'baseball1234',
  'sunshine1234',
  'princess1234',
  'abcdefghijkl',
  'inumioinumio',
]);

export interface PasswordContext {
  username?: string;
  displayName?: string;
}

function normalized(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/**
 * Return every reason the password is unacceptable. An empty array means accepted.
 * The caller shows the first message; tests assert the whole set.
 */
export function passwordProblems(password: string, context: PasswordContext = {}): string[] {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    problems.push(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    problems.push(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  if (password.length > 0 && new Set(password).size === 1) {
    problems.push('Password must contain more than one repeated character.');
  }
  const lower = password.toLowerCase();
  const username = normalized(context.username);
  const displayName = normalized(context.displayName);
  if (username && lower === username) {
    problems.push('Password must not be your username.');
  } else if (username.length >= 4 && lower.includes(username)) {
    problems.push('Password must not contain your username.');
  }
  if (displayName && lower === displayName) {
    problems.push('Password must not be your display name.');
  }
  if (COMMON_PASSWORDS.has(lower)) {
    problems.push('That password is too common; choose a less predictable one.');
  }
  return problems;
}

/** Convenience for handlers: the first problem, or null when the value passes. */
export function passwordProblem(password: string, context: PasswordContext = {}): string | null {
  return passwordProblems(password, context)[0] ?? null;
}
