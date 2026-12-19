import type { DB } from '../server/db.js';
import type {
  ImageGenerationUnavailableReason,
  ImagePlaygroundSettings,
  ImageServiceCheck,
} from '../shared/image-playground.js';

export const IMAGE_PLAYGROUND_SETTINGS_KEY = 'image_playground';
export const DEFAULT_GALLERY_MAX = 24;
export const GALLERY_MAX_LIMIT = 200;

/**
 * Environment values are only the starting point for an installation that has never
 * saved its image settings. The image record, once present, is authoritative.
 */
export interface ImagePlaygroundDefaults {
  enabled: boolean;
  comfyUrl: string;
}

export interface ImageSettingsSave {
  settings: ImagePlaygroundSettings;
  errors: string[];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function galleryMax(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= GALLERY_MAX_LIMIT
    ? value
    : undefined;
}

function parseRecord(value: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function storedSettings(db: DB): Partial<ImagePlaygroundSettings> | undefined {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(IMAGE_PLAYGROUND_SETTINGS_KEY) as { value: string } | undefined;
  return row ? (parseRecord(row.value) as Partial<ImagePlaygroundSettings> | undefined) : undefined;
}

/**
 * The old image controls lived in the AI settings record. They are read only until the
 * new image record is first saved, so an upgrade keeps an existing service configured.
 */
function legacyDefaults(db: DB, defaults: ImagePlaygroundDefaults): ImagePlaygroundDefaults {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get('ai') as { value: string } | undefined;
  if (!row) return defaults;
  const legacy = parseRecord(row.value);
  if (!legacy) return defaults;
  const legacyEnabled = boolean(legacy.AI_Image_Enabled) ??
    (legacy.AI_Image_Enabled === 'true' ? true : legacy.AI_Image_Enabled === 'false' ? false : undefined);
  const legacyUrl = text(legacy.AI_Image_Base_URL);
  return {
    enabled: legacyEnabled ?? defaults.enabled,
    comfyUrl: legacyUrl ?? defaults.comfyUrl,
  };
}

export function normalizeImageServiceUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function urlProblem(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'Image service URL must use http:// or https://.';
    }
    if (url.username || url.password) return 'Image service URL must not contain credentials.';
    if (url.search || url.hash) return 'Image service URL must not contain a query or fragment.';
    return undefined;
  } catch {
    return 'Image service URL is not a valid URL.';
  }
}

export function getImagePlaygroundSettings(
  db: DB,
  defaults: ImagePlaygroundDefaults,
): ImagePlaygroundSettings {
  const stored = storedSettings(db);
  if (stored) {
    return {
      enabled: boolean(stored.enabled) ?? false,
      comfyUrl: normalizeImageServiceUrl(text(stored.comfyUrl) ?? ''),
      galleryMax: galleryMax(stored.galleryMax) ?? DEFAULT_GALLERY_MAX,
    };
  }
  const legacy = legacyDefaults(db, defaults);
  return {
    enabled: legacy.enabled,
    comfyUrl: normalizeImageServiceUrl(legacy.comfyUrl),
    galleryMax: DEFAULT_GALLERY_MAX,
  };
}

export function generationUnavailableReason(
  settings: ImagePlaygroundSettings,
): ImageGenerationUnavailableReason | null {
  if (!settings.enabled) return 'disabled';
  if (!settings.comfyUrl) return 'not-configured';
  return null;
}

export function saveImagePlaygroundSettings(
  db: DB,
  input: Record<string, unknown>,
  userId: string,
  defaults: ImagePlaygroundDefaults,
  at = new Date().toISOString(),
): ImageSettingsSave {
  const current = getImagePlaygroundSettings(db, defaults);
  const errors: string[] = [];
  let enabled = current.enabled;
  let comfyUrl = current.comfyUrl;
  let max = current.galleryMax;

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') errors.push('enabled must be true or false');
    else enabled = input.enabled;
  }
  if (input.comfyUrl !== undefined) {
    if (typeof input.comfyUrl !== 'string') {
      errors.push('comfyUrl must be a string');
    } else {
      const normalized = normalizeImageServiceUrl(input.comfyUrl);
      if (normalized.length > 1000) {
        errors.push('comfyUrl cannot exceed 1000 characters');
      } else if (normalized) {
        const problem = urlProblem(normalized);
        if (problem) errors.push(problem);
      }
      comfyUrl = normalized;
    }
  }
  if (input.galleryMax !== undefined) {
    const value = galleryMax(input.galleryMax);
    if (value === undefined) {
      errors.push(`galleryMax must be a whole number from 0 to ${GALLERY_MAX_LIMIT}`);
    } else {
      max = value;
    }
  }

  if (errors.length > 0) return { settings: current, errors };
  const settings: ImagePlaygroundSettings = { enabled, comfyUrl, galleryMax: max };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(IMAGE_PLAYGROUND_SETTINGS_KEY, JSON.stringify(settings), at, userId);
  return { settings, errors: [] };
}

export async function checkImageService(
  value: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ImageServiceCheck> {
  const base = normalizeImageServiceUrl(value);
  if (!base) {
    return {
      verdict: 'empty',
      detail: 'No image service URL is configured.',
      ms: 0,
    };
  }
  const problem = urlProblem(base);
  if (problem) return { verdict: 'invalid', detail: problem, ms: 0 };
  const started = Date.now();
  try {
    const response = await fetchImpl(`${base}/system_stats`, {
      signal: AbortSignal.timeout(5000),
    });
    const ms = Date.now() - started;
    if (response.status >= 200 && response.status < 300) {
      return {
        verdict: 'valid',
        detail: `ComfyUI answered /system_stats in ${ms} ms.`,
        status: response.status,
        ms,
      };
    }
    return {
      verdict: 'invalid',
      detail: `ComfyUI answered ${response.status} at /system_stats.`,
      status: response.status,
      ms,
    };
  } catch (error) {
    const ms = Date.now() - started;
    const name = error instanceof Error ? error.name : 'no answer';
    return {
      verdict: 'invalid',
      detail: `No answer from ComfyUI at /system_stats — ${name === 'TimeoutError' ? 'the connection timed out' : name}.`,
      ms,
    };
  }
}
