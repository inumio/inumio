import type { AiConfig } from '../server/config.js';
import type { AiSettingOverrides } from './store.js';
import { effectiveAiSettings } from './store.js';

export interface McpRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const PROTOCOL = '2024-11-05';

export function mcpToken(config: AiConfig): string {
  return process.env.AI_MCP_TOKEN ?? config.mcpToken;
}

export function mcpEnabled(overrides: AiSettingOverrides): boolean {
  return overrides.AI_MCP_Enabled === true || overrides.AI_MCP_Enabled === 'true';
}

export function mcpStatus(config: AiConfig, settings: AiSettingOverrides): Record<string, unknown> {
  return {
    enabled: settings.AI_Enabled === true || config.enabled,
    model: config.model || 'default',
    search: {
      enabled: settings.AI_Web_Search_Enabled === true,
      configured: Boolean(config.searchKey),
    },
    image: {
      enabled: settings.AI_Image_Enabled === true || config.imageEnabled,
      configured: Boolean(config.imageBaseUrl),
    },
    room_gate: {
      default_enabled: settings.AI_Default_Enabled === true,
      default_gating: settings.AI_Default_Gating,
    },
    queue: { inflight: 0, limit: settings.AI_Max_Inflight },
  };
}

function error(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function result(id: unknown, value: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result: value };
}

export function handleMcp(
  body: McpRequest,
  config: AiConfig,
  settings: AiSettingOverrides,
  productVersion = 'inumio',
): { status: number; payload: Record<string, unknown> | null } {
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return { status: 400, payload: error(body.id, -32600, 'Invalid Request') };
  }
  const id = body.id;
  if (body.method === 'notifications/initialized') return { status: 202, payload: null };
  if (body.method === 'initialize') {
    return {
      status: 200,
      payload: result(id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'inumio-intelligence', version: productVersion },
      }),
    };
  }
  if (body.method === 'ping') return { status: 200, payload: result(id, {}) };
  if (body.method === 'tools/list') {
    return {
      status: 200,
      payload: result(id, {
        tools: [
          {
            name: 'ai_status',
            description:
              'What Inumio Intelligence can do right now: switches, model, search/image configuration and queue limit. Costs no completion.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      }),
    };
  }
  if (body.method === 'tools/call') {
    const params = body.params && typeof body.params === 'object' ? (body.params as { name?: unknown; arguments?: unknown }) : {};
    if (params.name !== 'ai_status') return { status: 200, payload: error(id, -32602, 'unknown tool: ' + String(params.name)) };
    return {
      status: 200,
      payload: result(id, {
        content: [{ type: 'text', text: JSON.stringify(mcpStatus(config, settings)) }],
        isError: false,
      }),
    };
  }
  return { status: 200, payload: error(id, -32601, 'Method not found: ' + body.method) };
}

export function mcpDenied(id: unknown = null, message = 'MCP endpoint is disabled or unauthorized'): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code: -32001, message } };
}

export function settingsForMcp(db: Parameters<typeof effectiveAiSettings>[0]): AiSettingOverrides {
  return effectiveAiSettings(db);
}
