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
