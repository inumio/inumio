import type { TypingUser } from './types.js';

/**
 * The names a viewer should read in a room's typing line: the viewer's own name is
 * filtered (the client does the same), and repeated names from overlapping lanes
 * or tabs collapse to one. Order follows the server snapshot.
 */
export function typingNames(users: TypingUser[], viewerUsername?: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const user of users) {
    if (!user.username || user.username === viewerUsername) continue;
    const key = user.username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(user.username);
  }
  return names;
}
