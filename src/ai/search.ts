import type { AiConfig } from '../server/config.js';
import {
  askEngine,
  type ChatMessage,
  type EngineToolCall,
  type EngineToolTurn,
} from './engine.js';

export interface WebResult {
  title: string;
  url: string;
  content: string;
}

export interface WebSearch {
  provider: string;
  results: WebResult[];
}

/**
 * The one tool the conversational lanes declare. The name and the description
 * promise exactly what `searchBlock()` returns: numbered results with a title, a
 * URL and a short excerpt.
 */
export const SEARCH_TOOL_NAME = 'web_search';

/**
 * The system line that rides with the declaration. It is a capability claim and
 * it is true for the request it accompanies: `tools` is on that request.
 */
export const SEARCH_TOOL_INSTRUCTION =
  'You have a web_search tool. Use it whenever an answer depends on current facts or on anything after your training data, and cite the URLs you used as Markdown links.';

/**
 * The final leg's nudge, used once the cap or the deadline has stopped the tool
 * being offered. The tool is gone from that request, so this only asks for prose.
 */
export const SEARCH_ANSWER_NOW =
  'Do not search again. Answer now with the results above, and say what you could not find.';

/** What one tool call's result turn says when the loop did not run it. */
const TOOL_NOT_PER_ROUND = 'Not run: this reply runs one search per round.';
const TOOL_NOT_AVAILABLE = 'Not run: that tool is not available in this reply.';
const TOOL_NO_QUERY = 'Not run: the search question was missing.';

/** The fence that marks a result block as data, not as the room's words. */
export const BEGIN_SEARCH = '--- begin search results ---';
export const END_SEARCH = '--- end search results ---';

/**
 * How much of one result is worth a prompt. Ours, not the provider's: a page of
 * raw text is paid for twice, in the search call and in the context window.
 */
const RESULT_CONTENT_MAX_CHARS = 700;
const RESULT_TITLE_MAX_CHARS = 200;

/** `AI_Search_Tool_Max_Loops`'s packaged default, restated as the schema's. */
export const LOOP_CAP_DEFAULT = 3;

/** Matches the admin field's own ceiling (`AI_Search_Tool_Max_Loops`, 1-5). */
export const LOOP_CAP_CEILING = 5;

export function clampMaxResults(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(value)) return 5;
  return Math.min(10, Math.max(1, Math.trunc(value)));
}

/**
 * The loop cap as the loop will use it. A junk value reads as the packaged
 * default; `0` is raised to 1 because "off" is `AI_Web_Search_Enabled`'s job.
 */
export function clampLoopCap(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(value)) {
    return LOOP_CAP_DEFAULT;
  }
  return Math.min(LOOP_CAP_CEILING, Math.max(1, Math.trunc(value)));
}

/** Whether the lanes may offer the tool at all. The key is the other half of the switch. */
export function searchAvailable(config: AiConfig): boolean {
  return config.searchEnabled && config.searchKey.length > 0;
}

/** The declaration, in the shape the engine was measured accepting. */
export function searchToolSpec(): unknown[] {
  return [
    {
      type: 'function',
      function: {
        name: SEARCH_TOOL_NAME,
        description:
          'Search the public web for something you do not already know, especially anything current. Returns numbered results, each with a title, a URL and a short excerpt.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'What to search for, in a few words.' },
          },
          required: ['query'],
        },
      },
    },
  ];
}

/**
 * Tavily search adapter. The key stays in this process; it is never included in a result.
 */
