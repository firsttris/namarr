export type Moves = { from: string; to: string }[];

/** The same name for two spellings that are one file on macOS, exFAT and SMB. */
export const pathKey = (p: string) => p.normalize("NFC").toLowerCase();

/**
 * The order in which files can take over each other's names: E03 → E04 comes before E02 → E03, or the second would
 * hit a file that is only on its way. Names that go round in a circle come in any order: they cannot be solved.
 */
export function orderMoves<T>(items: T[], movesOf: (item: T) => Moves): T[] {
  const ownerOf = new Map<string, T>();
  for (const item of items) for (const { from, to } of movesOf(item)) if (from !== to) ownerOf.set(pathKey(from), item);
  const ordered: T[] = [];
  const seen = new Set<T>();
  for (const start of items) {
    // By hand instead of recursion: a season shifted by one is one long chain
    const path: { item: T; next: T[] }[] = [];
    const enter = (item: T) => {
      if (seen.has(item)) return;
      seen.add(item);
      const next = movesOf(item)
        .map(({ to }) => ownerOf.get(pathKey(to)))
        .filter((o): o is T => o !== undefined && o !== item);
      path.push({ item, next });
    };
    enter(start);
    while (path.length) {
      const { item, next } = path.at(-1)!;
      const before = next.pop();
      if (before !== undefined) enter(before);
      else {
        path.pop();
        ordered.push(item);
      }
    }
  }
  return ordered;
}
