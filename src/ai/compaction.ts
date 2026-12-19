import type { AiConfig } from '../server/config.js';
import type { DB } from '../server/db.js';
import type { Message, PublicUser, Room } from '../shared/types.js';
import { askEngine, settingsReader, type ChatMessage } from './engine.js';
import { roomMessages } from './context.js';
import type { VisionImage } from './vision.js';

export interface RoomSummary {
  summary: string;
  coversThrough: string;
  updatedAt: string;
  expiresAt: string;
}

export function getRoomSummary(db: DB, roomId: string): RoomSummary | undefined {
  const row = db
    .prepare('SELECT summary, covers_through, updated_at, expires_at FROM room_ai_summaries WHERE room_id = ?')
    .get(roomId) as
    | { summary: string; covers_through: string; updated_at: string; expires_at: string }
    | undefined;
  return row
    ? {
        summary: row.summary,
        coversThrough: row.covers_through,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      }
    : undefined;
}

function saveRoomSummary(
  db: DB,
  roomId: string,
  summary: string,
  coversThrough: string,
  ttlHours: number,
  at = new Date(),
): void {
  db.prepare(
    `INSERT INTO room_ai_summaries (room_id, summary, covers_through, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(room_id) DO UPDATE SET summary = excluded.summary,
       covers_through = excluded.covers_through,
       updated_at = excluded.updated_at,
       expires_at = excluded.expires_at`,
  ).run(
    roomId,
    summary,
    coversThrough,
    at.toISOString(),
    new Date(at.getTime() + ttlHours * 60 * 60 * 1000).toISOString(),
  );
}

export interface ClearRoomContextResult {
  summaryRemoved: boolean;
  messagesForgotten: number;
  clearedAt: string;
}

/**
 * The stored `/ai clear` floor for a room: messages at or below this rowid are no
 * longer part of the AI's memory. Absent until the room has been cleared once.
 */
export function getRoomAiContextFloor(
  db: DB,
  roomId: string,
): { clearedBeforeRowid: number; clearedAt: string } | undefined {
  const row = db
    .prepare('SELECT cleared_before_rowid, cleared_at FROM room_ai_context WHERE room_id = ?')
    .get(roomId) as { cleared_before_rowid: number | bigint; cleared_at: string } | undefined;
  return row
    ? { clearedBeforeRowid: Number(row.cleared_before_rowid), clearedAt: row.cleared_at }
    : undefined;
}

/**
 * Forget what this room's replies remember without touching the room's own chat
 * history. The highest message rowid at the moment of the clear becomes the new
 * floor; the stored compaction summary goes with it. The count is what the AI would
 * have read since the previous clear, so the room hears exactly what was dropped.
 */
export function clearRoomAiContext(
  db: DB,
  roomId: string,
  at = new Date().toISOString(),
): ClearRoomContextResult {
  const previous = getRoomAiContextFloor(db, roomId)?.clearedBeforeRowid;
  const boundaryRow = db
    .prepare('SELECT COALESCE(MAX(rowid), 0) AS maxRowid FROM messages WHERE room_id = ?')
    .get(roomId) as { maxRowid: number | bigint };
  const boundary = Number(boundaryRow.maxRowid);
  const forgottenRow = (
    previous === undefined
      ? db
          .prepare('SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND deleted_at IS NULL')
          .get(roomId)
      : db
          .prepare(
            'SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND deleted_at IS NULL AND rowid > ?',
          )
          .get(roomId, previous)
  ) as { n: number | bigint };
  const summaryRemoved =
    Number(db.prepare('DELETE FROM room_ai_summaries WHERE room_id = ?').run(roomId).changes) > 0;
  db.prepare(
    `INSERT INTO room_ai_context (room_id, cleared_before_rowid, cleared_at)
     VALUES (?, ?, ?)
     ON CONFLICT(room_id) DO UPDATE SET
       cleared_before_rowid = excluded.cleared_before_rowid,
       cleared_at = excluded.cleared_at`,
  ).run(roomId, boundary, at);
  return {
    summaryRemoved,
    messagesForgotten: Number(forgottenRow.n),
    clearedAt: at,
  };
}

/** The room-facing sentence for a clear; the chat history is deliberately untouched. */
export function clearContextMessage(result: ClearRoomContextResult): string {
  const dropped = Math.max(0, Math.trunc(result.messagesForgotten));
  const droppedText =
    dropped > 0
      ? `Dropped ${dropped} message${dropped === 1 ? '' : 's'} this room's replies remembered`
      : 'The AI was not remembering any messages here';
  const summaryText = result.summaryRemoved
    ? ' and removed the stored summary.'
    : '; there was no stored summary.';
  return `Context cleared — the next reply in this room answers its own message alone. ${droppedText}${summaryText} The room's chat history is untouched.`;
}