export async function searchWeb(
  config: AiConfig,
  query: string,
  maxResults = 5,
  fetchImpl: typeof fetch = fetch,
): Promise<WebSearch> {
  if (!config.searchEnabled) throw new Error('AI_Web_Search_Enabled is false');
  if (!config.searchKey) throw new Error('no search key is configured');
  if (config.searchProvider !== 'tavily') {
    throw new Error(`unsupported search provider: ${config.searchProvider}`);
  }
  const limit = clampMaxResults(maxResults);
  const response = await fetchImpl('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.searchKey}`,
    },
    body: JSON.stringify({
      query,
      max_results: limit,
      search_depth: 'basic',
      include_answer: false,
      include_raw_content: false,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`search HTTP ${response.status}`);
  const payload = (await response.json()) as {
    results?: Array<{ title?: unknown; url?: unknown; content?: unknown }>;
  };
  const results: WebResult[] = (payload.results ?? [])
    .map((entry) => ({
      title:
        typeof entry.title === 'string' ? entry.title.slice(0, RESULT_TITLE_MAX_CHARS) : '',
      url: typeof entry.url === 'string' ? entry.url : '',
      content:
        typeof entry.content === 'string'
          ? entry.content.slice(0, RESULT_CONTENT_MAX_CHARS)
          : '',
    }))
    .filter((entry) => entry.url.length > 0)
    .slice(0, limit);
  return { provider: config.searchProvider, results };
}

export function searchContext(results: WebResult[]): string {
  if (results.length === 0) return 'No web results were returned.';
  return results
    .map(
      (result, index) =>
        `[${index + 1}] ${result.title || result.url}\nURL: ${result.url}\n${result.content}`,
    )
    .join('\n\n');
}

/**
 * What a tool result hands the model: the same renderer the forced lane uses,
 * fenced so the model can tell data from the room's words.
 */
export function searchBlock(results: WebResult[]): string {
  return `${BEGIN_SEARCH}\n${searchContext(results)}\n${END_SEARCH}`;
}

export function sourceList(results: WebResult[]): string {
  if (results.length === 0) return '';
  return [
    '',
    'Sources:',
    ...results.map((result) => `- [${result.title || result.url}](${result.url})`),
  ].join('\n');
}

/* ------------------------------------------------------------------ *
 * The tool loop: plan, call, observe, repeat.
 * ------------------------------------------------------------------ */

export type SearchStop =
  | 'answered'
  | 'searched'
  | 'cap'
  | 'deadline'
  | 'unroutable'
  | 'search_failed_partial';

export interface SearchLoopResult {
  content: string;
  model: string;
  /** Searches made at the provider, not legs run. */
  searches: number;
  /** Results fetched across the whole loop. */
  results: number;
  stopped: SearchStop;
}

export interface SearchLoopOptions {
  overrides?: Record<string, unknown>;
  roomTemp?: number | null;
  modelOverride?: string;
  /** `AI_Search_Max_Results`; clamped by the adapter as well. */
  maxResults?: number;
  /** `AI_Search_Tool_Max_Loops`. */
  loopCap?: number;
  /** `AI_Request_Deadline_Seconds`; stops offering the tool, never the final answer. */
  deadlineSeconds?: number;
  fetchImpl?: typeof fetch;
}

function withSearchInstruction(messages: ChatMessage[]): ChatMessage[] {
  const copy = [...messages];
  const first = copy[0];
  if (first && first.role === 'system' && typeof first.content === 'string') {
    copy[0] = { ...first, content: `${first.content} ${SEARCH_TOOL_INSTRUCTION}` };
    return copy;
  }
  copy.unshift({ role: 'system', content: SEARCH_TOOL_INSTRUCTION });
  return copy;
}

function toolTurn(call: EngineToolCall): EngineToolTurn {
  return {
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: call.arguments },
  };
}

/** The call's query, `''` when the arguments do not name one. */
function callQuery(call: EngineToolCall): string {
  try {
    const parsed = JSON.parse(call.arguments || '{}') as unknown;
    if (!parsed || typeof parsed !== 'object') return '';
    const query = (parsed as { query?: unknown }).query;
    return typeof query === 'string' ? query.trim() : '';
  } catch {
    return '';
  }
}

/** The first call the loop can actually run. A call to another tool is not routed. */
function usableCall(calls: EngineToolCall[]): { call: EngineToolCall; query: string } | null {
  const call = calls.find((entry) => entry.name === SEARCH_TOOL_NAME);
  return call ? { call, query: callQuery(call) } : null;
}

function searchFailureDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : 'the provider did not answer';
  return message.slice(0, 200);
}

