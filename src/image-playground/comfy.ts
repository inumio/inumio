import { networkFailureDetail } from './network.js';
import type {
  CheckpointShape,
  ComfyResources,
  ModelFamily,
  RecommendedSettings,
  ShapeSource,
} from '../shared/image-playground.js';

/**
 * Reading a ComfyUI server: which checkpoints, VAEs, samplers and schedulers it offers,
 * and what shape a checkpoint file has. Everything here is a read of the server's own
 * answers, and every read that could not be answered is reported in `issues` or in a
 * shape warning. Nothing in this module invents a model name.
 */

export const DEFAULT_NEGATIVE_PROMPT =
  'blurry, low resolution, text, letters, watermark, signature';

const RESOURCE_TTL_MS = 5 * 60_000;
const SHAPE_TTL_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

export class ComfyDiscoveryError extends Error {
  readonly endpoint: string;
  readonly detail: string;
  readonly status?: number;

  constructor(endpoint: string, detail: string, status?: number) {
    super(`${endpoint} — ${detail}`);
    this.name = 'ComfyDiscoveryError';
    this.endpoint = endpoint;
    this.detail = detail;
    this.status = status;
  }
}

interface NumericRange {
  min: number;
  max: number;
  step: number;
}

type InputSpec = { kind: 'enum'; values: string[] } | { kind: 'range'; range: NumericRange } | { kind: 'unknown' };

/**
 * ComfyUI node input specs come in three historical shapes: `["INT", {min, max, step}]`,
 * `[1, 10000, 1]`, and `(["a", "b"], {})`. All three are read here so an older server
 * still bounds the knobs instead of leaving them unbounded.
 */
function parseInputSpec(spec: unknown): InputSpec {
  if (!Array.isArray(spec)) return { kind: 'unknown' };
  const [first, second] = spec;
  if (Array.isArray(first)) {
    if (first.length > 0 && first.every((value) => typeof value === 'string')) {
      return { kind: 'enum', values: first as string[] };
    }
    if (
      first.length >= 3 &&
      first.slice(0, 3).every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      const [min, max, step] = first.slice(0, 3) as [number, number, number];
      return { kind: 'range', range: { min, max, step: step > 0 ? step : 1 } };
    }
    return { kind: 'unknown' };
  }
  if (second && typeof second === 'object' && !Array.isArray(second)) {
    const options = second as Record<string, unknown>;
    if (typeof options.min === 'number' && typeof options.max === 'number') {
      return {
        kind: 'range',
        range: {
          min: options.min,
          max: options.max,
          step: typeof options.step === 'number' && options.step > 0 ? options.step : 1,
        },
      };
    }
  }
  /**
   * The shape ComfyUI used before it named its types: the bounds come first and the step
   * rides in a trailing options block, which may be missing entirely.
   */
  if (typeof first === 'number' && typeof second === 'number') {
    if (!Number.isFinite(first) || !Number.isFinite(second)) return { kind: 'unknown' };
    const trailing = spec[2];
    const options =
      trailing && typeof trailing === 'object' && !Array.isArray(trailing)
        ? (trailing as Record<string, unknown>)
        : undefined;
    const step = typeof options?.step === 'number' && options.step > 0 ? options.step : 1;
    return { kind: 'range', range: { min: Math.min(first, second), max: Math.max(first, second), step } };
  }
  return { kind: 'unknown' };
}

function nodeInputs(info: unknown): Record<string, unknown> {
  if (!info || typeof info !== 'object') return {};
  const input = (info as Record<string, unknown>).input;
  if (!input || typeof input !== 'object') return {};
  const record = input as Record<string, unknown>;
  const required =
    record.required && typeof record.required === 'object' && !Array.isArray(record.required)
      ? (record.required as Record<string, unknown>)
      : {};
  const optional =
    record.optional && typeof record.optional === 'object' && !Array.isArray(record.optional)
      ? (record.optional as Record<string, unknown>)
      : {};
  return { ...optional, ...required };
}

