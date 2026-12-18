import type { AiConfig } from '../server/config.js';
import { SettingsReader, defaultSettings } from './settings.js';
import { applyRoomTemperature, buildChatRequest, resolveSampler } from './sampling.js';
import { withEngineSlot } from './queue.js';

export type ChatContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

/**
 * One call the engine asked us to run, normalised. `arguments` stays a JSON
 * **string**, because that is what the live engine sends; a server that sends
 * an object is stringified here so the loop has one shape to read.
 */
export interface EngineToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** The assistant turn that carries calls, in the shape the engine accepted back. */
export interface EngineToolTurn {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ChatContent | null;
  tool_calls?: EngineToolTurn[];
  tool_call_id?: string;
}

export interface EngineAnswer {
  content: string;
  model: string;
  reasoning?: string;
  /** Empty unless the engine answered with calls and the request declared tools. */
  toolCalls: EngineToolCall[];
}

/**
 * Copy the messages without their inline image parts and the `Image N — source`
 * labels that pair with them. Returns undefined when there is no image to drop.
 */
export function withoutVisionImages(messages: ChatMessage[]): ChatMessage[] | undefined {
  let changed = false;
  const out = messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const kept = message.content.filter((part) => {
      if (part.type === 'image_url') return false;
      return !(part.type === 'text' && /^Image \d+ — /.test(part.text));
    });
    if (kept.length === message.content.length) return message;
    changed = true;
    const content: ChatContent =
      kept.length === 0
        ? ''
        : kept.every((part) => part.type === 'text')
          ? kept.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
          : kept;
    return { ...message, content };
  });
  return changed ? out : undefined;
}

export function settingsReader(overrides: Record<string, unknown> = {}): SettingsReader {
  const defaults = defaultSettings();
  return new SettingsReader({
    get: (id) => overrides[id] ?? defaults[id],
    env: (name) => process.env[name],
  });
}

export async function listModels(
  config: AiConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/models`, {
    headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`engine models HTTP ${response.status}`);
  const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
  return (payload.data ?? [])
    .map((entry) => (typeof entry.id === 'string' ? entry.id : ''))
    .filter(Boolean);
}

export async function resolveModel(
  config: AiConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (config.model && config.model !== 'default') return config.model;
  const models = await listModels(config, fetchImpl);
  const first = models[0];
  if (!first) throw new Error('the engine advertises no model');
  return first;
}

export async function askEngine(
  config: AiConfig,
  messages: ChatMessage[],
  options: {
    overrides?: Record<string, unknown>;
    fetchImpl?: typeof fetch;
    roomTemp?: number | null;
    modelOverride?: string;
    /**
     * Tool declarations for this request. Absent or empty means the engine was
     * offered no tool, which is what makes a `tool_calls` reply meaningful: the
     * live probe recorded the same engine answering a tool-less request with a
     * call to a tool it had never been given.
     */
    tools?: unknown[];
    /**
     * Retry an image-load rejection once without the inline images. The setup wizard's
     * vision check turns this off so a rejection is reported instead of hidden.
     */
    visionRetry?: boolean;
  } = {},
): Promise<EngineAnswer> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const reader = settingsReader(options.overrides);
  const sampler = applyRoomTemperature(await resolveSampler(reader), options.roomTemp);
  const model = options.modelOverride || (await resolveModel(config, fetchImpl));
  const maxTokens = await reader.getInt('AI_Max_Tokens_Out');
  const ceiling = await reader.getInt('AI_Max_Tokens_Out_Ceiling');
  const effort = await reader.getString('AI_Reasoning_Effort_Default');
  const maxInflight = await reader.getInt('AI_Max_Inflight');
  const waitSeconds = await reader.getInt('AI_Queue_Wait_Seconds');
  const body = buildChatRequest({
    messages,
    model,
    sampler,
    maxTokens,
    ceiling,
    reasoningEffort: effort,
    thinking: true,
    stream: false,
    tools: options.tools,
  });
  return withEngineSlot(maxInflight, waitSeconds * 1000, async () => {
    const timeoutMs = Math.max(30_000, (await reader.getInt('AI_Timeout_Seconds')) * 1000);
    const send = (payloadMessages: ChatMessage[]): Promise<Response> =>
      fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: JSON.stringify({ ...body, messages: payloadMessages }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    let response = await send(messages);
    if (!response.ok) {
      let detail = await response.text().catch(() => '');
      if (
        response.status === 400 &&
        options.visionRetry !== false &&
        /Failed to load image or audio file/i.test(detail)
      ) {
        const stripped = withoutVisionImages(messages);
        if (stripped) {
          console.warn(
            'vision: engine could not load an inline image; retrying the turn without images',
          );
          response = await send(stripped);
          if (!response.ok) detail = await response.text().catch(() => '');
        }
      }
      if (!response.ok) {
        throw new Error(
          `engine HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
        );
      }
    }
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: unknown;
          reasoning_content?: unknown;
          tool_calls?: unknown;
        };
        finish_reason?: string;
      }>;
    };
    const choice = payload.choices?.[0];
    const content = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
    const reasoning =
      typeof choice?.message?.reasoning_content === 'string'
        ? choice.message.reasoning_content
        : undefined;
    const toolCalls = parseToolCalls(choice?.message?.tool_calls);
    // A tool-call turn deliberately carries `content: null`; calling that an empty
    // answer is what would break the search loop on its first leg.
    if (!content && toolCalls.length === 0) {
      throw new Error(
        reasoning
          ? 'the engine returned reasoning but no answer (finish_reason=' + String(choice?.finish_reason) + ')'
          : 'the engine returned an empty answer',
      );
    }
    return { content, model, reasoning, toolCalls };
  });
}

/**
 * The calls the engine sent, normalised. A call with no name is dropped rather
 * than routed; a non-string `arguments` is stringified so the loop parses one
 * shape.
 */
export function parseToolCalls(raw: unknown): EngineToolCall[] {
  if (!Array.isArray(raw)) return [];
  const out: EngineToolCall[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof record.function?.name === 'string' ? record.function.name : '';
    if (!name) continue;
    const rawArguments = record.function?.arguments;
    const args =
      typeof rawArguments === 'string'
        ? rawArguments
        : rawArguments && typeof rawArguments === 'object'
          ? JSON.stringify(rawArguments)
          : '';
    out.push({
      id: typeof record.id === 'string' ? record.id : '',
      name,
      arguments: args,
    });
  }
  return out;
}


export function splitReply(content: string, limit = 3500): string[] {
  const chunks: string[] = [];
  let rest = content.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit / 2)) cut = rest.lastIndexOf(' ', limit);
    if (cut < Math.floor(limit / 2)) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