function estimate(messages: Message[]): number {
  return messages.reduce((total, message) => {
    const text = `${message.author.displayName}: ${message.body}`;
    return total + Math.ceil(text.length / 4) + 4;
  }, 0);
}

async function summarize(
  db: DB,
  config: AiConfig,
  room: Room,
  bot: PublicUser,
  old: Message[],
  maxTokens: number,
  summaryMaxChars: number,
  ttlHours: number,
  overrides: Record<string, unknown>,
  modelOverride: string,
  botAliases = '',
): Promise<RoomSummary | undefined> {
  const covers = old[old.length - 1]?.id;
  if (!covers) return undefined;
  const prior = getRoomSummary(db, room.id);
  if (
    prior &&
    Date.parse(prior.expiresAt) > Date.now() &&
    old.some((message) => message.id === prior.coversThrough)
  ) {
    return prior;
  }
  const history = roomMessages(old, bot, maxTokens, 600, undefined, botAliases);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        'You maintain a compact summary of a chat room. Keep facts, decisions, names, dates and unresolved questions. Return only the summary, no preamble. ' +
        `Limit it to about ${summaryMaxChars} characters.`,
    },
    ...history,
    {
      role: 'user',
      content: `Summarize the earlier conversation in #${room.displayName}. The summary will be placed before the recent messages.`,
    },
  ];
  try {
    const answer = await askEngine(config, messages, { overrides, modelOverride });
    const summary = answer.content.slice(0, summaryMaxChars).trim();
    if (!summary) return undefined;
    saveRoomSummary(db, room.id, summary, covers, ttlHours);
    return {
      summary,
      coversThrough: covers,
      updatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString(),
    };
  } catch {
    return undefined;
  }
}

/**
 * Build the room context. If the history exceeds the budget and compaction is on, oldest
 * messages are replaced by a stored summary; otherwise the newest messages that fit are used.
 */
export async function buildRoomContext(
  db: DB,
  config: AiConfig,
  room: Room,
  bot: PublicUser,
  messages: Message[],
  overrides: Record<string, unknown>,
  modelOverride = '',
  images?: Map<string, VisionImage[]>,
  botAliases = '',
): Promise<ChatMessage[]> {
  const reader = settingsReader(overrides);
  const maxTokens = await reader.getInt('AI_Context_Max_Tokens');
  const enabled = await reader.getBoolean('AI_Compaction_Enabled');
  const keepRecent = await reader.getInt('AI_Compaction_Keep_Recent');
  const summaryMaxChars = await reader.getInt('AI_Compaction_Summary_Max_Chars');
  const ttlHours = await reader.getInt('AI_Compaction_Ttl_Hours');
  const visionTokenAllowance = await reader.getInt('AI_Vision_Token_Allowance');
  const totalEstimate = estimate(messages);
  if (!enabled || messages.length <= keepRecent || totalEstimate <= maxTokens - 1500) {
    return roomMessages(
      messages,
      bot,
      maxTokens,
      1500,
      images,
      botAliases,
      visionTokenAllowance,
    );
  }
  const boundary = Math.max(0, messages.length - keepRecent);
  const old = messages.slice(0, boundary);
  let summary = await summarize(
    db,
    config,
    room,
    bot,
    old,
    maxTokens,
    summaryMaxChars,
    ttlHours,
    overrides,
    modelOverride,
    botAliases,
  );
  if (!summary) {
    return roomMessages(
      messages,
      bot,
      maxTokens,
      1500,
      images,
      botAliases,
      visionTokenAllowance,
    );
  }
  const coversIndex = messages.findIndex((message) => message.id === summary.coversThrough);
  const after = coversIndex >= 0 ? messages.slice(coversIndex + 1) : messages.slice(-keepRecent);
  const summaryTokens = Math.ceil(summary.summary.length / 4) + 8;
  const recentContext = roomMessages(
    after,
    bot,
    Math.max(600, maxTokens - summaryTokens),
    0,
    images,
    botAliases,
    visionTokenAllowance,
  );
  return [
    {
      role: 'system',
      content: `Earlier conversation summary (through ${summary.coversThrough}):\n${summary.summary}`,
    },
    ...recentContext,
  ];
}
