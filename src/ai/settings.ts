/**
 * Inumio Intelligence settings.
 *
 * The settings, sections and ids are local to this server and are rendered from the
 * admin surface. Secrets are read from state/ai.env.
 */

import { AI_BOT_DISPLAY_NAME } from '../shared/ai.js';
import { IANA_TIMEZONES } from '../shared/timezone.js';

export type AiSettingType = 'boolean' | 'number' | 'string' | 'select';

export interface SettingDef {
    id: string;
    section: string;
    type: AiSettingType;
    defaultValue: boolean | number | string;
    values?: string[];
    label: string;
    description: string;
    placeholder?: string;
}

const ENGINE = 'Engine';
const SAMPLING = 'Sampling';
const LIMITS = 'Limits & queue';
const ROOMS = 'Rooms & replies';
const VISION = 'Vision';
const SEARCH = 'Web search';
const IMAGE = 'Image generation';
const IDENTITY = 'Bot identity';
const ADVANCED = 'Advanced';

/** Setting id → the env var that supplies it when no admin-saved value is in force. */
// Inumio reads these secrets from `state/ai.env` (mode 600). The engine and search
// keys can also be saved from Admin → AI; see store.ts for the precedence.
export const ENV_BACKED: { [id: string]: string } = {
    AI_API_Key: 'AI_ENGINE_KEY',
    AI_Model: 'AI_MODEL',
    AI_Search_API_Key: 'AI_SEARCH_KEY',
    AI_MCP_Token: 'AI_MCP_TOKEN',
};

/**
 * What one env-backed name looked like at startup. Three states because the three
 * have three different fixes: `set` needs nothing, `absent` means the operator has
 * not pasted the line yet (the setting's own value is in use), and `unreadable`
 * means the environment lookup was refused — which only happens for a name outside
 * the allowlist, i.e. a typo in `ENV_BACKED` itself.
 */
function bool(id: string, section: string, def: boolean, description: string): SettingDef {
    return { id, section, type: 'boolean', defaultValue: def, label: id, description };
}

function int(id: string, section: string, def: number, description: string): SettingDef {
    return { id, section, type: 'number', defaultValue: def, label: id, description };
}

function str(id: string, section: string, def: string, description: string, placeholder?: string): SettingDef {
    const setting: SettingDef = { id, section, type: 'string', defaultValue: def, label: id, description };
    if (placeholder) setting.placeholder = placeholder;
    return setting;
}

function select(id: string, section: string, def: string, keys: string[], description: string): SettingDef {
    return { id, section, type: 'select', defaultValue: def, values: keys, label: id, description };
}

/** The sampler fields, stored as strings because the settings store has no float type. */
function decimal(id: string, section: string, def: string, description: string, placeholder: string): SettingDef {
    return str(id, section, def, description, placeholder);
}

/**
 * Every setting, in the order the admin page renders it, section by section.
 */
