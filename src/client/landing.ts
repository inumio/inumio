import type { Room } from '../shared/types.js';
import { isJoined } from './room-join.js';

/**
 * The sidebar's row order: Favorites, then Channels, then Direct Messages. `GET /api/rooms`
 * already returns this order, but re-deriving it from the flags keeps the landing choice
 * tied to what the left sidebar actually shows.
 */
function sidebarOrder(rooms: readonly Room[]): Room[] {
  const joined = rooms.filter((room) => isJoined(room));
  return [
    ...joined.filter((room) => room.isFavorite),
    ...joined.filter((room) => !room.isFavorite && room.kind === 'channel'),
    ...joined.filter((room) => !room.isFavorite && room.kind === 'dm'),
  ];
}

/**
 * Which room a signed-in account lands in when the entry URL does not name a room.
 *
 * - A direct message with unread traffic wins, even over a favorite channel. Opening it
 *   marks it read, so the next login returns to the ordinary landing.
 * - Otherwise it is the first joined row in the sidebar order, which puts a favorite first.
 * - No joined rows returns `undefined`: the caller opens the Directory, so a new account
 *   chooses its own first channel instead of being auto-joined to a public one.
 *
 * Explicit `/channel/...` and `/direct/...` URLs do not use this function; they win.
 */
export function landingRoom(rooms: readonly Room[]): Room | undefined {
  const ordered = sidebarOrder(rooms);
  return ordered.find((room) => room.kind === 'dm' && room.unreadCount > 0) ?? ordered[0];
}
