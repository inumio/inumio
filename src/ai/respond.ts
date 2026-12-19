import type { AiConfig } from '../server/config.js';
import type { DB } from '../server/db.js';
import type { Message, PublicUser, Room, TypingController } from '../shared/types.js';
import { askEngine, settingsReader, splitReply, type ChatMessage } from './engine.js';
import { ensureAiBot } from './bot.js';
import { defaultAiBotIdentity, findAiBotRow } from '../server/bot-identity.js';
import { agentHandleFromName } from '../shared/ai-agent.js';
import { insertMessage, listAiContextMessages } from '../server/store.js';
import {
  botMentionNames,
  gateMessage,
  isBotMentioned,
  messageAddressee,
  quietHoursAt,
  type GateReason,
} from './gate.js';
import { getRoomAiState, roomAiDefaults } from './room-state.js';
import { aiMasterEnabled, getAiSettingOverrides, getModelOverride } from './store.js';
import { runSearchLoop, searchAvailable } from './search.js';
import { buildRoomContext } from './compaction.js';
import { readVisionSettings, visionImages } from './vision.js';
import type { ImageTransport } from './image-fetch.js';
import {
  assistantReplyNames,
  assistantSystemPrompt,
  currentTimeText,
  stripSpeakerPrefix,
} from './prompt.js';
import { allowRate } from './rate.js';
import { imagePromptFromProse } from './image-prose.js';
import { createImageReply } from './image-reply.js';

export interface MentionReply {
  bot: PublicUser;
  messages: Message[];
  reason: GateReason;
}

/**
 * The post-message hook. It decides through the same gate the /ai commands use;
 * a plain message only answers in an enabled gateless room, while an explicit
 * mention still answers in an undeclared room. Returns undefined when the gate
 * stays closed.
 */
