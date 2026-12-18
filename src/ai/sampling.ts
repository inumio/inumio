/**
 * The sampler set and the request body. The presets below encode two rules
 * this file exists to enforce:
 *
 * 1. **Always send the full set, explicitly.** The engine's `default_generation_settings`
 *    is `{n_ctx:131072, params:{n_predict:-1}}` — there are no sampler defaults on
 *    the wire, so a request that omits `top_p` gets llama.cpp's built-in, not the
 *    card's. A fixed temperature of 0.2 and no explicit `max_tokens` would be wrong for
 *    this model, so the request builder sets both explicitly.
 * 2. **Never let the completion budget be small.** Measured on the engine:
 *    `max_tokens: 48` → `finish_reason:"length"`, `content:""`, 159 characters of
 *    `reasoning_content`. A reasoning model that runs out of budget answers with
 *    *nothing*, so the floor below is not a preference, it is the difference
 *    between a reply and silence.
 */
import { SettingsReader } from './settings.js';

/** The six sampler fields the card names. All six, every time. */
export interface ISamplerSet {
    temperature: number;
    top_p: number;
    top_k: number;
    min_p: number;
    presence_penalty: number;
    repetition_penalty: number;
}

/**
 * The card's two sets (thinking is the default mode; the quantized-build card notes
 * "I'd stick with temperature 1.0", which is another reason `thinking` is the shipped
 * preset).
 */
export const CARD_PRESETS: { [preset: string]: ISamplerSet } = {
    thinking: { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0.0, presence_penalty: 0.0, repetition_penalty: 1.0 },
    instruct: { temperature: 0.7, top_p: 0.80, top_k: 20, min_p: 0.0, presence_penalty: 1.5, repetition_penalty: 1.0 },
};

/** Ranges outside which a value is a typo rather than a choice; clamped, never dropped. */
export const SAMPLER_LIMITS: { [field in keyof ISamplerSet]: [number, number] } = {
    temperature: [0, 2],
    top_p: [0, 1],
    top_k: [0, 100],
    min_p: [0, 1],
    presence_penalty: [-2, 2],
    repetition_penalty: [1, 2],
};

/**
 * Measured floor. `max_tokens: 48` produced an empty answer with reasoning still
 * streaming; 1024 finished normally (`stop`, 68 completion tokens). Anything
 * under this is raised to it and the operator sees why in the log.
 */
export const MIN_COMPLETION_TOKENS = 512;

/**
 * Every top-level parameter the engine was seen to accept.
 * A key outside this list is a bug waiting for a 400 or a silently ignored field,
 * so `buildChatRequest` refuses to invent one and the tests assert it.
 *
 * `tools` was added after a recorded engine request sent `tools` and was answered
 * HTTP 200 with `finish_reason:"tool_calls"`. `/props`' `chat_template_caps.supports_tool_calls`
 * only says the chat template can *render* the tokens — that is never a reason to
 * send the parameter.
 */
export const ACCEPTED_PARAMS = [
    'model', 'messages', 'stream', 'temperature', 'top_p', 'top_k', 'min_p',
    'presence_penalty', 'repetition_penalty', 'max_tokens', 'reasoning_effort', 'chat_template_kwargs',
    'tools',
];

function clamp(value: number, limits: [number, number]): number {
    if (!Number.isFinite(value)) {
        return Number.NaN;
    }
    return Math.min(limits[1], Math.max(limits[0], value));
}

/** Clamp a whole set, field by field. NaN inputs fall back to the thinking preset. */
export function clampSampler(set: ISamplerSet): ISamplerSet {
    const out = {} as ISamplerSet;
    for (const field of Object.keys(SAMPLER_LIMITS) as Array<keyof ISamplerSet>) {
        const value = clamp(set[field], SAMPLER_LIMITS[field]);
        out[field] = Number.isNaN(value) ? CARD_PRESETS.thinking![field] : value;
    }
    return out;
}

/**
 * The set to send, given the operator's `AI_Sampling_Preset`.
 *
 * `thinking` / `instruct` are the card's sets, verbatim — editing the individual
 * settings does not change them, because "which preset" and "which values" are
 * different decisions and mixing them produced the v9 bug (a preset name next to
 * a temperature nobody chose). `custom` is the one mode that reads the six
 * settings, clamped.
 */
