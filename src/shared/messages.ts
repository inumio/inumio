import type { Message } from './types.js';

/** Shared message-body rules; the server remains the authority. */
export const MESSAGE_MAX = 8000;
export const MESSAGE_COUNTER_VISIBLE_AT = 7000;

/**
 * The server trims the body and counts JavaScript string length (UTF-16 code units).
 * Keep the client count identical so a message accepted here is accepted there.
 */
export function messageCharacterCount(value: string): number {
  return value.trim().length;
}

export function messageLengthProblem(value: string, max: number = MESSAGE_MAX): string | null {
  const length = messageCharacterCount(value);
  if (length <= max) return null;
  return `Messages can be at most ${max} characters; this one has ${length}.`;
}

/** Visual role of one message after consecutive-author grouping. */
export type MessageGroupPosition = 'single' | 'start' | 'middle' | 'end';

/** A run of messages from one author stays grouped while the gap is at most this. */
export const MESSAGE_GROUP_WINDOW_MS = 2 * 60 * 1000;

function sameVisibleDay(firstTime: number, secondTime: number): boolean {
  return new Date(firstTime).toDateString() === new Date(secondTime).toDateString();
}

/**
 * Classify each message into a group position. A group needs the same author on
 * back-to-back messages, no date boundary, and a gap of no more than two minutes.
 * The date check matches the separators rendered by the client, which are local-day
 * based, so a group can never straddle a visible day boundary.
 */
export function messageGroupPositions(messages: readonly Message[]): MessageGroupPosition[] {
  const positions: MessageGroupPosition[] = messages.map(() => 'single');
  let start = 0;

  while (start < messages.length) {
    let end = start;
    while (end + 1 < messages.length) {
      const previous = messages[end];
      const current = messages[end + 1];
      if (!previous || !current) break;
      if (previous.author.id !== current.author.id) break;
      const previousTime = Date.parse(previous.createdAt);
      const currentTime = Date.parse(current.createdAt);
      if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime)) break;
      if (currentTime < previousTime || currentTime - previousTime > MESSAGE_GROUP_WINDOW_MS) break;
      if (!sameVisibleDay(previousTime, currentTime)) break;
      end += 1;
    }

    if (end > start) {
      positions[start] = 'start';
      for (let index = start + 1; index < end; index += 1) positions[index] = 'middle';
      positions[end] = 'end';
    }
    start = end + 1;
  }

  return positions;
}
