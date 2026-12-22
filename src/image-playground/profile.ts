import type { DB } from '../server/db.js';
import {
  DEFAULT_NEGATIVE_PROMPT,
  modelFamilyLabel,
} from './comfy.js';
import {
  defaultWorkflowTemplate,
  workflowTemplate,
  type WorkflowTemplate,
} from './templates.js';
import type {
  CheckpointShape,
  ComfyResources,
  ImageResolutionPreset,
  ImageWorkflowLimits,
  ImageWorkflowProfile,
  ImageWorkflowSettings,
  ImagePlaygroundOptions,
  ImageWorkflowOverrides,
  ModelFamily,
} from '../shared/image-playground.js';

/**
 * The one active workflow configuration. It lives in `app_settings` beside the connection
 * settings, and it is the only thing that decides what a generation runs with: the graph
 * template is bundled, and every value in this record has been validated before it was
 * allowed to be saved.
 */

export const IMAGE_WORKFLOW_SETTINGS_KEY = 'image_playground_workflow';

export const SEED_MIN = 0;
export const SEED_MAX = 2_147_483_647;

/** Policy bounds this build enforces regardless of what the server advertises. */
export const WORKFLOW_LIMITS: ImageWorkflowLimits = {
  width: { min: 64, max: 2048 },
  height: { min: 64, max: 2048 },
  steps: { min: 1, max: 100 },
  cfg: { min: 0, max: 20 },
  denoise: { min: 0, max: 1 },
  clipSkip: { min: 0, max: 12 },
  timeoutSeconds: { min: 10, max: 900 },
  maxPixels: 2_097_152,
  negativePromptMax: 2000,
};

/** What each family can actually sample before the GPU or the model degrades. */
const FAMILY_PIXEL_CAPS: Record<ModelFamily, number> = {
  sdxl: 2_097_152,
  sd15: 1_048_576,
  sd2: 1_048_576,
  flux: 2_097_152,
  sd3: 2_097_152,
  unknown: 2_097_152,
};

export const DEFAULT_WORKFLOW_PROFILE: ImageWorkflowProfile = {
  id: 'realvisxl-v5-1024',
  label: 'RealVisXL V5 · 1024',
  templateId: 'sdxl-txt2img',
  checkpoint: 'RealVisXL_V5.0_fp16.safetensors',
  vae: 'sdxl_vae_fp16fix.safetensors',
  width: 1024,
  height: 1024,
  steps: 30,
  cfg: 7,
  samplerName: 'dpmpp_2m',
  scheduler: 'karras',
  denoise: 1,
  negativePrompt: DEFAULT_NEGATIVE_PROMPT,
  clipSkip: 0,
  timeoutSeconds: 120,
};

export interface ResolvedWorkflow {
  profile: ImageWorkflowProfile;
  template: WorkflowTemplate;
  settings: ImageWorkflowSettings;
  /** Anything the admin should know about the saved record. */
  issues: string[];
}

export interface WorkflowProfileSave {
  profile: ImageWorkflowProfile;
  errors: string[];
  warnings: string[];
}

