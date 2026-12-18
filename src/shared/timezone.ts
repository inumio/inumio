/**
 * The workspace timezone. It is chosen during first-run setup and becomes the
 * application's single clock source; the AI timezone is derived from it.
 *
 * The admin controls offer Node's canonical IANA list (UTC first), while the
 * server still accepts any real zone `Intl` understands, including a legacy
 * alias saved before the control existed.
 */
export const DEFAULT_TIMEZONE = 'UTC';

const SUPPORTED_ZONES: string[] =
  (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];

export const IANA_TIMEZONES: string[] = ['UTC', ...SUPPORTED_ZONES.filter((zone) => zone !== 'UTC')];

export function isValidTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A human-readable refusal, or null when the value is a real IANA zone. */
export function timezoneProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return 'Choose a timezone.';
  if (!isValidTimezone(value)) return 'Choose a valid IANA timezone name.';
  return null;
}
