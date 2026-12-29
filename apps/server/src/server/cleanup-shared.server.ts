/** What the films and the series of "Clean up" tell their entries by. */
import { createHash } from "node:crypto";
import {
  allItems,
  type Db,
  fileArrivals,
  getJob,
  type LibraryFileRow,
  type LibraryFolder,
  type LibraryKeepKey,
  listQuasarrDownloads,
} from "@namarr/db";
import { estimatedSize } from "~/lib/library-savings";
import type { WatchedState } from "./watched.server.ts";

/** A film with fewer votes than this has no rating: a handful of votes says nothing. */
export const MIN_VOTES = 1000;
export const SEEN_YEARS = 1;
/** Never watched counts only where the server could have told for this long. */
export const NEVER_YEARS = 2;
/** What was watched, started or added within this time is not ticked along with all. */
export const RECENT_YEARS = 0.5;
export const YEAR_MS = 365.25 * 24 * 3600_000;

/** Whether the people whose watching counts are unknown: a favourite could look like nobody's. */
export const blind = (state: WatchedState, configured: boolean) => state.stale || (configured && (state.unchosen || !state.chosen.size));

/** What downloads of "Could be better" are loading for, or wait to be compared with. */
export function downloadsOnTheWay(db: Db): { of: string; season: number | null }[] {
  return listQuasarrDownloads(db).flatMap((d) => {
    const { wish } = d;
    if (!wish || wish.dismissed || d.state === "removed") return [];
    const job = d.importedJobId ? getJob(db, d.importedJobId) : undefined;
    const items = job ? allItems(db, job.id) : [];
    if (items.length && items.every((i) => i.state === "done" || i.state === "skipped")) return [];
    return [{ of: `${wish.provider}:${wish.kind}:${wish.externalId}`, season: d.season }];
  });
}

/** What converting these files is estimated to save, as the storage page says it; undefined: not worth it. */
export function savingsOf(files: LibraryFileRow[]): number | undefined {
  const saved = files.reduce((n, f) => {
    const after = estimatedSize(f);
    return after === undefined ? n : n + f.size - after;
  }, 0);
  return saved || undefined;
}

/**
 * When namarr brought a file into the library, told by its history. Renames and moves within the library folders are
 * followed back to where it came from: tidying names adds nothing. A download folder is one of the folders too, but no
 * library; of folders inside each other the innermost says.
 */
export function placedBy(db: Db, folders: LibraryFolder[]): (file: string) => number | undefined {
  const inside = (p: string) => {
    const [folder] = folders
      .filter((f) => p.startsWith(f.path.endsWith("/") ? f.path : `${f.path}/`))
      .sort((a, b) => b.path.length - a.path.length);
    return folder?.kind === "movies" || folder?.kind === "series";
  };
  const arrivals = fileArrivals(db);
  const byTarget = new Map<string, number[]>();
  for (const [n, a] of arrivals.entries()) byTarget.set(a.toPath, [...(byTarget.get(a.toPath) ?? []), n]);
  return (file) => {
    let at = file;
    let before = arrivals.length;
    for (;;) {
      const n = byTarget.get(at)?.findLast((i) => i < before);
      if (n === undefined) return undefined;
      const { fromPath, executedAt } = arrivals[n]!;
      if (!inside(fromPath)) return executedAt.getTime();
      [at, before] = [fromPath, n];
    }
  };
}

export const latest = (dates: (number | undefined)[]) => {
  const known = dates.filter((d): d is number => d !== undefined);
  return known.length ? Math.max(...known) : undefined;
};

/**
 * Of the title as it is matched, its files by the rows of the library (a file that left and came again is another one)
 * and what is known.
 */
export const markOf = (title: LibraryKeepKey, files: { id: number; path: string; size: number }[], known: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify([keyText(title), files.map((f) => [f.id, f.path, f.size]).sort((a, b) => Number(a[0]) - Number(b[0])), known ?? null]),
    )
    .digest("hex")
    .slice(0, 16);

export function groupBy<T, K>(list: T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of list) {
    const k = key(item);
    const group = out.get(k);
    if (group) group.push(item);
    else out.set(k, [item]);
  }
  return out;
}

export const keyText = (k: LibraryKeepKey) => `${k.provider}:${k.kind}:${k.externalId}:${k.season}`;
