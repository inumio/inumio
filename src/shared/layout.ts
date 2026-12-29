/**
 * Aperture layout selection.
 *
 * One pure resolver decides whether this browser should use the phone, tablet or
 * desktop presentation. `public/layout-boot.js` mirrors these rules so the
 * attribute is present before the first paint; `tests/layout.test.ts` runs both
 * against the same viewport matrix.
 */

export type LayoutMode = 'phone' | 'tablet' | 'desktop';
export type LayoutPreference = LayoutMode | 'auto';

export const LAYOUT_STORAGE_KEY = 'inumio.layout';
export const LAYOUT_MODES: readonly LayoutMode[] = ['phone', 'tablet', 'desktop'];
export const LAYOUT_PREFERENCES: readonly LayoutPreference[] = ['auto', ...LAYOUT_MODES];

/** A phone never exceeds this width; a phone in landscape may also be very short. */
export const PHONE_MAX_WIDTH = 700;
export const PHONE_MAX_HEIGHT = 480;

/** A touch tablet has a short side at least this large and a long side in range. */
export const TABLET_MIN_SHORT_SIDE = 640;
export const TABLET_MIN_LONG_SIDE = 900;
export const TABLET_MAX_LONG_SIDE = 1400;

/** At or above this width a tablet shows the room list beside the conversation. */
export const TABLET_ROOM_LIST_MIN_WIDTH = 980;

export interface LayoutViewport {
  width: number;
  height: number;
  touch: boolean;
}

/** Parse a stored preference; anything malformed falls back to automatic. */
export function parseLayoutPreference(raw: string | null | undefined): LayoutPreference {
  return (LAYOUT_PREFERENCES as readonly string[]).includes(raw ?? '')
    ? (raw as LayoutPreference)
    : 'auto';
}

/**
 * Evaluate the tablet rule first so a narrow Stage Manager / Split View window on
 * a tablet stays tablet instead of flipping to the phone presentation. Then the
 * phone rule handles narrow windows, short landscape viewports and small touch
 * screens. Everything else keeps the desktop interface.
 */
export function resolveLayout({ width, height, touch }: LayoutViewport): LayoutMode {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0;
  const shortSide = Math.min(safeWidth, safeHeight);
  const longSide = Math.max(safeWidth, safeHeight);
  if (
    touch &&
    shortSide >= TABLET_MIN_SHORT_SIDE &&
    longSide >= TABLET_MIN_LONG_SIDE &&
    longSide <= TABLET_MAX_LONG_SIDE
  ) {
    return 'tablet';
  }
  if (
    safeWidth <= PHONE_MAX_WIDTH ||
    safeHeight <= PHONE_MAX_HEIGHT ||
    (touch && shortSide < TABLET_MIN_SHORT_SIDE)
  ) {
    return 'phone';
  }
  return 'desktop';
}

/** True when the phone layout should use one screen at a time. */
export function isPhoneLayout(filter: LayoutMode): boolean {
  return filter === 'phone';
}