export async function resolveSampler(reader: SettingsReader): Promise<ISamplerSet> {
    const preset = (await reader.getString('AI_Sampling_Preset')) || 'thinking';
    if (CARD_PRESETS[preset]) {
        return clampSampler(CARD_PRESETS[preset]);
    }
    return clampSampler({
        temperature: await reader.getDecimal('AI_Temperature', 0, 2),
        top_p: await reader.getDecimal('AI_Top_P', 0, 1),
        top_k: await reader.getInt('AI_Top_K'),
        min_p: await reader.getDecimal('AI_Min_P', 0, 1),
        presence_penalty: await reader.getDecimal('AI_Presence_Penalty', -2, 2),
        repetition_penalty: await reader.getDecimal('AI_Repeat_Penalty', 1, 2),
    });
}

/**
 * Temperature precedence: room → workspace (the prompt tier is handled by the caller).
 *
 * The workspace tier is whatever `resolveSampler` just returned — the card's preset or
 * the six settings, depending on `AI_Sampling_Preset`. The room tier is the room's
 * stored temperature, written by the modal's temperature field and by `/ai temp`, and it
 * is `null` when the room declined to choose ("blank = workspace default"). The prompt
 * tier is deliberately *not* a parameter here: a caller that wants its own samplers —
 * the fold, which sends the `instruct` set at `reasoning_effort: low` — passes its own
 * set to `buildChatRequest` and never asks this function, so "prompt wins" is enforced
 * by the caller not consulting the room, which is one rule instead of two.
 *
 * Only `temperature` moves: the per-room control offers a temperature field alone, so a
 * room that asks for `0.4` still gets the preset's `top_p`, `top_k`, `min_p` and both
 * penalties.
 *
 * Returns a **new** set, clamped: the caller's workspace set is never written through,
 * and a number that arrived from a hand-edited value cannot put an out-of-range sampler
 * on the wire. A non-number (`null`, a string, junk) is the room not choosing, which is
 * the workspace set unchanged.
 */
export function applyRoomTemperature(workspace: ISamplerSet, roomTemp: number | null | undefined): ISamplerSet {
    const next = clampSampler(workspace);

    if (typeof roomTemp === 'number' && Number.isFinite(roomTemp)) {
        next.temperature = clamp(roomTemp, SAMPLER_LIMITS.temperature);
    }

    return next;
}

export interface IChatRequestOptions {
    messages: Array<{ role: string; content: any }>;
    model: string;
    sampler: ISamplerSet;
    /** Output budget before the ceiling and the silence floor are applied. */
    maxTokens: number;
    /** Hard ceiling from `AI_Max_Tokens_Out_Ceiling`. */
    ceiling: number;
    /** `low` / `medium` / `high`; `default` or empty omits the parameter entirely. */
    reasoningEffort?: string;
    /** False sends `chat_template_kwargs.enable_thinking = false`, which the probe measured at 0 reasoning characters. */
    thinking?: boolean;
    stream?: boolean;
    /**
     * The tool declarations, in the shape the engine accepted. Absent or empty
     * means the request does not offer a tool — and that is the *only* thing that
     * decides whether a `tool_calls` reply means anything: a recorded request with
     * no `tools` was answered with a call to a tool it had never been given, so
     * the gate is what this function was handed, never what came back.
     */
    tools?: any[];
}

/**
 * Assemble the request body. Pure and synchronous on purpose: it is the one part
 * of the request path that can be unit-tested without a socket, and it is where
 * the two budget rules live.
 */
export function buildChatRequest(options: IChatRequestOptions): { [key: string]: any } {
    const body: { [key: string]: any } = {
        model: options.model,
        messages: options.messages,
        stream: options.stream === true,
        temperature: options.sampler.temperature,
        top_p: options.sampler.top_p,
        top_k: options.sampler.top_k,
        min_p: options.sampler.min_p,
        presence_penalty: options.sampler.presence_penalty,
        repetition_penalty: options.sampler.repetition_penalty,
        max_tokens: Math.max(MIN_COMPLETION_TOKENS, Math.min(options.ceiling, options.maxTokens)),
    };

    const effort = (options.reasoningEffort || '').toLowerCase();
    if (effort && effort !== 'default') {
        body.reasoning_effort = effort;
    }
    if (options.thinking === false) {
        body.chat_template_kwargs = { enable_thinking: false };
    }
    // Only ever a non-empty array: an empty `tools` is a different request from no
    // `tools`, and nothing measured an empty one.
    if (options.tools && options.tools.length) {
        body.tools = options.tools;
    }
    return body;
}

/** True if a body carries a parameter the engine has not been seen to accept. */
export function unknownParams(body: { [key: string]: any }): Array<string> {
    return Object.keys(body).filter((key) => ACCEPTED_PARAMS.indexOf(key) === -1);
}
