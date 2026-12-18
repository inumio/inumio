const userBuckets = new Map<string, number[]>();
const roomBuckets = new Map<string, number[]>();
const WINDOW_MS = 60_000;

function live(bucket: number[], now: number): number[] {
  return bucket.filter((stamp) => now - stamp < WINDOW_MS);
}

/** Take one slot for the user and room, or refuse without taking either. */
export function allowRate(
  userId: string,
  roomId: string,
  userLimit: number,
  roomLimit: number,
  now = Date.now(),
): boolean {
  const user = live(userBuckets.get(userId) ?? [], now);
  const room = live(roomBuckets.get(roomId) ?? [], now);
  userBuckets.set(userId, user);
  roomBuckets.set(roomId, room);
  if (userLimit > 0 && user.length >= userLimit) return false;
  if (roomLimit > 0 && room.length >= roomLimit) return false;
  user.push(now);
  room.push(now);
  return true;
}

/** Test helper; a real restart clears the buckets. */
export function resetRateLimits(): void {
  userBuckets.clear();
  roomBuckets.clear();
}
