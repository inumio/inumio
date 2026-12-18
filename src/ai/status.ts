import type { AiConfig } from '../server/config.js';

export interface AiEngineStatus {
  reachable: boolean;
  models: string[];
  error?: string;
}

export interface AiStatus {
  enabled: boolean;
  baseUrl: string;
  model: string;
  searchProvider: string;
  searchConfigured: boolean;
  searchEnabled: boolean;
  imageBaseUrl: string;
  imageEnabled: boolean;
  engine: AiEngineStatus;
}

/** Read-only status probe. Never returns keys. */
export async function probeAiStatus(config: AiConfig, fetchImpl: typeof fetch = fetch): Promise<AiStatus> {
  const engine: AiEngineStatus = { reachable: false, models: [] };
  const result: AiStatus = {
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    model: config.model,
    searchProvider: config.searchProvider,
    searchConfigured: config.searchKey.length > 0,
    searchEnabled: config.searchEnabled,
    imageBaseUrl: config.imageBaseUrl,
    imageEnabled: config.imageEnabled,
    engine,
  };
  try {
    const response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      result.engine.error = `HTTP ${response.status}`;
      return result;
    }
    const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
    result.engine.reachable = true;
    result.engine.models = (payload.data ?? [])
      .map((entry) => (typeof entry.id === 'string' ? entry.id : ''))
      .filter(Boolean)
      .slice(0, 20);
    if ((!result.model || result.model === 'default') && result.engine.models[0]) {
      result.model = result.engine.models[0];
    }
  } catch (error) {
    result.engine.error = error instanceof Error ? error.name : 'unreachable';
  }
  return result;
}
