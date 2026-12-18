import type { AiConfig } from '../server/config.js';

export type FieldVerdict = 'valid' | 'invalid' | 'unknown' | 'empty';

export interface FieldCheck {
  verdict: FieldVerdict;
  detail: string;
  status?: number;
  ms: number;
}

interface Probe {
  answered: boolean;
  status: number;
  ms: number;
  data?: unknown;
  error?: string;
}

async function probe(url: string, key: string | undefined, fetchImpl: typeof fetch): Promise<Probe> {
  const started = Date.now();
  try {
    const response = await fetchImpl(url, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    return { answered: true, status: response.status, ms: Date.now() - started, data };
  } catch (error) {
    return {
      answered: false,
      status: 0,
      ms: Date.now() - started,
      error: error instanceof Error ? error.name : 'no answer',
    };
  }
}

function trimBase(value: string): string {
  return value.replace(/\/+$/, '');
}

function modelsUrl(base: string): string {
  const value = trimBase(base);
  return /\/v\d+$/.test(value) ? `${value}/models` : `${value}/v1/models`;
}

function healthUrl(base: string): string {
  return `${trimBase(base).replace(/\/v\d+$/, '')}/health`;
}

function urlProblem(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'This is not an http:// or https:// URL.';
    if (url.search || url.hash) return 'A base URL must not carry a query string or a fragment.';
    return undefined;
  } catch {
    return 'This is not a valid URL.';
  }
}

function modelIds(data: unknown): string[] {
  if (!data || typeof data !== 'object') return [];
  const entries = (data as { data?: unknown }).data;
  if (!Array.isArray(entries)) return [];
  return entries
    .map((entry) => (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'
      ? String((entry as { id: string }).id)
      : ''))
    .filter(Boolean);
}

function engineModel(health: unknown): string {
  if (!health || typeof health !== 'object') return '';
  const body = health as Record<string, unknown>;
  return typeof body.model === 'string' ? body.model : '';
}

export interface ValidateInput {
  field: string;
  value?: string;
  baseUrl?: string;
  apiKey?: string;
  imageBaseUrl?: string;
}