export async function maybeAnswer(
  db: DB,
  config: AiConfig,
  room: Room,
  message: Message,
  broadcast: (message: Message) => void,
  typing?: TypingController,
  visionFetch?: ImageTransport,
  uploadsDir?: string,
): Promise<MentionReply | undefined> {
  if (!aiMasterEnabled(db, config)) return undefined;
  const overrides = getAiSettingOverrides(db);
  const reader = settingsReader(overrides);
  const state = getRoomAiState(db, room.id);
  const mentionAliases = await reader.getString('AI_Bot_Mention_Aliases');
  const alias = (await reader.getString('AI_Bot_Alias')).trim();
  const displayNameSetting = (await reader.getString('AI_Bot_Display_Name')).trim();
  const names = [mentionAliases, alias, displayNameSetting].filter(Boolean).join(',');
  const avatarUrl = (await reader.getString('AI_Bot_Avatar_Url')).trim();
  // Do not create the bot for every ordinary message in a gated room; only an explicit
  // mention, a bare name opening the message, a DM, or a gateless room can produce a reply.
  // The provisional account derives the handle from the configured name, so a first-ever
  // mention still gets a reply before the account row exists.
  const existingBot = findAiBotRow(db);
  const fallbackIdentity = defaultAiBotIdentity(db);
  const provisionalName = displayNameSetting || fallbackIdentity.displayName;
  const provisional = {
    id: '',
    username: displayNameSetting
      ? agentHandleFromName(displayNameSetting) || fallbackIdentity.username
      : fallbackIdentity.username,
    displayName: provisionalName,
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };
  const gatelessRoom =
    state.enabled &&
    state.gating === 'gateless' &&
    messageAddressee(message.body, provisional, names) !== 'other';
  if (
    !existingBot &&
    !isBotMentioned(message.body, provisional, names) &&
    room.kind !== 'dm' &&
    !gatelessRoom
  ) {
    return undefined;
  }
  const bot = existingBot
    ? {
        id: existingBot.id,
        username: existingBot.username,
        displayName: existingBot.display_name,
        role: existingBot.role,
        avatarColor: existingBot.avatar_color,
      }
    : await ensureAiBot(db);
  const replyNames = assistantReplyNames(bot, names);
  const quiet = await reader.getString('AI_Quiet_Hours');
  const timezone = await reader.getString('AI_Timezone');
  const decision = gateMessage({
    masterEnabled: config.enabled,
    room,
    state,
    message,
    bot,
    aliases: names,
    quietNow: quiet ? quietHoursAt(quiet, timezone) : false,
  });
  if (!decision.answer) return undefined;
  const userLimit = await reader.getInt('AI_Rate_Limit_Per_Min');
  const roomLimit = await reader.getInt('AI_Rate_Limit_Per_Room_Per_Min');
  if (!allowRate(message.author.id, room.id, userLimit, roomLimit)) return undefined;

  // A picture asked for in prose takes the existing image lane directly: no engine
  // completion, no tool declaration and no extra round trip. If the pipeline fails,
  // fall through to the text lane rather than leaving the room without an answer.
  if (config.imageEnabled && uploadsDir) {
    const proseEnabled = await reader.getBoolean('AI_Image_Prose_Enabled');
    const imagePrompt = proseEnabled
      ? imagePromptFromProse(message.body, botMentionNames(bot, names))
      : undefined;
    if (imagePrompt) {
      const imageTyping = typing?.begin(room.id, bot, 'image');
      try {
        const reply = await createImageReply(db, config, room, bot, imagePrompt, {
          uploadsDir,
          alias: alias || null,
          avatarUrl: avatarUrl || null,
        });
        broadcast(reply.message);
        return { bot, messages: [reply.message], reason: decision.reason };
      } catch (error) {
        console.error(
          'AI image reply failed',
          error instanceof Error ? error.message : error,
        );
      } finally {
        imageTyping?.end();
      }
    }
  }

  // The prompt is accepted; from here the room sees the bot in its typing line until
  // the reply (or the failure) lands. The controller owns the 5 s keep-alive, so a
  // slow engine or a long context build cannot let the 15 s lapse clear it.
  const typingHandle = typing?.begin(room.id, bot, 'agent');
  try {
    const replyMax = await reader.getInt('AI_Reply_Max_Chars');
    const history = listAiContextMessages(db, room.id, 100);
    const vision = await readVisionSettings(reader);
    const images = await visionImages(db, config, history, vision, {
      fetchTransport: visionFetch,
    });
    const effectiveOverrides: Record<string, unknown> = { ...overrides };
    if (state.temp !== null) effectiveOverrides.AI_Temperature = String(state.temp);
    if (state.effort !== 'default') effectiveOverrides.AI_Reasoning_Effort_Default = state.effort;
    const context = await buildRoomContext(
      db,
      config,
      room,
      bot,
      history,
      effectiveOverrides,
      getModelOverride(db),
      images,
      names,
    );
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: assistantSystemPrompt(
          room.displayName,
          currentTimeText(await reader.getString('AI_Timezone')),
        ),
      },
      ...context,
    ];
    const answer = searchAvailable(config)
      ? await runSearchLoop(config, messages, {
          overrides: effectiveOverrides,
          roomTemp: state.temp,
          modelOverride: getModelOverride(db),
          maxResults: await reader.getInt('AI_Search_Max_Results'),
          loopCap: await reader.getInt('AI_Search_Tool_Max_Loops'),
          deadlineSeconds: await reader.getInt('AI_Request_Deadline_Seconds'),
        })
      : await askEngine(config, messages, {
          overrides: effectiveOverrides,
          roomTemp: state.temp,
          modelOverride: getModelOverride(db),
        });
    const replies: Message[] = [];
    for (const chunk of splitReply(stripSpeakerPrefix(answer.content, replyNames), replyMax)) {
      const reply = insertMessage(db, { roomId: room.id, userId: bot.id, body: chunk, alias: alias || null, avatarUrl: avatarUrl || null });
      broadcast(reply);
      replies.push(reply);
    }
    return { bot, messages: replies, reason: decision.reason };
  } finally {
    typingHandle?.end();
  }
}

/** The defaults a room with no state of its own follows, for the modal API. */
export function roomDefaults(db: DB): ReturnType<typeof roomAiDefaults> {
  return roomAiDefaults(db);
}