export interface WorkflowSaveContext {
  /** The server's advertised lists, or null when they could not be read. */
  resources: ComfyResources | null;
  shape: CheckpointShape | null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, multiple: number): number {
  return Math.round(value / multiple) * multiple;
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

/**
 * A model file name is passed to ComfyUI as a widget value, so it is kept to a relative
 * path inside the model folders: no leading slash, no parent hop, no wildcards.
 */
export function modelNameProblem(value: string): string | undefined {
  if (!value) return 'must not be empty';
  if (value.length > 512) return 'is too long';
  if (value.startsWith('/')) return 'must not be an absolute path';
  if (value.includes('..')) return 'must not contain ".."';
  if (/[\\:*?"<>|\u0000-\u001f]/.test(value)) return 'contains a character a file name cannot hold';
  return undefined;
}

function storedRecord(db: DB): Record<string, unknown> | undefined {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(IMAGE_WORKFLOW_SETTINGS_KEY) as { value: string } | undefined;
  return row ? parseRecord(row.value) : undefined;
}

/**
 * Read the stored record field by field. A field that no longer makes sense falls back to
 * the default and is named in `issues`, so an older or hand-edited record is visible
 * rather than silently half-applied.
 */
function readStoredProfile(db: DB): { profile: ImageWorkflowProfile; issues: string[] } {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(IMAGE_WORKFLOW_SETTINGS_KEY) as { value: string } | undefined;
  if (!row) return { profile: { ...DEFAULT_WORKFLOW_PROFILE }, issues: [] };
  const stored = parseRecord(row.value);
  if (!stored) {
    return {
      profile: { ...DEFAULT_WORKFLOW_PROFILE },
      issues: ['the saved workflow record could not be read, so the built-in defaults are in use.'],
    };
  }
  const issues: string[] = [];
  const limits = WORKFLOW_LIMITS;
  const fallback = DEFAULT_WORKFLOW_PROFILE;
  const readText = (key: keyof ImageWorkflowProfile, max: number): string => {
    const value = text(stored[key]);
    if (value === undefined) {
      issues.push(`the saved workflow is missing ${String(key)}, which is back to its default.`);
      return String(fallback[key]);
    }
    if (value.length > max) {
      issues.push(`the saved ${String(key)} is too long, which is back to its default.`);
      return String(fallback[key]);
    }
    return value;
  };
  const readWhole = (
    key: keyof ImageWorkflowProfile,
    min: number,
    max: number,
    multiple = 1,
  ): number => {
    const value = wholeNumber(stored[key]);
    if (
      value === undefined ||
      value < min ||
      value > max ||
      (multiple > 1 && value % multiple !== 0)
    ) {
      issues.push(`the saved ${String(key)} (${String(stored[key])}) is outside what this build allows.`);
      return fallback[key] as number;
    }
    return value;
  };
  const readDecimal = (key: keyof ImageWorkflowProfile, min: number, max: number): number => {
    const value = finiteNumber(stored[key]);
    if (value === undefined || value < min || value > max) {
      issues.push(`the saved ${String(key)} (${String(stored[key])}) is outside what this build allows.`);
      return fallback[key] as number;
    }
    return value;
  };

  const checkpoint = readText('checkpoint', 512);
  if (modelNameProblem(checkpoint)) {
    issues.push(`the saved checkpoint name "${checkpoint}" is not usable, so the default is in use.`);
  }
  const profile: ImageWorkflowProfile = {
    id: readText('id', 64) || fallback.id,
    label: readText('label', 120) || fallback.label,
    templateId: readText('templateId', 64) || fallback.templateId,
    checkpoint: modelNameProblem(checkpoint) ? fallback.checkpoint : checkpoint,
    vae: (() => {
      const value = text(stored.vae);
      if (value === undefined) {
        issues.push('the saved workflow is missing vae, which is back to its default.');
        return fallback.vae;
      }
      if (value === '') return '';
      return modelNameProblem(value) ? fallback.vae : value;
    })(),
    width: readWhole('width', limits.width.min, limits.width.max, 8),
    height: readWhole('height', limits.height.min, limits.height.max, 8),
    steps: readWhole('steps', limits.steps.min, limits.steps.max),
    cfg: readDecimal('cfg', limits.cfg.min, limits.cfg.max),
    samplerName: readText('samplerName', 128),
    scheduler: readText('scheduler', 128),
    denoise: readDecimal('denoise', limits.denoise.min, limits.denoise.max),
    negativePrompt: readText('negativePrompt', limits.negativePromptMax),
    clipSkip: readWhole('clipSkip', limits.clipSkip.min, limits.clipSkip.max),
    timeoutSeconds: readWhole('timeoutSeconds', limits.timeoutSeconds.min, limits.timeoutSeconds.max),
  };
  return { profile, issues };
}

export function getWorkflowProfile(db: DB): ImageWorkflowProfile {
  return readStoredProfile(db).profile;
}

export function effectiveWorkflowSettings(
  profile: ImageWorkflowProfile,
  template: WorkflowTemplate,
): ImageWorkflowSettings {
  return {
    name: profile.id,
    label: profile.label,
    profileId: profile.id,
    templateId: template.id,
    modelName: profile.checkpoint,
    vaeName: profile.vae,
    width: profile.width,
    height: profile.height,
    steps: profile.steps,
    cfg: profile.cfg,
    samplerName: profile.samplerName,
    scheduler: profile.scheduler,
    denoise: profile.denoise,
    negativePrompt: profile.negativePrompt,
    clipSkip: profile.clipSkip,
    seedMin: SEED_MIN,
    seedMax: SEED_MAX,
    outputFormat: 'PNG',
    timeoutSeconds: profile.timeoutSeconds,
  };
}

/** The saved profile plus the graph it writes into, with any problems named. */
export function resolveWorkflowProfile(db: DB): ResolvedWorkflow {
  const { profile, issues } = readStoredProfile(db);
  const template = workflowTemplate(profile.templateId);
  if (!template) {
    issues.push(
      `the saved workflow names graph "${profile.templateId}", which this build does not ship, so the bundled graph is used instead.`,
    );
  }
  const chosen = template ?? defaultWorkflowTemplate();
  return { profile, template: chosen, settings: effectiveWorkflowSettings(profile, chosen), issues };
}

/**
 * Bounds the playground may offer: this build's policy, narrowed by the ranges the server
 * advertises and by what the selected family can sample.
 */
export function effectiveLimits(
  family: ModelFamily,
  resources: ComfyResources | null,
): ImageWorkflowLimits {
  const bounds = (
    policy: { min: number; max: number },
    advertised: { min: number; max: number; step: number } | undefined,
    multiple = 1,
  ): { min: number; max: number } => {
    if (!advertised) return policy;
    const min = roundTo(Math.max(policy.min, advertised.min), multiple);
    const max = roundTo(Math.min(policy.max, advertised.max), multiple);
    return min > max ? policy : { min, max };
  };
  const ranges = resources?.ranges ?? {};
  return {
    width: bounds(WORKFLOW_LIMITS.width, ranges.width, 8),
    height: bounds(WORKFLOW_LIMITS.height, ranges.height, 8),
    steps: bounds(WORKFLOW_LIMITS.steps, ranges.steps),
    cfg: bounds(WORKFLOW_LIMITS.cfg, ranges.cfg),
    denoise: bounds(WORKFLOW_LIMITS.denoise, ranges.denoise),
    clipSkip: WORKFLOW_LIMITS.clipSkip,
    timeoutSeconds: WORKFLOW_LIMITS.timeoutSeconds,
    maxPixels: Math.min(WORKFLOW_LIMITS.maxPixels, FAMILY_PIXEL_CAPS[family]),
    negativePromptMax: WORKFLOW_LIMITS.negativePromptMax,
  };
}

const RATIO_PRESETS: Array<{ label: string; ratio: [number, number] }> = [
  { label: 'Square', ratio: [1, 1] },
  { label: 'Portrait 4:5', ratio: [4, 5] },
  { label: 'Portrait 2:3', ratio: [2, 3] },
  { label: 'Landscape 5:4', ratio: [5, 4] },
  { label: 'Landscape 3:2', ratio: [3, 2] },
  { label: 'Portrait 9:16', ratio: [9, 16] },
  { label: 'Landscape 16:9', ratio: [16, 9] },
];

/**
 * Resolution choices around the model's native size. The area stays at the native area so
 * a non-square choice costs the same as the square one, and anything that cannot fit the
 * limits is left out rather than offered and refused.
 */
export function resolutionPresets(
  native: { width: number; height: number },
  limits: ImageWorkflowLimits,
): ImageResolutionPreset[] {
  const area = Math.min(native.width * native.height, limits.maxPixels);
  const presets: ImageResolutionPreset[] = [];
  const seen = new Set<string>();
  for (const { label, ratio } of RATIO_PRESETS) {
    const [rw, rh] = ratio;
    const scale = Math.sqrt(area / (rw * rh));
    const width = roundTo(rw * scale, 8);
    const height = roundTo(rh * scale, 8);
    if (width < limits.width.min || width > limits.width.max) continue;
    if (height < limits.height.min || height > limits.height.max) continue;
    if (width * height > limits.maxPixels) continue;
    const key = `${width}x${height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    presets.push({ label, width, height });
  }
  return presets;
}

export function pixelCapFor(family: ModelFamily): number {
  return Math.min(WORKFLOW_LIMITS.maxPixels, FAMILY_PIXEL_CAPS[family]);
}

/**
 * What the playground's advanced panel may offer for the active configuration. When the
 * model list could not be read the panel still works: it falls back to the saved values
 * and says why, instead of showing an empty dropdown.
 */
export function workflowOptions(
  settings: ImageWorkflowSettings,
  resources: ComfyResources | null,
  shape: CheckpointShape | null,
  listDetail = '',
): ImagePlaygroundOptions {
  const family = shape?.family ?? 'unknown';
  const limits = effectiveLimits(family, resources);
  const native =
    shape && shape.source !== 'none'
      ? { width: shape.width, height: shape.height }
      : { width: settings.width, height: settings.height };
  return {
    samplers: resources && resources.samplers.length > 0 ? resources.samplers : [settings.samplerName],
    schedulers: resources && resources.schedulers.length > 0 ? resources.schedulers : [settings.scheduler],
    resolutions: resolutionPresets(native, limits),
    limits,
    negativeDefault: DEFAULT_NEGATIVE_PROMPT,
    family,
    native,
    listAvailable: resources !== null,
    ...(resources === null && listDetail ? { listDetail } : {}),
  };
}

/**
 * Merge a user's per-request overrides onto the active configuration. Every value is
 * checked against the bounds the panel was built from, and a rejected value names the
 * field and the range rather than being clamped away.
 */
export function applyWorkflowOverrides(
  settings: ImageWorkflowSettings,
  input: unknown,
  options: ImagePlaygroundOptions,
): { settings: ImageWorkflowSettings; errors: string[] } {
  if (input === undefined || input === null) return { settings, errors: [] };
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { settings, errors: ['overrides must be an object'] };
  }
  const body = input as Record<string, unknown>;
  const overrides: Partial<ImageWorkflowOverrides> = {};
  const errors: string[] = [];
  const known: Array<keyof ImageWorkflowOverrides> = [
    'width',
    'height',
    'steps',
    'cfg',
    'samplerName',
    'scheduler',
    'denoise',
    'negativePrompt',
  ];
  for (const key of Object.keys(body)) {
    if (!known.includes(key as keyof ImageWorkflowOverrides)) {
      errors.push(`"${key}" cannot be changed for this generation`);
    }
  }
  const limits = options.limits;
  const whole = (field: 'width' | 'height' | 'steps', bounds: { min: number; max: number }, multiple = 1): number | undefined => {
    const value = body[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push(`${field} must be a whole number`);
      return undefined;
    }
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      return undefined;
    }
    if (multiple > 1 && value % multiple !== 0) {
      errors.push(`${field} must be a multiple of ${multiple}`);
      return undefined;
    }
    return value;
  };
  const decimal = (field: 'cfg' | 'denoise', bounds: { min: number; max: number }): number | undefined => {
    const value = body[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${field} must be a number`);
      return undefined;
    }
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      return undefined;
    }
    return value;
  };
  const choice = (field: 'samplerName' | 'scheduler', offered: string[]): string | undefined => {
    const value = body[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') {
      errors.push(`${field} must be one of the offered values`);
      return undefined;
    }
    if (!offered.includes(value)) {
      errors.push(
        `${field} "${value}" is not offered by this ComfyUI${
          offered.length <= 8 ? ` (it offers ${offered.join(', ')})` : ''
        }`,
      );
      return undefined;
    }
    return value;
  };

  const width = whole('width', limits.width, 8);
  const height = whole('height', limits.height, 8);
  if (width !== undefined && height !== undefined && width * height > limits.maxPixels) {
    errors.push(`${width} × ${height} is more pixels than this model can take (${limits.maxPixels.toLocaleString()} at most)`);
  }
  const steps = whole('steps', limits.steps);
  const cfg = decimal('cfg', limits.cfg);
  const denoise = decimal('denoise', limits.denoise);
  const samplerName = choice('samplerName', options.samplers);
  const scheduler = choice('scheduler', options.schedulers);

  let negativePrompt: string | undefined;
  if (body.negativePrompt !== undefined && body.negativePrompt !== null) {
    if (typeof body.negativePrompt !== 'string') {
      errors.push('negativePrompt must be a string');
    } else if (body.negativePrompt.length > limits.negativePromptMax) {
      errors.push(`negativePrompt must be ${limits.negativePromptMax} characters or fewer`);
    } else {
      negativePrompt = body.negativePrompt;
    }
  }

  if (errors.length > 0) return { settings, errors };
  if (width !== undefined) overrides.width = width;
  if (height !== undefined) overrides.height = height;
  if (steps !== undefined) overrides.steps = steps;
  if (cfg !== undefined) overrides.cfg = cfg;
  if (denoise !== undefined) overrides.denoise = denoise;
  if (samplerName !== undefined) overrides.samplerName = samplerName;
  if (scheduler !== undefined) overrides.scheduler = scheduler;
  if (negativePrompt !== undefined) overrides.negativePrompt = negativePrompt;
  if (Object.keys(overrides).length === 0) return { settings, errors };

  return {
    settings: {
      ...settings,
      width: overrides.width ?? settings.width,
      height: overrides.height ?? settings.height,
      steps: overrides.steps ?? settings.steps,
      cfg: overrides.cfg ?? settings.cfg,
      samplerName: overrides.samplerName ?? settings.samplerName,
      scheduler: overrides.scheduler ?? settings.scheduler,
      denoise: overrides.denoise ?? settings.denoise,
      negativePrompt: overrides.negativePrompt ?? settings.negativePrompt,
    },
    errors,
  };
}

