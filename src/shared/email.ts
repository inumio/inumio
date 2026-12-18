/**
 * Basic email integrity for the optional registration address.
 *
 * This is deliberately not a claim that the address exists: nothing here does DNS, SMTP
 * or mailbox verification, and the address is not used by the application. It is a
 * conservative ASCII shape that keeps obviously illegal and dangerous strings (display
 * names, comma-separated recipients, CR/LF header injection, bare IP literals) out of the
 * stored value so a later consumer does not inherit a surprise. Quoted local parts and
 * internationalised addresses are intentionally outside this accepted subset.
 */
export const EMAIL_MAX_LENGTH = 254;
export const EMAIL_LOCAL_MAX_LENGTH = 64;

const LOCAL_ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function emailIntegrityProblem(value: string): string | null {
  if (value.length > EMAIL_MAX_LENGTH) {
    return `The email address must be at most ${EMAIL_MAX_LENGTH} characters.`;
  }
  if (value.length === 0) return 'Enter an email address, or leave the field empty.';
  // Reject every ASCII control and every whitespace form, including CR/LF. Surrounding
  // whitespace has already been removed by the caller before this point.
  if (/[\u0000-\u0020\u007f]/.test(value)) {
    return 'Enter a single email address without spaces or line breaks.';
  }
  if (/[^\u0021-\u007e]/.test(value)) {
    return 'Use an ASCII email address, for example name@example.com.';
  }
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) {
    return 'Enter one email address in the form name@example.com.';
  }
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > EMAIL_LOCAL_MAX_LENGTH) {
    return 'The part before @ must be at most 64 characters.';
  }
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return 'The part before @ cannot start or end with a dot or contain two dots.';
  }
  if (!local.split('.').every((part) => LOCAL_ATOM.test(part))) {
    return 'Enter one email address without punctuation such as commas or quotes.';
  }
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) {
    return 'Enter an email address with a valid domain, for example name@example.com.';
  }
  return null;
}