export const SETTINGS: ReadonlyArray<SettingDef> = [
    bool('AI_Enabled', ENGINE, false, 'Master switch. Off means the app registers nothing user-visible.'),
    str('AI_Base_URL', ENGINE, '', 'OpenAI-compatible engine base URL. Configure this for your own engine.', 'http://host:port/v1'),
    str('AI_API_Key', ENGINE, '', 'Bearer token for the engine. Save a key here and the server uses it for every lane; state/ai.env is the fallback. The value is write-only: it is never returned by the API.', 'sk-…'),
    str('AI_Model', ENGINE, '', 'Engine model id. Read from the environment first; the value here is the fallback.', ENV_BACKED.AI_Model),

    select('AI_Sampling_Preset', SAMPLING, 'thinking', ['thinking', 'instruct', 'custom'], 'Seeds the sampler fields below; custom means use the values as edited.'),
    decimal('AI_Temperature', SAMPLING, '1.0', 'Model-card thinking value. Stored as text because the settings store has no float type.', '0.0 - 2.0'),
    decimal('AI_Top_P', SAMPLING, '0.95', 'Nucleus sampling. instruct preset: 0.80.', '0.0 - 1.0'),
    int('AI_Top_K', SAMPLING, 20, 'Top-k. Whole numbers only.'),
    decimal('AI_Min_P', SAMPLING, '0.0', 'min-p. instruct preset: 0.0.', '0.0 - 1.0'),
    decimal('AI_Presence_Penalty', SAMPLING, '0.0', 'instruct preset: 1.5.', '-2.0 - 2.0'),
    decimal('AI_Repeat_Penalty', SAMPLING, '1.0', ' llama.cpp-style repeat penalty; 1.0 = off.', '1.0 - 2.0'),
    select('AI_Reasoning_Effort_Default', SAMPLING, 'low', ['low', 'medium', 'high', 'default'], 'Sent to the engine as the reasoning effort.'),

    int('AI_Max_Tokens_Out', LIMITS, 4096, 'Output budget for one reply.'),
    int('AI_Max_Tokens_Out_Ceiling', LIMITS, 8192, 'Hard ceiling on the output budget; a request above this is clamped.'),
    int('AI_Timeout_Seconds', LIMITS, 60, 'Per-request timeout against the engine.'),
    int('AI_Request_Deadline_Seconds', LIMITS, 120, 'Hard cap on the whole job, retries and search loops included.'),
    int('AI_Context_Max_Tokens', LIMITS, 24000, 'Context budget (an estimate, not a hard limit).'),
    bool('AI_Compaction_Enabled', LIMITS, true, 'Summarise old turns instead of dropping them when the budget is exceeded.'),
    int('AI_Compaction_Keep_Recent', LIMITS, 12, 'How many recent messages are always kept verbatim.'),
    int('AI_Compaction_Summary_Max_Chars', LIMITS, 2000, 'Cap on the summary text.'),
    int('AI_Compaction_Ttl_Hours', LIMITS, 72, 'How long a stored summary stays valid.'),
    int('AI_Max_Inflight', LIMITS, 2, 'Concurrent engine calls. Keep this within your engine\'s supported capacity.'),
    int('AI_Queue_Wait_Seconds', LIMITS, 90, 'How long a request may sit in the queue before it is dropped with a notice.'),
    int('AI_Rate_Limit_Per_Min', LIMITS, 6, 'Per user, per minute.'),
    int('AI_Rate_Limit_Per_Room_Per_Min', LIMITS, 12, 'Per room, per minute — caps a mention flood independently of the per-user limit.'),
    int('AI_Reply_Max_Chars', LIMITS, 3500, 'Long replies are split at this length. Clamped to 4000, under the server message-size cap, so every part stays under it.'),

    bool('AI_Default_Enabled', ROOMS, false, 'Answer in rooms that carry no state of their own.'),
    select('AI_Default_Gating', ROOMS, 'gated', ['gated', 'gateless'], 'For rooms with no state: gated = only when mentioned or via /ai, gateless = unprompted answers too.'),
    select('AI_Reply_Mode', ROOMS, 'auto', ['auto', 'top', 'thread'], 'auto answers in the prompt\'s thread when it has one; top always answers at the top level; thread answers under the prompt message.'),
    str('AI_Quiet_Hours', ROOMS, '', 'HH:MM-HH:MM. Suppresses unprompted gateless answers only; mentions and /ai ask always work.', 'HH:MM-HH:MM'),
    select('AI_Timezone', ROOMS, 'UTC', IANA_TIMEZONES, 'Timezone the quiet hours and the model\'s clock line are evaluated in. It is derived from the workspace timezone set during installation (Admin → Chat); changing it here updates the workspace timezone.'),

    bool('AI_Vision_Enabled', VISION, true, 'Only effective when the engine reports vision capability.'),
    int('AI_Vision_Max_Bytes', VISION, 4194304, 'Largest image to forward, in bytes.'),
    int('AI_Vision_Max_Images', VISION, 4, 'Most images to send with one request.'),
    int('AI_Vision_Token_Allowance', VISION, 1200, 'Per-image token estimate added to the context budget.'),

    bool('AI_Web_Search_Enabled', SEARCH, false, 'On means the assistant may call a web_search tool during a reply, and /ai search forces one. Needs a search key: AI_SEARCH_KEY, or the saved fallback below.'),
    select('AI_Search_Provider', SEARCH, 'tavily', ['tavily', 'brave', 'serper'], 'Which search adapter to call.'),
    str('AI_Search_API_Key', SEARCH, '', 'Search provider key. AI_SEARCH_KEY in the environment wins; a key saved in Admin → AI is the fallback. It is never returned by the API.', 'tvly-…'),
    int('AI_Search_Max_Results', SEARCH, 5, 'Results to pass to the model.'),
    int('AI_Search_Tool_Max_Loops', SEARCH, 3, 'Search-then-answer loops before giving up.'),

    bool('AI_Image_Enabled', IMAGE, false, 'Let the app generate images.'),
    str('AI_Image_Base_URL', IMAGE, '', 'Image-generation service base URL. Configure this for your own service.', 'http://host:port'),
    bool('AI_Image_Prose_Enabled', IMAGE, true, 'Answer a picture asked for in prose — "make a picture of a sailboat", or "Inumio, draw me a sailboat" — with a picture instead of a paragraph. Only bites while AI_Image_Enabled is on; /ai image works either way.'),

    str('AI_Bot_Display_Name', IDENTITY, AI_BOT_DISPLAY_NAME, 'Label used for mention matching. The live value is read from the bot user; this is the fallback and the label /ai status prints.'),
    str('AI_Bot_Mention_Aliases', IDENTITY, '', 'Comma-separated extra names that trigger a reply. Text-matched only.', 'alias1, alias2'),
    str('AI_Bot_Avatar_Url', IDENTITY, '', 'Stamped on every reply. Prefer uploading an avatar on the user account.', 'https://…/avatar.png'),
    int('AI_Avatar_Max_Bytes', IDENTITY, 4194304, 'Largest upload /ai avatar will write to the account, in bytes, checked against the upload record before a byte is read. Blank or junk is 4194304, and the floor is 16384.'),
    str('AI_Bot_Alias', IDENTITY, '', 'Per-message display-name alias. Empty leaves the account name alone.'),

    bool('AI_MCP_Enabled', ADVANCED, false, 'Serve the MCP endpoint at /mcp: JSON-RPC 2.0 over POST, one tool (ai_status), no completion spent. Off until an operator turns it on.'),
    str('AI_MCP_Token', ADVANCED, '', 'The shared secret that endpoint demands, in Authorization: Bearer or X-MCP-Token. Read from the environment first; a value here is the fallback and is stored as plain text. Empty means the endpoint answers 401 to everything.', 'a long random string'),
    bool('AI_Debug', ADVANCED, false, 'Verbose logging, and reasoning text shown in replies.'),
];