/** The form checks, against the dirty form values. Never echoes a key. */
export async function validateAiField(
  config: AiConfig,
  input: ValidateInput,
  fetchImpl: typeof fetch = fetch,
): Promise<FieldCheck> {
  const base = String(input.baseUrl ?? config.baseUrl).replace(/\/+$/, '');
  const value = String(input.value ?? '');
  const key = String(input.apiKey || config.apiKey);
  const image = String(input.imageBaseUrl ?? config.imageBaseUrl).replace(/\/+$/, '');

  if (input.field === 'AI_Base_URL') {
    if (!value) return { verdict: 'empty', detail: 'No base URL — the engine is not configured.', ms: 0 };
    const problem = urlProblem(value);
    if (problem) return { verdict: 'invalid', detail: problem, ms: 0 };
    const health = await probe(healthUrl(value), undefined, fetchImpl);
    const models = await probe(modelsUrl(value), key || undefined, fetchImpl);
    if (health.answered && health.status >= 200 && health.status < 300) {
      return { verdict: 'valid', detail: `The engine answered /health in ${health.ms} ms.`, status: health.status, ms: health.ms };
    }
    if (models.answered && models.status >= 200 && models.status < 300) {
      return { verdict: 'valid', detail: `The engine answered /v1/models in ${models.ms} ms.`, status: models.status, ms: models.ms };
    }
    return {
      verdict: 'invalid',
      detail: health.answered
        ? `The engine answered /health with HTTP ${health.status} and /v1/models with HTTP ${models.status}.`
        : `No answer from /health or /v1/models — ${health.error ?? models.error ?? 'the connection failed'}.`,
      status: health.status || models.status,
      ms: Math.max(health.ms, models.ms),
    };
  }

  if (input.field === 'AI_API_Key') {
    const fromConfig = Boolean(config.apiKey) && !input.apiKey;
    if (!key) return { verdict: 'empty', detail: 'No key here and no saved or environment key — /v1/models answers 401 without a bearer.', status: 401, ms: 0 };
    const models = await probe(modelsUrl(base), key, fetchImpl);
    if (!models.answered) {
      return { verdict: 'unknown', detail: `The engine did not answer, so the key could not be checked: ${models.error ?? 'no response'}.`, status: 0, ms: models.ms };
    }
    const which = fromConfig ? 'the key in force' : 'the key in the form';
    if (models.status === 200) {
      return { verdict: 'valid', detail: `${which}: /v1/models answered 200 in ${models.ms} ms.`, status: 200, ms: models.ms };
    }
    if (models.status === 401 || models.status === 403) {
      return { verdict: 'invalid', detail: `The engine rejected ${which}: /v1/models answered ${models.status}.`, status: models.status, ms: models.ms };
    }
    if (models.status === 404) {
      return { verdict: 'invalid', detail: 'The engine answered 404 at /v1/models — this base URL is not an OpenAI-compatible engine.', status: 404, ms: models.ms };
    }
    return { verdict: 'unknown', detail: `The engine answered ${models.status}, so the key could not be checked.`, status: models.status, ms: models.ms };
  }

  if (input.field === 'AI_Model') {
    const health = await probe(healthUrl(base), undefined, fetchImpl);
    const models = await probe(modelsUrl(base), key || undefined, fetchImpl);
    const ids = modelIds(models.data);
    const loaded = engineModel(health.data);
    if (!value) return { verdict: 'empty', detail: 'No model chosen here — the app uses the configured default.', ms: Math.max(health.ms, models.ms) };
    if (!models.answered) {
      return { verdict: 'unknown', detail: 'The engine did not list any models, so this name could not be checked.', status: 0, ms: models.ms };
    }
    if (value === 'default') {
      return loaded
        ? { verdict: 'valid', detail: `\`default\` is an alias the engine resolves to ${loaded}.`, status: 200, ms: models.ms }
        : { verdict: 'unknown', detail: 'The engine did not name its loaded model, so the default could not be resolved.', status: models.status, ms: models.ms };
    }
    if (ids.includes(value)) {
      return { verdict: 'valid', detail: 'The engine advertises this model in /v1/models.', status: models.status, ms: models.ms };
    }
    if (loaded && loaded === value) {
      return { verdict: 'valid', detail: 'This is the model /health says the engine has loaded.', status: health.status, ms: health.ms };
    }
    if (ids.length === 0) {
      return { verdict: 'unknown', detail: 'The engine did not list any models, so this name could not be checked.', status: models.status, ms: models.ms };
    }
    return { verdict: 'invalid', detail: `Not in /v1/models (${ids.join(', ')}) — the engine may refuse this model id.`, status: models.status, ms: models.ms };
  }

  if (input.field === 'AI_Image_Base_URL') {
    if (!image) return { verdict: 'empty', detail: 'No image base URL — ComfyUI is not configured.', ms: 0 };
    const problem = urlProblem(image);
    if (problem) return { verdict: 'invalid', detail: problem, ms: 0 };
    const stats = await probe(`${trimBase(image)}/system_stats`, undefined, fetchImpl);
    if (stats.answered && stats.status >= 200 && stats.status < 300) {
      return { verdict: 'valid', detail: `ComfyUI answered /system_stats in ${stats.ms} ms.`, status: stats.status, ms: stats.ms };
    }
    if (!stats.answered) {
      return { verdict: 'invalid', detail: `No answer from ComfyUI at /system_stats — ${stats.error ?? 'the connection failed'}.`, status: 0, ms: stats.ms };
    }
    return { verdict: 'invalid', detail: `ComfyUI answered ${stats.status} at /system_stats.`, status: stats.status, ms: stats.ms };
  }

  return { verdict: 'unknown', detail: `Unknown field: ${input.field}`, ms: 0 };
}
