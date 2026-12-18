/**
 * The desktop notification sound catalog, shared by the server and the browser.
 *
 * Five CC0 1.0 sounds for Inumio's desktop notification picker, by Qvantor on Freesound.
 * They are served from `public/sounds/`; see `public/sounds/README.md` for provenance,
 * source links and the digests.
 *
 * `none` is a valid selection with no file behind it: the bell still counts what arrived,
 * the browser just plays nothing. It is a choice, not a catalogued sound, so the picker
 * renders it as a sixth row (no Play button, no length or size).
 *
 * The server is the authority: it validates a saved sound against this list (plus `none`)
 * and returns the list itself, so the browser renders the picker from one source and never
 * trusts a client-supplied identifier. `durationMs` is measured from the MP3 frames and
 * `bytes` is the file size; they are shown in the picker so the person can tell a 0.3 s blip
 * from a 1.6 s bell before pressing Play.
 */

export type SoundId = 'blip' | 'toast' | 'chime' | 'kalimba' | 'service-bell';

/** The silent choice. Stored like a sound id, rendered as a picker row, never a file. */
export const SOUND_NONE = 'none' as const;

/** What `NotificationSettings.sound` may hold: a catalogued sound or `none`. */
export type SoundChoice = SoundId | typeof SOUND_NONE;

/** Bump when a file is replaced in place; the static branch caches /sounds/ for a day. */
const SOUND_VERSION = '2026-12-15';

export interface SoundDefinition {
  id: SoundId;
  /** Shown as the row label in the picker. */
  label: string;
  /** Origin-relative URL served by the `/sounds/` static branch. */
  file: string;
  /** One line describing the sound, shown under the label. */
  description: string;
  /** Measured playback length in milliseconds. */
  durationMs: number;
  /** Size of the file on disk in bytes. */
  bytes: number;
}

/**
 * Ordered as listed. Every entry is at most 1.6 s, so no sound can still be playing when
 * the next notification arrives.
 */
export const SOUND_CATALOG: readonly SoundDefinition[] = [
  {
    id: 'blip',
    label: 'Blip',
    file: `/sounds/blip.mp3?v=${SOUND_VERSION}`,
    description: 'Soft digital blip with a light echo. The default.',
    durationMs: 313,
    bytes: 3761,
  },
  {
    id: 'toast',
    label: 'Toast',
    file: `/sounds/toast.mp3?v=${SOUND_VERSION}`,
    description: 'Rising three-note toy-bell arpeggio.',
    durationMs: 575,
    bytes: 6896,
  },
  {
    id: 'chime',
    label: 'Chime',
    file: `/sounds/chime.mp3?v=${SOUND_VERSION}`,
    description: 'Two mallet notes with a glassy shimmer.',
    durationMs: 836,
    bytes: 10031,
  },
  {
    id: 'kalimba',
    label: 'Kalimba',
    file: `/sounds/kalimba.mp3?v=${SOUND_VERSION}`,
    description: 'Three warm plucked notes, rising.',
    durationMs: 1045,
    bytes: 12538,
  },
  {
    id: 'service-bell',
    label: 'Service bell',
    file: `/sounds/service-bell.mp3?v=${SOUND_VERSION}`,
    description: 'Bright single bell strike. The longest.',
    durationMs: 1567,
    bytes: 18808,
  },
];

/** The default notification sound. */
export const DEFAULT_SOUND: SoundId = 'blip';

const SOUND_IDS = new Set<string>(SOUND_CATALOG.map((sound) => sound.id));

export function isSoundId(value: unknown): value is SoundId {
  return typeof value === 'string' && SOUND_IDS.has(value);
}

/** `none` or a catalogued id. The settings save accepts exactly this set. */
export function isSoundChoice(value: unknown): value is SoundChoice {
  return value === SOUND_NONE || isSoundId(value);
}

/** The definition for a known id, or undefined. Callers validate first. */
export function soundById(id: string): SoundDefinition | undefined {
  return SOUND_CATALOG.find((sound) => sound.id === id);
}

/** Human-readable length for the picker, e.g. `0.4 s` or `1.5 s`. */
export function formatDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)} s`;
}