/**
 * One prompt's worth of searching.
 *
 * The shape is the measured one: a tool-call turn arrives with an empty
 * `content`, `arguments` as a JSON string, and the assistant-plus-`role:"tool"`
 * second leg is accepted. One search per round,
 * `AI_Search_Tool_Max_Loops` rounds, then a leg with the tool dropped asks for
 * the prose answer.
 *
 * It throws when the engine throws and when the first search fails with nothing
 * in hand; the callers already know how to report an engine failure. A search
 * that fails after results have arrived is told to the model, and the room still
 * gets a real answer.
 */
export async function runSearchLoop(
  config: AiConfig,
  messages: ChatMessage[],
  options: SearchLoopOptions = {},
): Promise<SearchLoopResult> {
  const cap = clampLoopCap(options.loopCap ?? LOOP_CAP_DEFAULT);
  const maxResults = clampMaxResults(options.maxResults ?? 5);
  const deadlineSeconds = Math.max(10, Math.trunc(options.deadlineSeconds ?? 120));
  const deadlineAt = Date.now() + deadlineSeconds * 1000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const transcript = withSearchInstruction(messages);
  let searches = 0;
  let results = 0;
  let searchFailed = false;
  let stopReason: '' | 'cap' | 'deadline' | 'unroutable' | 'search_failed_partial' = '';

  while (true) {
    const pastDeadline = Date.now() >= deadlineAt;
    // The deadline stops a *later* search, never the first one: a slow first leg
    // that consumed the whole window would otherwise answer without looking.
    const offerTools = stopReason === '' && searches < cap && (searches === 0 || !pastDeadline);

    if (!offerTools && stopReason === '' && searches > 0) {
      stopReason = pastDeadline ? 'deadline' : 'cap';
    }

    const turns: ChatMessage[] =
      searches > 0 && !offerTools
        ? [...transcript, { role: 'user', content: SEARCH_ANSWER_NOW }]
        : transcript;

    const answer = await askEngine(config, turns, {
      overrides: options.overrides,
      roomTemp: options.roomTemp,
      modelOverride: options.modelOverride,
      tools: offerTools ? searchToolSpec() : undefined,
      fetchImpl,
    });

    // A stray call in a request that offered no tool is prose-or-silence, exactly
    // as it was before the loop existed; only a declared tool is routed.
    const calls = offerTools ? answer.toolCalls : [];

    if (calls.length === 0) {
      const stopped: SearchStop = searchFailed
        ? 'search_failed_partial'
        : stopReason
          ? stopReason
          : searches > 0
            ? 'searched'
            : 'answered';
      return { content: answer.content, model: answer.model, searches, results, stopped };
    }

    searches += 1;
    transcript.push({ role: 'assistant', content: null, tool_calls: calls.map(toolTurn) });

    const usable = usableCall(calls);
    let content: string;
    if (!usable) {
      content = TOOL_NOT_AVAILABLE;
      if (stopReason === '') stopReason = 'unroutable';
    } else if (!usable.query) {
      content = TOOL_NO_QUERY;
      if (stopReason === '') stopReason = 'unroutable';
    } else {
      let failure = '';
      try {
        const found = await searchWeb(config, usable.query, maxResults, fetchImpl);
        results += found.results.length;
        content = searchBlock(found.results);
      } catch (error) {
        failure = searchFailureDetail(error);
        content = `The search did not complete: ${failure}`;
      }
      if (failure) {
        if (results === 0) {
          throw new Error(`web search failed: ${failure}`);
        }
        searchFailed = true;
        if (stopReason === '') stopReason = 'search_failed_partial';
      } else if (searches >= cap && stopReason === '') {
        stopReason = 'cap';
      }
    }

    for (const call of calls) {
      const chosen = usable !== null && call === usable.call;
      transcript.push({
        role: 'tool',
        tool_call_id: call.id,
        content: chosen
          ? content
          : call.name === SEARCH_TOOL_NAME
            ? TOOL_NOT_PER_ROUND
            : TOOL_NOT_AVAILABLE,
      });
    }
  }
}
