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

/** A file waits under this name while files take each other's places (A → B, B → A). No video ending: no scan picks it up. */
const PARKED = "namarr-swap-";
export const parkedName = (file: string, key: string) => `${file.slice(0, file.lastIndexOf("/") + 1)}${PARKED}${key}.tmp`;
export const isParked = (file: string) => file.slice(file.lastIndexOf("/") + 1).startsWith(PARKED);

/**
 * One item of every circle of names: with its files out of the way the rest is a chain (`orderMoves`). Empty when no
 * names go round.
 */
export function circleBreakers<T>(items: T[], movesOf: (item: T) => Moves): Set<T> {
  const ownerOf = new Map<string, T>();
  for (const item of items) for (const { from, to } of movesOf(item)) if (from !== to) ownerOf.set(pathKey(from), item);
  const breakers = new Set<T>();
  const state = new Map<T, "open" | "done">();
  /** Those whose names the item takes. */
  const nextOf = (item: T) =>
    movesOf(item).flatMap(({ from, to }) => {
      const owner = from === to ? undefined : ownerOf.get(pathKey(to));
      return owner !== undefined && owner !== item ? [owner] : [];
    });
  for (const start of items) {
    if (state.has(start)) continue;
    state.set(start, "open");
    // By hand instead of recursion, like `orderMoves`
    const path = [{ item: start, next: nextOf(start) }];
    while (path.length) {
      const { item, next } = path[path.length - 1]!;
      const before = next.pop();
      if (before === undefined) {
        state.set(item, "done");
        path.pop();
      } else if (!state.has(before)) {
        state.set(before, "open");
        path.push({ item: before, next: nextOf(before) });
      } else if (state.get(before) === "open") breakers.add(before);
    }
  }
  return breakers;
}

/**
 * The items that only work together: connected by their names, with names that go round somewhere among them. Such a
 * group is done completely or not at all.
 */
export function circleGroups<T>(items: T[], movesOf: (item: T) => Moves): T[][] {
  const breakers = circleBreakers(items, movesOf);
  if (!breakers.size) return [];
  const byName = new Map<string, T[]>();
  const namesOf = (item: T) =>
    movesOf(item)
      .filter((m) => m.from !== m.to)
      .flatMap((m) => [pathKey(m.from), pathKey(m.to)]);
  for (const item of items) for (const name of namesOf(item)) byName.set(name, [...(byName.get(name) ?? []), item]);
  const groups: T[][] = [];
  const seen = new Set<T>();
  for (const start of breakers) {
    if (seen.has(start)) continue;
    const group = new Set([start]);
    // A set grows while it is gone through
    for (const item of group) for (const name of namesOf(item)) for (const other of byName.get(name)!) group.add(other);
    for (const item of group) seen.add(item);
    groups.push(items.filter((i) => group.has(i)));
  }
  return groups;
}
