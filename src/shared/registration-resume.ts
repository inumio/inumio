import { REGISTRATION_RESUME_TTL_MS } from './registration.js';

/**
 * The recovery codes exist only in the registration tab until the person saves them.
 * Session storage holds this shape (never the password) so a refresh during step 3 can
 * show the same codes again. Closing the tab drops it; the TTL covers a long pause.
 */
export interface RegistrationResume {
  username: string;
  displayName: string;
  email?: string;
  recoveryCodes: string[];
  /** True when the saved registration also carries an approval-pending passkey. */
  passkey?: boolean;
  savedAt: number;
}

export function serializeRegistrationResume(resume: RegistrationResume): string {
  return JSON.stringify(resume);
}

/** Parse a stored resume, returning undefined for malformed, future-dated or expired data. */
export function parseRegistrationResume(
  raw: string,
  now: number = Date.now(),
): RegistrationResume | undefined {
  let parsed: Partial<RegistrationResume> | null;
  try {
    parsed = JSON.parse(raw) as Partial<RegistrationResume> | null;
  } catch {
    return undefined;
  }
  const savedAt = parsed?.savedAt;
  if (
    !parsed ||
    typeof parsed.username !== 'string' ||
    typeof parsed.displayName !== 'string' ||
    (parsed.email !== undefined && typeof parsed.email !== 'string') ||
    (parsed.passkey !== undefined && typeof parsed.passkey !== 'boolean') ||
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    !Array.isArray(parsed.recoveryCodes) ||
    parsed.recoveryCodes.length === 0 ||
    !parsed.recoveryCodes.every((code) => typeof code === 'string')
  ) {
    return undefined;
  }
  const age = now - savedAt;
  if (!Number.isFinite(age) || age < 0 || age > REGISTRATION_RESUME_TTL_MS) return undefined;
  return parsed as RegistrationResume;
}
