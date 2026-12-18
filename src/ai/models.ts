import type { AiConfig } from '../server/config.js';
import { listModels } from './engine.js';

export interface AdminModelState {
  models: string[];
  engineModel: string;
  configuredModel: string;
  effectiveModel: string;
  selection: string;
  source: 'selection' | 'default';
  reachable: boolean;
  detail: string;
}

function rootOf(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v\d+$/, '');
}

/** The live model list and what the engine says it has loaded. No key leaves. */
export async function adminModelState(
  config: AiConfig,
  selection: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AdminModelState> {
  let models: string[] = [];
  let engineModel = '';
  let reachable = false;
  let detail = '';
  try {
    models = await listModels(config, fetchImpl);
    reachable = true;
  } catch (error) {
    detail = error instanceof Error ? error.message : 'the engine did not answer';
  }
  try {
    const response = await fetchImpl(`${rootOf(config.baseUrl)}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const body = (await response.json()) as { model?: unknown };
      if (typeof body.model === 'string') engineModel = body.model;
      reachable = true;
    }
  } catch {
    // The list already carries the failure detail when both fail.
  }
  if (engineModel && !models.includes(engineModel)) models = [engineModel, ...models];
  const configured = config.model;
  let effective = selection || configured;
  if (!effective || effective === 'default') effective = engineModel || models[0] || '';
  return {
    models,
    engineModel,
    configuredModel: configured,
    effectiveModel: effective,
    selection,
    source: selection ? 'selection' : 'default',
    reachable,
    detail,
  };
}
