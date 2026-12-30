import type { Message } from '../shared/types.js';

/** The room history order the server uses: oldest first, then by id for equal times. */
export function compareMessages(a: Message, b: Message): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Merge a fetched history page with message copies already on screen. The page wins for
 * an id it contains (it may carry a newer edit or attachment state); extras that arrived
 * after the fetch began stay in the result instead of being overwritten by the page.
 */
export function mergeMessageHistory(page: Message[], extras: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const message of extras) byId.set(message.id, message);
  for (const message of page) byId.set(message.id, message);
  return [...byId.values()].sort(compareMessages);
}
