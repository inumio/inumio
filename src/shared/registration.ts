import { AI_BOT_RESERVED_USERNAME_MESSAGE, isReservedAiBotUsername } from './ai.js';
import { emailIntegrityProblem } from './email.js';
import { passwordProblem } from './password.js';

/** Shared rules for the public registration wizard and its API. */
export const REGISTRATION_USERNAME_MIN = 2;
export const REGISTRATION_USERNAME_MAX = 32;
export const REGISTRATION_DISPLAY_NAME_MAX = 80;
export const REGISTRATION_PASSWORD_MAX = 200;
export const REGISTRATION_EMAIL_MAX = 254;

/** Tab-scoped resume key for the recovery-code step; never stores the password. */
export const REGISTRATION_RESUME_KEY = 'inumio.registration.resume';
export const REGISTRATION_RESUME_TTL_MS = 60 * 60 * 1000;

export interface RegistrationInput {
  displayName: string;
  username: string;
  email: string | null;
  password: string;
}

export type RegistrationValidation =
  | { ok: true; value: RegistrationInput }
  | { ok: false; errors: Record<string, string> };

const REGISTRATION_KEYS = new Set(['displayName', 'username', 'email', 'password']);

function objectAt(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function registrationInputObject(raw: unknown): Record<string, unknown> | undefined {
  const input = objectAt(raw);
  if (!input) return undefined;
  for (const key of Object.keys(input)) {
    if (REGISTRATION_KEYS.has(key)) continue;
    return undefined;
  }
  return input;
}

interface RegistrationAccount {
  displayName: string;
  username: string;
  email: string | null;
}

function validateAccountFields(input: Record<string, unknown>): {
  errors: Record<string, string>;
  value: RegistrationAccount;
} {
  const errors: Record<string, string> = {};
  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  let email: string | null = null;
  let emailProblem: string | null = null;

  if (input.email !== undefined && input.email !== null && input.email !== '') {
    if (typeof input.email !== 'string') {
      errors.email = 'Enter a single email address, or leave the field empty.';
    } else {
      const trimmed = input.email.trim();
      if (trimmed === '') email = null;
      else {
        email = trimmed;
        emailProblem = emailIntegrityProblem(trimmed);
      }
    }
  }

  if (!displayName) errors.displayName = 'Enter your name.';
  else if (displayName.length > REGISTRATION_DISPLAY_NAME_MAX) {
    errors.displayName = `The name must be at most ${REGISTRATION_DISPLAY_NAME_MAX} characters.`;
  }

  if (!username) errors.username = 'Choose a username.';
  else if (
    username.length < REGISTRATION_USERNAME_MIN ||
    username.length > REGISTRATION_USERNAME_MAX
  ) {
    errors.username = `The username must be ${REGISTRATION_USERNAME_MIN}–${REGISTRATION_USERNAME_MAX} characters.`;
  } else if (!/^[a-z0-9][a-z0-9._-]*$/i.test(username)) {
    errors.username =
      'Use letters, digits, dot, underscore or dash, starting with a letter or digit.';
  } else if (isReservedAiBotUsername(username)) {
    errors.username = AI_BOT_RESERVED_USERNAME_MESSAGE;
  }

  if (emailProblem) errors.email = emailProblem;
  return { errors, value: { displayName, username, email } };
}

/** Validate only the account fields so the wizard can advance before a password exists. */
export function validateRegistrationAccount(
  raw: unknown,
): { ok: true; value: RegistrationAccount } | { ok: false; errors: Record<string, string> } {
  const input = registrationInputObject(raw);
  if (!input) return { ok: false, errors: { form: 'Check the account details and try again.' } };
  const { errors, value } = validateAccountFields(input);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value };
}

/**
 * Validate one public registration payload. The form-level confirmation and the recovery
 * code acknowledgement are browser concerns; this is the authority for what is stored.
 * The optional email is shape-checked only, never verified or used.
 */
export function validateRegistration(raw: unknown): RegistrationValidation {
  const errors: Record<string, string> = {};
  const input = objectAt(raw);
  if (!input) return { ok: false, errors: { form: 'A registration request is required.' } };

  for (const key of Object.keys(input)) {
    if (REGISTRATION_KEYS.has(key)) continue;
    errors.form = 'The registration request contained an unsupported field.';
    break;
  }

  const account = validateAccountFields(input);
  Object.assign(errors, account.errors);
  const password = typeof input.password === 'string' ? input.password : '';
  const { username, displayName, email } = account.value;

  if (!password) errors.password = 'Choose a password.';
  else if (password.length > REGISTRATION_PASSWORD_MAX) {
    errors.password = `The password must be at most ${REGISTRATION_PASSWORD_MAX} characters.`;
  } else {
    const problem = passwordProblem(password, { username, displayName });
    if (problem) errors.password = problem;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { displayName, username, email, password } };
}

export interface PendingRegistration {
  id: string;
  username: string;
  displayName: string;
  createdAt: string;
}

export interface DeclinedRegistration {
  id: string;
  username: string;
  displayName: string;
  decidedAt: string | null;
}

export interface RegistrationAdminState {
  enabled: boolean;
  pending: PendingRegistration[];
  declined: DeclinedRegistration[];
  pendingCount: number;
}

export interface PublicRegistrationStatus {
  enabled: boolean;
}

export type RegistrationDecision = 'approve' | 'decline';
