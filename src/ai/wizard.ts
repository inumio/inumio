import sharp from 'sharp';
import type { AiConfig } from '../server/config.js';
import type { DB } from '../server/db.js';
import {
  findUserByUsername,
  updateUserDisplayName,
  updateUserUsername,
} from '../server/store.js';
import { findAiBotRow } from '../server/bot-identity.js';
import {
  validateAgentIdentity,
  type AiSetupAgent,
  type AiSetupConnectionCheck,
  type AiSetupFinishResult,
  type AiSetupSnapshot,
  type AiSetupTestResult,
  type AiSetupKeySource,
  type AgentIdentityErrors,
} from '../shared/ai-agent.js';
import { ensureAiBot, resolveAiAgentIdentity } from './bot.js';
import { askEngine, listModels, settingsReader, type ChatMessage } from './engine.js';
import { assistantSystemPrompt, currentTimeText } from './prompt.js';
import {
  effectiveAiSettings,
  getAiSettingOverrides,
  getModelOverride,
  runtimeAiConfig,
  saveAiSettings,
} from './store.js';
import { validateAiField } from './validate.js';
import { getAppTimezone } from '../server/app-timezone.js';

function storedApiKeySource(db: DB, config: AiConfig): AiSetupKeySource {
  const overrides = getAiSettingOverrides(db);
  const stored =
    typeof overrides.AI_API_Key === 'string' && overrides.AI_API_Key.trim().length > 0;
  if (stored) return 'stored';
  return config.apiKey ? 'env' : 'none';
}

function botAgent(db: DB): AiSetupAgent {
  const overrides = getAiSettingOverrides(db);
  const identity = resolveAiAgentIdentity(db);
  return {
    ...identity,
    aliases:
      typeof overrides.AI_Bot_Mention_Aliases === 'string'
        ? overrides.AI_Bot_Mention_Aliases
        : '',
  };
}

function truthy(value: unknown): boolean {
  return value === true || value === 'true';
}

function numberOr(value: unknown, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

/** What the wizard needs on load. No engine call and no secret value leaves the server. */
export function aiSetupSnapshot(db: DB, config: AiConfig): AiSetupSnapshot {
  const ai = runtimeAiConfig(db, config);
  const values = effectiveAiSettings(db);
  const agent = botAgent(db);
  const visionEnabled = truthy(values.AI_Vision_Enabled);
  return {
    timezone: getAppTimezone(db),
    engine: {
      baseUrl: ai.baseUrl,
      apiKeySource: storedApiKeySource(db, config),
      modelConfigured: ai.model,
      modelSelection: getModelOverride(db),
      enabled: ai.enabled,
      visionEnabled,
      visionMaxImages: numberOr(values.AI_Vision_Max_Images, 4),
    },
    agent,
    ready: ai.enabled && visionEnabled && agent.exists,
  };
}

export interface ConfigureAgentResult {
  ok: boolean;
  agent?: AiSetupAgent;
  botId?: string;
  errors?: AgentIdentityErrors;
}

/**
 * Create or update the bot account's screen name, derived account handle and mention
 * aliases. The account row is marked as the bot, so renaming its handle keeps the same
 * messages, mentions and receipts; no stored mention keys off the old username string.
 */
export async function configureAiAgent(
  db: DB,
  input: { displayName: unknown; aliases: unknown },
  userId: string,
  at = new Date().toISOString(),
): Promise<ConfigureAgentResult> {
  const validation = validateAgentIdentity(input);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  const handle = validation.value.username;
  const botId = findAiBotRow(db)?.id;
  const errors: AgentIdentityErrors = {};
  const takenHandle = findUserByUsername(db, handle);
  if (takenHandle && takenHandle.id !== botId) {
    errors['agent.displayName'] = `@${handle} is already used by another account. Choose another name.`;
  }
  for (const alias of validation.value.aliases) {
    const taken = findUserByUsername(db, alias);
    if (taken && taken.id !== botId) {
      errors['agent.aliases'] = `@${alias} is already used by another account.`;
      break;
    }
  }
  if (errors['agent.displayName'] || errors['agent.aliases']) return { ok: false, errors };
  const bot = await ensureAiBot(db);
  // The account name and the matching AI settings are one visible identity; write them
  // together so a failed settings write cannot leave them disagreeing.
  db.exec('BEGIN');
  try {
    updateUserDisplayName(db, bot.id, validation.value.displayName);
    if (bot.username !== handle) updateUserUsername(db, bot.id, handle);
    const saved = saveAiSettings(
      db,
      {
        AI_Bot_Display_Name: validation.value.displayName,
        AI_Bot_Mention_Aliases: validation.value.aliases.join(', '),
        // The account display name is the agent's visible identity. Clear the legacy
        // per-message label so it cannot override the name the operator just chose.
        AI_Bot_Alias: '',
      },
      userId,
      at,
    );
    if (saved.errors.length > 0) {
      db.exec('ROLLBACK');
      return { ok: false, errors: { 'agent.form': saved.errors.join('; ') } };
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already have been rolled back by SQLite.
    }
    throw error;
  }
  return {
    ok: true,
    botId: bot.id,
    agent: {
      exists: true,
      username: handle,
      displayName: validation.value.displayName,
      aliases: validation.value.aliases.join(', '),
    },
  };
}

function rootOf(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v\d+$/, '');
}

const BAD_KEY_SHAPE = /[\s\u0000-\u001f\u007f]/;

/**
 * Test a draft engine endpoint and key without saving either. The result mirrors the
 * existing admin validation wording but adds the advertised model list for the next step.
 */