/** The checkpoint list is only trusted when it is already cached and still fresh. */
export function missingCheckpointProblem(
  resources: ComfyResources | null,
  checkpoint: string,
): string | undefined {
  if (!resources || resources.checkpoints.length === 0) return undefined;
  if (resources.checkpoints.includes(checkpoint)) return undefined;
  return (
    `the configured checkpoint "${checkpoint}" is no longer in ComfyUI's model list. ` +
    'An administrator must choose one that exists (Admin → Image Playground).'
  );
}

export interface WorkflowSuggestion {
  label: string;
}

/** A readable name for a checkpoint file, used to seed the profile label. */
export function suggestLabel(checkpoint: string): string {
  const base = checkpoint.split('/').pop() ?? checkpoint;
  const stem = base.replace(/\.(safetensors|ckpt|pt|bin|pkl)$/i, '').replace(/[_-]+/g, ' ').trim();
  return stem || 'Untitled workflow';
}

/**
 * Validate a proposed profile. The server is the authority: the client may prefill these
 * same rules, but a value that reaches here and does not hold is an error, not a clamp.
 */
export function saveWorkflowProfile(
  db: DB,
  input: Record<string, unknown>,
  userId: string,
  context: WorkflowSaveContext,
  at = new Date().toISOString(),
): WorkflowProfileSave {
  const errors: string[] = [];
  const warnings: string[] = [];
  const current = getWorkflowProfile(db);
  const known = [
    'label',
    'templateId',
    'checkpoint',
    'vae',
    'width',
    'height',
    'steps',
    'cfg',
    'samplerName',
    'scheduler',
    'denoise',
    'negativePrompt',
    'clipSkip',
    'timeoutSeconds',
  ];
  for (const key of Object.keys(input)) {
    if (!known.includes(key)) errors.push(`"${key}" is not a workflow setting`);
  }

  const templateId = text(input.templateId) ?? current.templateId;
  const template = workflowTemplate(templateId);
  if (!template) errors.push(`workflow graph "${templateId}" is not bundled with this build`);

  const label = text(input.label) ?? '';
  if (!label) errors.push('a workflow name is required');
  else if (label.length > 120) errors.push('the workflow name must be 120 characters or fewer');

  const checkpoint = text(input.checkpoint) ?? '';
  if (!checkpoint) errors.push('a checkpoint is required');
  else {
    const problem = modelNameProblem(checkpoint);
    if (problem) errors.push(`the checkpoint name ${problem}`);
  }

  const vae = text(input.vae) ?? '';
  if (vae !== '') {
    const problem = modelNameProblem(vae);
    if (problem) errors.push(`the VAE name ${problem}`);
  }

  const family = context.shape?.family ?? 'unknown';
  const limits = effectiveLimits(family, context.resources);

  const readWhole = (
    field: string,
    bounds: { min: number; max: number },
    multiple = 1,
  ): number | undefined => {
    const value = wholeNumber(input[field]);
    if (value === undefined) {
      errors.push(`${field} must be a whole number`);
      return undefined;
    }
    if (value < bounds.min || value > bounds.max) {
      errors.push(`${field} must be from ${bounds.min} to ${bounds.max}`);
      return undefined;
    }
    if (multiple > 1 && value % multiple !== 0) {
      errors.push(`${field} must be a multiple of ${multiple}`);
      return undefined;
    }
    return value;
  };

  const width = readWhole('width', limits.width, 8);
  const height = readWhole('height', limits.height, 8);
  if (width !== undefined && height !== undefined && width * height > limits.maxPixels) {
    errors.push(
      `${width} × ${height} is more pixels than a ${modelFamilyLabel(family)} model can take (${limits.maxPixels.toLocaleString()} at most)`,
    );
  }
  const steps = readWhole('steps', limits.steps);
  const clipSkip = readWhole('clipSkip', limits.clipSkip);
  const timeoutSeconds = readWhole('timeoutSeconds', limits.timeoutSeconds);

  const cfg = finiteNumber(input.cfg);
  if (cfg === undefined) errors.push('cfg must be a number');
  else if (cfg < limits.cfg.min || cfg > limits.cfg.max) {
    errors.push(`cfg must be from ${limits.cfg.min} to ${limits.cfg.max}`);
  }
  const denoise = finiteNumber(input.denoise);
  if (denoise === undefined) errors.push('denoise must be a number');
  else if (denoise < limits.denoise.min || denoise > limits.denoise.max) {
    errors.push(`denoise must be from ${limits.denoise.min} to ${limits.denoise.max}`);
  }

  const samplerName = text(input.samplerName) ?? '';
  if (!samplerName) errors.push('a sampler is required');
  else if (samplerName.length > 128) errors.push('the sampler name is too long');
  const scheduler = text(input.scheduler) ?? '';
  if (!scheduler) errors.push('a scheduler is required');
  else if (scheduler.length > 128) errors.push('the scheduler name is too long');

  const negativePrompt = text(input.negativePrompt) ?? '';
  if (negativePrompt.length > limits.negativePromptMax) {
    errors.push(`the negative prompt must be ${limits.negativePromptMax} characters or fewer`);
  }

  const { resources } = context;
  if (resources) {
    if (checkpoint && resources.checkpoints.length > 0 && !resources.checkpoints.includes(checkpoint)) {
      errors.push(
        `ComfyUI does not have "${checkpoint}" — it offers ${resources.checkpoints.length} checkpoint${
          resources.checkpoints.length === 1 ? '' : 's'
        }. Refresh the model list after adding one.`,
      );
    }
    if (vae && resources.vaes.length > 0 && !resources.vaes.includes(vae)) {
      errors.push(`ComfyUI does not have the VAE "${vae}"`);
    }
    if (samplerName && resources.samplers.length > 0 && !resources.samplers.includes(samplerName)) {
      errors.push(`this ComfyUI does not offer the sampler "${samplerName}"`);
    }
    if (scheduler && resources.schedulers.length > 0 && !resources.schedulers.includes(scheduler)) {
      errors.push(`this ComfyUI does not offer the scheduler "${scheduler}"`);
    }
  } else if (errors.length === 0) {
    warnings.push(
      'the ComfyUI model list could not be read, so this configuration is saved unverified and will be checked at generation time.',
    );
  }

  if (context.shape && !context.shape.supported) {
    warnings.push(
      `${context.shape.name} looks like a ${modelFamilyLabel(context.shape.family)} checkpoint, which this build cannot run; generations with it will stop with an explanation.`,
    );
  }
  if (context.shape?.family === 'sdxl' && clipSkip !== undefined && clipSkip > 2) {
    warnings.push('SDXL models normally use a clip skip of 0 to 2.');
  }

  if (errors.length > 0) {
    return { profile: current, errors, warnings };
  }

  const profile: ImageWorkflowProfile = {
    id: current.id,
    label,
    templateId: template?.id ?? current.templateId,
    checkpoint,
    vae,
    width: width as number,
    height: height as number,
    steps: steps as number,
    cfg: cfg as number,
    samplerName,
    scheduler,
    denoise: denoise as number,
    negativePrompt,
    clipSkip: clipSkip as number,
    timeoutSeconds: timeoutSeconds as number,
  };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).run(IMAGE_WORKFLOW_SETTINGS_KEY, JSON.stringify(profile), userId, at);
  return { profile, errors, warnings };
}

/** Keep a stored profile inside the bounds of a family, used when applying a suggestion. */
export function clampProfileToLimits(
  profile: ImageWorkflowProfile,
  limits: ImageWorkflowLimits,
): ImageWorkflowProfile {
  return {
    ...profile,
    width: clamp(roundTo(profile.width, 8), limits.width.min, limits.width.max),
    height: clamp(roundTo(profile.height, 8), limits.height.min, limits.height.max),
    steps: clamp(profile.steps, limits.steps.min, limits.steps.max),
    cfg: clamp(profile.cfg, limits.cfg.min, limits.cfg.max),
    denoise: clamp(profile.denoise, limits.denoise.min, limits.denoise.max),
    clipSkip: clamp(profile.clipSkip, limits.clipSkip.min, limits.clipSkip.max),
    timeoutSeconds: clamp(profile.timeoutSeconds, limits.timeoutSeconds.min, limits.timeoutSeconds.max),
  };
}
