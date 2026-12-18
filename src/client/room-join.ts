/**
 * The first client build could be served by an older server whose /api/rooms response
 * predated public-room discovery. That server only returned rooms the viewer was already in,
 * so a missing flag means "joined", not "join this public channel".
 */
export function isJoined(room: { joined?: boolean | undefined }): boolean {
  return room.joined !== false;
}
