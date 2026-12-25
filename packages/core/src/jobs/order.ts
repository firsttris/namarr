export type Moves = { from: string; to: string }[];

/**
 * The order in which files can take over each other's names: E03 → E04 comes before E02 → E03, or the second would
 * hit a file that is only on its way. `stuck`: files whose names go round in a circle (or hang behind one).
 */
export function orderMoves<T>(items: T[], movesOf: (item: T) => Moves): { ordered: T[]; stuck: Set<T> } {
  const ownerOf = new Map<string, T>();
  for (const item of items) for (const { from, to } of movesOf(item)) if (from !== to) ownerOf.set(from, item);
  const ordered: T[] = [];
  const stuck = new Set<T>();
  const seen = new Map<T, "open" | "done">();
  for (const start of items) {
    // By hand instead of recursion: a season shifted by one is one long chain
    const path: { item: T; next: T[] }[] = [];
    const enter = (item: T) => {
      seen.set(item, "open");
      const next = movesOf(item)
        .map(({ to }) => ownerOf.get(to))
        .filter((o): o is T => o !== undefined && o !== item);
      path.push({ item, next });
    };
    if (!seen.has(start)) enter(start);
    while (path.length) {
      const { item, next } = path.at(-1)!;
      const before = next.pop();
      if (before === undefined) {
        path.pop();
        seen.set(item, "done");
        ordered.push(item);
        if (stuck.has(item) && path.length) stuck.add(path.at(-1)!.item);
      } else if (seen.get(before) === "open") {
        stuck.add(item);
        stuck.add(before);
      } else if (!seen.has(before)) enter(before);
      else if (stuck.has(before)) stuck.add(item);
    }
  }
  return { ordered, stuck };
}