function specFor(classInfo: unknown, field: string): InputSpec {
  const inputs = nodeInputs(classInfo);
  const spec = inputs[field];
  if (Array.isArray(spec) && spec.length === 0) return { kind: 'enum', values: [] };
  return parseInputSpec(spec);
}

function enumValues(classInfo: unknown, field: string): string[] {
  const spec = specFor(classInfo, field);
  return spec.kind === 'enum' ? spec.values : [];
}

function numericRange(classInfo: unknown, field: string): NumericRange | undefined {
  const spec = specFor(classInfo, field);
  return spec.kind === 'range' ? spec.range : undefined;
}

async function fetchJsonObject(
  base: string,
  path: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ComfyDiscoveryError(path, networkFailureDetail(error));
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ComfyDiscoveryError(path, `answered HTTP ${response.status}`, response.status);
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new ComfyDiscoveryError(path, 'answered with something that is not JSON');
  }
}

function normalizeBase(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new ComfyDiscoveryError('/object_info', 'the ComfyUI URL is not configured');
  return base;
}

/**
 * Ask ComfyUI what it can do. A class it does not advertise is reported as an issue
 * rather than returning an empty list, because an empty dropdown and a missing node are
 * different problems for the admin.
 */
export async function fetchComfyResources(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ComfyResources> {
  const base = normalizeBase(baseUrl);
  const endpoints = {
    checkpoint: '/object_info/CheckpointLoaderSimple',
    vae: '/object_info/VAELoader',
    sampler: '/object_info/KSampler',
    latent: '/object_info/EmptyLatentImage',
  } as const;
  type EndpointKey = keyof typeof endpoints;
  const results = await Promise.all(
    (Object.keys(endpoints) as EndpointKey[]).map(async (key) => {
      const path = endpoints[key];
      try {
        return { key, path, value: await fetchJsonObject(base, path, fetchImpl, timeoutMs) };
      } catch (error) {
        return { key, path, error };
      }
    }),
  );
  const failures = results.filter((entry) => entry.error !== undefined);
  if (failures.length === results.length) {
    const first = failures[0];
    const reason = first?.error;
    throw reason instanceof ComfyDiscoveryError
      ? reason
      : new ComfyDiscoveryError('/object_info', networkFailureDetail(reason));
  }

  const issues: string[] = [];
  const classInfo = (key: EndpointKey, className: string): unknown | undefined => {
    const entry = results.find((candidate) => candidate.key === key);
    if (!entry) return undefined;
    if (entry.error !== undefined) {
      issues.push(
        `${entry.path} ${
          entry.error instanceof ComfyDiscoveryError
            ? entry.error.detail
            : networkFailureDetail(entry.error)
        }.`,
      );
      return undefined;
    }
    const info = unwrapClass(entry.value, className);
    if (info === undefined) {
      issues.push(
        `${entry.path} answered without a ${className} definition, so this ComfyUI does not offer it.`,
      );
    }
    return info;
  };

  const checkpointInfo = classInfo('checkpoint', 'CheckpointLoaderSimple');
  const vaeInfo = classInfo('vae', 'VAELoader');
  const samplerInfo = classInfo('sampler', 'KSampler');
  const latentInfo = classInfo('latent', 'EmptyLatentImage');

  const checkpoints = enumValues(checkpointInfo, 'ckpt_name');
  const vaes = enumValues(vaeInfo, 'vae_name');
  const samplers = enumValues(samplerInfo, 'sampler_name');
  const schedulers = enumValues(samplerInfo, 'scheduler');
  if (checkpointInfo !== undefined && checkpoints.length === 0) {
    issues.push('ComfyUI reports no checkpoints in its models/checkpoints folder.');
  }
  if (samplerInfo !== undefined && samplers.length === 0) {
    issues.push('ComfyUI reports no samplers on its KSampler node.');
  }

  return {
    checkpoints,
    vaes,
    samplers,
    schedulers,
    ranges: {
      steps: numericRange(samplerInfo, 'steps'),
      cfg: numericRange(samplerInfo, 'cfg'),
      denoise: numericRange(samplerInfo, 'denoise'),
      width: numericRange(latentInfo, 'width'),
      height: numericRange(latentInfo, 'height'),
    },
    issues,
    fetchedAt: new Date().toISOString(),
  };
}

/** `/object_info/{class}` answers `{ ClassName: {...} }`, or `{}` for an unknown class. */
function unwrapClass(payload: unknown, className: string): unknown | undefined {
  if (payload === undefined) return undefined;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const entry = (payload as Record<string, unknown>)[className];
  return entry && typeof entry === 'object' ? entry : undefined;
}

const FAMILY_LABELS: Record<ModelFamily, string> = {
  sdxl: 'SDXL',
  sd15: 'SD 1.5',
  sd2: 'SD 2',
  flux: 'Flux',
  sd3: 'SD 3',
  unknown: 'unknown family',
};

export function modelFamilyLabel(family: ModelFamily): string {
  return FAMILY_LABELS[family];
}

const NATIVE: Record<ModelFamily, { width: number; height: number }> = {
  sdxl: { width: 1024, height: 1024 },
  sd15: { width: 512, height: 512 },
  sd2: { width: 768, height: 768 },
  flux: { width: 1024, height: 1024 },
  sd3: { width: 1024, height: 1024 },
  unknown: { width: 1024, height: 1024 },
};

/** Families this build can actually run with its KSampler graph. */
const SUPPORTED_FAMILIES: readonly ModelFamily[] = ['sdxl', 'sd15', 'sd2'];

const ARCH_PATTERNS: Array<[RegExp, ModelFamily]> = [
  [/stable[-_ ]?diffusion[-_ ]?3|sd[-_ ]?3[-_ ]?(medium|large|tiny)/i, 'sd3'],
  [/flux/i, 'flux'],
  [/stable[-_ ]?diffusion[-_ ]?xl|sdxl/i, 'sdxl'],
  [/stable[-_ ]?diffusion[-_ ]?v?2/i, 'sd2'],
  [/stable[-_ ]?diffusion[-_ ]?v?1|sd[-_ ]?1[-_ ]?5/i, 'sd15'],
];

const NAME_PATTERNS: Array<[RegExp, ModelFamily]> = [
  [/flux/i, 'flux'],
  [/\bsd[-_ ]?3\b|stable[-_ ]?diffusion[-_ ]?3/i, 'sd3'],
  [/sdxl|\bxl\b|realvis|juggernaut|pony|illustrious|animagine|dreamxl|samaritan/i, 'sdxl'],
  [/\bsd[-_ ]?1[-_ ]?5\b|sd[-_ ]?15|v1[-_ ]?5|1[._]5|absolutereality|absolute[-_ ]?reality|dreamshaper|openjourney|inkpunk/i, 'sd15'],
  [/\bv2[-_ ]?(768|base)\b/i, 'sd2'],
];

function familyFromArchitecture(value: string): ModelFamily | null {
  for (const [pattern, family] of ARCH_PATTERNS) if (pattern.test(value)) return family;
  return null;
}

function familyFromName(value: string): ModelFamily | null {
  for (const [pattern, family] of NAME_PATTERNS) if (pattern.test(value)) return family;
  return null;
}

function parseResolution(value: string): { width: number; height: number } | null {
  const match = /(\d{2,5})\s*[x×]\s*(\d{2,5})/i.exec(value.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 64 || height < 64 || width > 4096 || height > 4096) return null;
  return { width, height };
}

function shapeFor(
  name: string,
  family: ModelFamily,
  source: ShapeSource,
  warnings: string[],
  title?: string,
  native?: { width: number; height: number },
): CheckpointShape {
  const fallback = native ?? NATIVE[family];
  const supported = SUPPORTED_FAMILIES.includes(family);
  if (!supported) {
    warnings.push(
      family === 'unknown'
        ? 'the shape of this checkpoint could not be detected, so the settings are not checked against a model family.'
        : `${FAMILY_LABELS[family]} checkpoints need a graph this build does not ship, so generation will fail.`,
    );
  }
  return {
    name,
    family,
    width: fallback.width,
    height: fallback.height,
    supported,
    source,
    ...(title ? { title } : {}),
    warnings,
  };
}

/**
 * Read one checkpoint's own header through ComfyUI's `/view_metadata` route, which
 * returns the safetensors metadata block without transferring the weights. A file with
 * no metadata (a `.ckpt`, or an untagged export) falls back to its name, and the shape
 * says which of the two it is.
 */
export async function inspectCheckpoint(
  baseUrl: string,
  name: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<CheckpointShape> {
  const base = normalizeBase(baseUrl);
  const trimmed = name.trim();
  if (!trimmed) return shapeFor('', 'unknown', 'none', ['no checkpoint is selected.']);
  const warnings: string[] = [];
  let metadata: Record<string, unknown> | undefined;
  try {
    const payload = await fetchJsonObject(
      base,
      `/view_metadata/checkpoints?filename=${encodeURIComponent(trimmed)}`,
      fetchImpl,
      timeoutMs,
    );
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      metadata = payload as Record<string, unknown>;
    }
  } catch (error) {
    if (error instanceof ComfyDiscoveryError && error.status === 404) {
      // No safetensors metadata: normal for .ckpt files and untagged exports.
    } else {
      warnings.push(
        `the checkpoint header could not be read (${
          error instanceof ComfyDiscoveryError ? error.message : networkFailureDetail(error)
        }), so its shape is inferred from the file name.`,
      );
    }
  }

  const text = (key: string): string | undefined => {
    const value = metadata?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const architecture = text('modelspec.architecture');
  const title = text('modelspec.title');
  const declaredResolution = text('modelspec.resolution');

  let family: ModelFamily | null = architecture ? familyFromArchitecture(architecture) : null;
  let source: ShapeSource = 'metadata';
  if (!family) {
    if (architecture) {
      warnings.push(
        `this checkpoint declares an unrecognised architecture (${architecture}), so its shape is inferred from the file name.`,
      );
    }
    family = familyFromName(trimmed);
    source = 'filename';
  }
  if (!family) {
    source = metadata && architecture ? 'metadata' : 'none';
    return shapeFor(trimmed, 'unknown', source, warnings, title);
  }

  const native = declaredResolution ? parseResolution(declaredResolution) ?? undefined : undefined;
  if (native && source === 'metadata') {
    return shapeFor(trimmed, family, source, warnings, title, native);
  }
  return shapeFor(trimmed, family, source, warnings, title);
}

interface FamilyDefaults {
  steps: number;
  cfg: number;
  samplers: string[];
  schedulers: string[];
  clipSkip: number;
}

const FAMILY_DEFAULTS: Record<ModelFamily, FamilyDefaults> = {
  sdxl: { steps: 30, cfg: 7, samplers: ['dpmpp_2m', 'euler_a'], schedulers: ['karras', 'normal'], clipSkip: 0 },
  sd15: { steps: 25, cfg: 7, samplers: ['euler_a', 'dpmpp_2m'], schedulers: ['normal', 'karras'], clipSkip: 2 },
  sd2: { steps: 30, cfg: 7, samplers: ['euler_a', 'dpmpp_2m'], schedulers: ['normal', 'karras'], clipSkip: 1 },
  flux: { steps: 28, cfg: 3.5, samplers: ['euler', 'dpmpp_2m'], schedulers: ['simple', 'karras'], clipSkip: 0 },
  sd3: { steps: 30, cfg: 4.5, samplers: ['euler', 'dpmpp_2m'], schedulers: ['simple', 'karras'], clipSkip: 0 },
  unknown: { steps: 30, cfg: 7, samplers: ['dpmpp_2m', 'euler_a'], schedulers: ['karras', 'normal'], clipSkip: 0 },
};

/**
 * Values this family is normally sampled with, restricted to what the server actually
 * offers. A recommendation never names a sampler the server has not advertised.
 */
export function recommendFor(
  shape: CheckpointShape,
  resources: ComfyResources | null,
): RecommendedSettings {
  const defaults = FAMILY_DEFAULTS[shape.family];
  const warnings = [...shape.warnings];
  const pick = (
    preferred: string[],
    offered: string[],
    label: string,
  ): { value: string; warned: boolean } => {
    if (offered.length === 0) return { value: preferred[0] ?? '', warned: false };
    const match = preferred.find((name) => offered.includes(name));
    if (match) return { value: match, warned: false };
    const fallback = offered[0] ?? '';
    warnings.push(
      `this ComfyUI does not offer a ${label} this family prefers, so ${fallback} is recommended instead.`,
    );
    return { value: fallback, warned: true };
  };
  const sampler = pick(defaults.samplers, resources?.samplers ?? [], 'sampler');
  const scheduler = pick(defaults.schedulers, resources?.schedulers ?? [], 'scheduler');
  return {
    width: shape.width,
    height: shape.height,
    steps: defaults.steps,
    cfg: defaults.cfg,
    samplerName: sampler.value,
    scheduler: scheduler.value,
    clipSkip: defaults.clipSkip,
    negativePrompt: DEFAULT_NEGATIVE_PROMPT,
    warnings,
  };
}

/* ------------------------------------------------------------------ caches */

interface CacheEntry<T> {
  value: T;
  at: number;
}

const resourceCache = new Map<string, CacheEntry<ComfyResources>>();
const shapeCache = new Map<string, CacheEntry<CheckpointShape>>();
const inflight = new Map<string, Promise<unknown>>();
/** A failed read is remembered briefly so a down ComfyUI is not re-probed per request. */
const failureCache = new Map<string, CacheEntry<string>>();
const FAILURE_TTL_MS = 30_000;

function cacheKey(kind: string, baseUrl: string, extra = ''): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return extra ? `${kind}:${base}:${extra}` : `${kind}:${base}`;
}

function unexpired<T>(cache: Map<string, CacheEntry<T>>, key: string, ttlMs: number): T | undefined {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < ttlMs ? hit.value : undefined;
}

/** A cached answer, if there is one. Never reaches the network. */
export function peekResources(baseUrl: string): ComfyResources | null {
  return unexpired(resourceCache, cacheKey('resources', baseUrl), RESOURCE_TTL_MS) ?? null;
}

export function peekShape(baseUrl: string, name: string): CheckpointShape | null {
  return unexpired(shapeCache, cacheKey('shape', baseUrl, name.trim()), SHAPE_TTL_MS) ?? null;
}

function waitWithin(budgetMs: number): Promise<'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), budgetMs);
    timer.unref?.();
  });
}