export async function checkAiConnection(
  db: DB,
  config: AiConfig,
  input: { baseUrl?: unknown; apiKey?: unknown },
  fetchImpl: typeof fetch = fetch,
): Promise<AiSetupConnectionCheck> {
  const ai = runtimeAiConfig(db, config);
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (
    typedKey &&
    (typedKey.length > 4096 || BAD_KEY_SHAPE.test(typedKey))
  ) {
    return {
      ok: false,
      baseVerdict: 'unknown',
      baseDetail: '',
      keyVerdict: 'invalid',
      keyDetail: 'The API key cannot contain whitespace or control characters.',
      models: [],
      engineModel: '',
      detail: 'The API key cannot contain whitespace or control characters.',
    };
  }
  const draft: AiConfig = {
    ...ai,
    baseUrl,
    apiKey: typedKey || ai.apiKey,
  };
  const [base, key, listResult, healthModel] = await Promise.all([
    validateAiField(
      draft,
      { field: 'AI_Base_URL', value: baseUrl, baseUrl, apiKey: typedKey },
      fetchImpl,
    ),
    validateAiField(
      draft,
      { field: 'AI_API_Key', value: typedKey, baseUrl, apiKey: typedKey },
      fetchImpl,
    ),
    listModels(draft, fetchImpl).then(
      (models) => ({ ok: true as const, models }),
      (error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : 'the engine did not list its models',
      }),
    ),
    fetchImpl(`${rootOf(baseUrl)}/health`, { signal: AbortSignal.timeout(5000) })
      .then(async (response) => {
        if (!response.ok) return '';
        const body = (await response.json()) as { model?: unknown };
        return typeof body.model === 'string' ? body.model : '';
      })
      .catch(() => ''),
  ]);
  let models: string[] = listResult.ok ? listResult.models : [];
  const modelsReachable = listResult.ok;
  const listError = listResult.ok ? '' : listResult.error;
  let engineModel = healthModel;
  if (engineModel && !models.includes(engineModel)) models = [engineModel, ...models];

  const ok = base.verdict === 'valid' && modelsReachable && key.verdict !== 'invalid';
  let detail = '';
  if (ok) {
    detail = `Connected. ${models.length} model${models.length === 1 ? '' : 's'} advertised.`;
  } else if (key.verdict === 'invalid') {
    detail = key.detail;
  } else if (!modelsReachable) {
    detail = `The engine did not list its models at ${baseUrl}: ${listError || 'no answer'}.`;
  } else {
    detail = base.detail;
  }
  const keyDetail =
    ok && key.verdict === 'empty'
      ? 'No key is set; this engine answered without one.'
      : key.detail;
  return {
    ok,
    baseVerdict: base.verdict,
    baseDetail: base.detail,
    keyVerdict: key.verdict,
    keyDetail,
    models,
    engineModel,
    detail,
  };
}

async function visionProbePng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 29, g: 116, b: 245 },
    },
  })
    .png()
    .toBuffer();
}

/**
 * Send one short request through the same engine path a reply uses. The vision check
 * (kind `vision`) attaches a generated PNG and disables the image-load fallback, so a
 * refusal to accept images is reported instead of being hidden by a blind retry.
 */
export async function testAiAgent(
  db: DB,
  config: AiConfig,
  kind: 'agent' | 'vision',
  fetchImpl: typeof fetch = fetch,
): Promise<AiSetupTestResult> {
  const ai = runtimeAiConfig(db, config);
  const overrides = getAiSettingOverrides(db);
  const reader = settingsReader(overrides);
  const bot = await ensureAiBot(db);
  const started = Date.now();
  try {
    if (kind === 'vision') {
      const png = await visionProbePng();
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: `You are ${bot.displayName}, the assistant in the Inumio chat workspace.`,
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'This is an image check. The attached image is one solid colour. Reply with just that colour.',
            },
            {
              type: 'image_url',
              image_url: { url: `data:image/png;base64,${png.toString('base64')}` },
            },
          ],
        },
      ];
      const answer = await askEngine(ai, messages, {
        overrides,
        fetchImpl,
        modelOverride: getModelOverride(db) || undefined,
        visionRetry: false,
      });
      return {
        kind,
        ok: true,
        reply: answer.content,
        model: answer.model,
        ms: Date.now() - started,
      };
    }
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: assistantSystemPrompt('Setup', currentTimeText(await reader.getString('AI_Timezone'))),
      },
      {
        role: 'user',
        content: `This is a setup check. Greet me in one short sentence as ${bot.displayName}.`,
      },
    ];
    const answer = await askEngine(ai, messages, {
      overrides,
      fetchImpl,
      modelOverride: getModelOverride(db) || undefined,
    });
    return {
      kind,
      ok: true,
      reply: answer.content,
      model: answer.model,
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      kind,
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message : 'the engine did not answer',
    };
  }
}

/** Turn the agent on, with vision, and return the summary the success view shows. */
export async function finishAiSetup(
  db: DB,
  config: AiConfig,
  userId: string,
  at = new Date().toISOString(),
): Promise<AiSetupFinishResult> {
  const bot = await ensureAiBot(db);
  const saved = saveAiSettings(
    db,
    { AI_Enabled: true, AI_Vision_Enabled: true },
    userId,
    at,
    config,
  );
  if (saved.errors.length > 0) throw new Error(saved.errors.join('; '));
  const ai = runtimeAiConfig(db, config);
  const values = effectiveAiSettings(db);
  const row = findAiBotRow(db);
  return {
    enabled: ai.enabled,
    ready: true,
    agent: {
      username: row?.username ?? bot.username,
      displayName: row?.display_name ?? bot.displayName,
    },
    engine: {
      baseUrl: ai.baseUrl,
      model: getModelOverride(db) || ai.model,
    },
    vision: {
      enabled: truthy(values.AI_Vision_Enabled),
      maxImages: numberOr(values.AI_Vision_Max_Images, 4),
    },
  };
}
