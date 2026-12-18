/**
 * The page font-size button steps through these percentages, in order.
 *
 * The top of the range is deliberately below 200%: the shell's rows and labels have
 * measured fixed heights, and 150% is the largest step that still fits them.
 */
export const FONT_SIZE_STEPS = [100, 110, 120, 130, 140, 150] as const;

export type FontSizePercent = (typeof FONT_SIZE_STEPS)[number];

export const DEFAULT_FONT_SIZE: FontSizePercent = 100;

export const FONT_SIZE_MAX: FontSizePercent =
  FONT_SIZE_STEPS[FONT_SIZE_STEPS.length - 1] ?? DEFAULT_FONT_SIZE;

/** Per-browser preference, not account state: the next page load restores it. */
export const FONT_SIZE_STORAGE_KEY = 'inumio.font-size';

/** Parse a stored value, falling back to the default for anything not in the ladder. */
export function parseFontSize(raw: string | null | undefined): FontSizePercent {
  const value = Number(raw);
  return (FONT_SIZE_STEPS as readonly number[]).includes(value)
    ? (value as FontSizePercent)
    : DEFAULT_FONT_SIZE;
}

/** The next step, wrapping to the default after the maximum. */
export function nextFontSize(current: FontSizePercent): FontSizePercent {
  const index = FONT_SIZE_STEPS.indexOf(current);
  return FONT_SIZE_STEPS[(index + 1) % FONT_SIZE_STEPS.length] ?? DEFAULT_FONT_SIZE;
}

/** The CSS multiplier behind a percentage, e.g. 110 -> "1.1". */
export function fontSizeScale(percent: FontSizePercent): string {
  return String(percent / 100);
}