export interface ComfyReadResult<T> {
  value: T | null;
  /** Empty on success; otherwise what the admin or the playground should be told. */
  detail: string;
}

/**
 * Read through the cache with a time budget. A cold read continues in the background and
 * lands in the cache, so the next request is served from it; the caller never waits on a
 * server that is not answering, and never has to guess why.
 */
async function readWithin<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  ttlMs: number,
  budgetMs: number,
  options: ComfyReadOptions,
  load: () => Promise<T>,
): Promise<ComfyReadResult<T>> {
  if (options.refresh !== true) {
    const hit = unexpired(cache, key, ttlMs);
    if (hit !== undefined) return { value: hit, detail: '' };
    const failure = unexpired(failureCache, key, FAILURE_TTL_MS);
    if (failure !== undefined) return { value: null, detail: failure };
  }
  const pending = load();
  // The background read must not become an unhandled rejection when the budget expires.
  pending.catch(() => undefined);
  const winner = await Promise.race([
    pending.then(
      (value): { kind: 'ok'; value: T } => ({ kind: 'ok', value }),
      (error: unknown): { kind: 'error'; error: unknown } => ({ kind: 'error', error }),
    ),
    waitWithin(budgetMs).then(() => ({ kind: 'timeout' as const })),
  ]);
  if (winner.kind === 'ok') {
    failureCache.delete(key);
    return { value: winner.value, detail: '' };
  }
  if (winner.kind === 'error') {
    const detail =
      winner.error instanceof ComfyDiscoveryError
        ? winner.error.message
        : `the model list could not be read — ${networkFailureDetail(winner.error)}`;
    failureCache.set(key, { value: detail, at: Date.now() });
    return { value: null, detail };
  }
  return { value: null, detail: 'ComfyUI has not answered the model list request yet.' };
}