export { IANA_TIMEZONES };

/** The section headers, in the order they first appear — what the settings page renders as groups. */
export const SECTIONS: ReadonlyArray<string> = SETTINGS.reduce((acc: Array<string>, s) => {
    if (s.section && acc.indexOf(s.section) === -1) { acc.push(s.section); }
    return acc;
}, []);

/** id → setting, for the reader and for the packaging checks. */
export const SETTINGS_BY_ID: { [id: string]: SettingDef } = SETTINGS.reduce((acc: { [id: string]: SettingDef }, s) => {
    acc[s.id] = s;
    return acc;
}, {});


export interface IEnvProbe {
    id: string;
    name: string;
    state: 'set' | 'absent' | 'unreadable';
}

export interface SettingSource {
    get(id: string): unknown | Promise<unknown>;
    env(name: string): string | undefined;
}

export class SettingsReader {
    constructor(private readonly source: SettingSource) {}

    public async get(id: string): Promise<unknown> {
        const fallback = id in SETTINGS_BY_ID ? SETTINGS_BY_ID[id]?.defaultValue : undefined;
        const value = await this.source.get(id);
        if (value === undefined || value === null || value === '') return fallback;
        return value;
    }

    public async getWithEnv(id: string): Promise<unknown> {
        const envName = ENV_BACKED[id];
        if (envName) {
            const fromEnv = this.source.env(envName);
            if (fromEnv) return fromEnv;
        }
        return this.get(id);
    }

    public async describeEnvBacked(): Promise<IEnvProbe[]> {
        const probes: IEnvProbe[] = [];
        for (const id of Object.keys(ENV_BACKED)) {
            const name = ENV_BACKED[id];
            if (!name) continue;
            const value = this.source.env(name);
            probes.push({ id, name, state: value ? 'set' : 'absent' });
        }
        return probes;
    }

    public async getBoolean(id: string): Promise<boolean> {
        const value = await this.getWithEnv(id);
        return value === true || value === 'true';
    }

    public async getInt(id: string): Promise<number> {
        const value = Number(await this.getWithEnv(id));
        return Number.isFinite(value) ? Math.trunc(value) : Number(SETTINGS_BY_ID[id]?.defaultValue ?? 0);
    }

    public async getString(id: string): Promise<string> {
        const value = await this.getWithEnv(id);
        return value === undefined || value === null ? '' : String(value);
    }

    public async getDecimal(id: string, min: number, max: number): Promise<number> {
        const value = Number(await this.getWithEnv(id));
        if (!Number.isFinite(value)) return Number(SETTINGS_BY_ID[id]?.defaultValue ?? 0);
        return Math.min(max, Math.max(min, value));
    }
}

/** A plain defaults map, useful for the first boot and for tests. */
export function defaultSettings(): Record<string, boolean | number | string> {
    const out: Record<string, boolean | number | string> = {};
    for (const setting of SETTINGS) out[setting.id] = setting.defaultValue;
    return out;
}
