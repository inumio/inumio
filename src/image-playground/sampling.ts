/**
 * The landing page shows a small, recent selection rather than the whole gallery. The
 * newest image is always present so a just-saved result is not hidden by the random draw.
 */
export function sampleRecentImages<T>(
  newestFirst: readonly T[],
  limit: number,
  windowSize: number,
  rng: () => number = Math.random,
): T[] {
  if (limit <= 0 || newestFirst.length === 0) return [];
  const recent = newestFirst.slice(0, Math.max(1, windowSize));
  if (recent.length <= limit) return shuffle([...recent], rng);

  const [newest, ...pool] = recent;
  const chosen = newest === undefined ? [] : [newest];
  while (chosen.length < limit && pool.length > 0) {
    const index = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
    const [picked] = pool.splice(index, 1);
    if (picked !== undefined) chosen.push(picked);
  }
  return shuffle(chosen, rng);
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapWith = Math.min(index, Math.max(0, Math.floor(rng() * (index + 1))));
    const value = items[index]!;
    items[index] = items[swapWith]!;
    items[swapWith] = value;
  }
  return items;
}