export function resourcesWithin(
  baseUrl: string,
  budgetMs: number,
  options: ComfyReadOptions = {},
): Promise<ComfyReadResult<ComfyResources>> {
  const key = cacheKey('resources', baseUrl);
  return readWithin<ComfyResources>(resourceCache, key, RESOURCE_TTL_MS, budgetMs, options, () =>
    cachedResources(baseUrl, options),
  );
}

export function shapesWithin(
  baseUrl: string,
  name: string,
  budgetMs: number,
  options: ComfyReadOptions = {},
): Promise<ComfyReadResult<CheckpointShape>> {
  const key = cacheKey('shape', baseUrl, name.trim());
  return readWithin<CheckpointShape>(shapeCache, key, SHAPE_TTL_MS, budgetMs, options, () =>
    cachedShape(baseUrl, name, options),
  );
}

function deduped<T>(
  key: string,
  ttlMs: number,
  cache: Map<string, CacheEntry<T>>,
  bypass: boolean,
  load: () => Promise<T>,
): Promise<T> {
  const hit = cache.get(key);
  if (!bypass && hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.value);
  const running = inflight.get(key);
  if (running && !bypass) return running as Promise<T>;
  const promise = load()
    .then((value) => {
      cache.set(key, { value, at: Date.now() });
      return value;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export interface ComfyReadOptions {
  refresh?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function cachedResources(baseUrl: string, options: ComfyReadOptions = {}): Promise<ComfyResources> {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return deduped(
    `resources:${base}`,
    RESOURCE_TTL_MS,
    resourceCache,
    options.refresh === true,
    () => fetchComfyResources(base, options.fetchImpl ?? fetch, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  );
}

export function cachedShape(
  baseUrl: string,
  name: string,
  options: ComfyReadOptions = {},
): Promise<CheckpointShape> {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return deduped(
    `shape:${base}:${name.trim()}`,
    SHAPE_TTL_MS,
    shapeCache,
    options.refresh === true,
    () => inspectCheckpoint(base, name, options.fetchImpl ?? fetch, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  );
}

/** Drop the cached lists, for example after a generation says the model disappeared. */
export function invalidateComfyResources(baseUrl: string): void {
  const base = baseUrl.trim().replace(/\/+$/, '');
  resourceCache.delete(`resources:${base}`);
  failureCache.delete(`resources:${base}`);
  for (const key of [...shapeCache.keys()]) {
    if (key.startsWith(`shape:${base}:`)) shapeCache.delete(key);
  }
  for (const key of [...failureCache.keys()]) {
    if (key.startsWith(`shape:${base}:`)) failureCache.delete(key);
  }
}

export function clearComfyCaches(): void {
  resourceCache.clear();
  shapeCache.clear();
  inflight.clear();
  failureCache.clear();
}
