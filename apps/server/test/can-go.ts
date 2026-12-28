/**
 * The two lists "watched long ago" and "never watched" as "Sort out" has them, with choosing, preview and deleting:
 * what the tests of "Can go" ask of namarr, asked of the paths the page takes.
 */
import type { Db } from "@namarr/db";
import type { Category } from "~/lib/watched";
import { type SortItem, SortOutService } from "~/server/sortout.server";
import type { WatchedService } from "~/server/watched.server";

const REASON = { seen: "long", never: "never" } as const;

export function canGo(watched: WatchedService, db: Db, now: () => number) {
  const sortOut = new SortOutService({ db, watched, now });

  async function overview(fresh = false) {
    const o = await sortOut.overview(fresh);
    return { ...o, units: o.items.filter((i) => i.choice !== "keep").sort((a, b) => b.size - a.size || a.title.localeCompare(b.title)) };
  }

  /** Of an overview taken with these years. */
  const of = (units: SortItem[], category: Category) => units.filter((u) => u.reasons.some((r) => r.kind === REASON[category]));

  return {
    overview,
    of,
    /** Both lists, or one, for films and seasons watched or added before so many years. */
    async list(category: Category, years = category === "seen" ? 1 : 2, fresh = true) {
      sortOut.saveSettings(category === "seen" ? { seenYears: years } : { neverYears: years });
      return of((await overview(fresh)).units, category);
    },
    async keep(key: string) {
      await sortOut.choose(key, "keep");
    },
    kept: () => watched.kept(),
    unkeep: (k: Parameters<WatchedService["unkeep"]>[0]) => watched.unkeep(k),
    choose: (...args: Parameters<WatchedService["choose"]>) => watched.choose(...args),
    recover: () => watched.recover(),
    async preview(keys: string[]) {
      for (const key of keys) await sortOut.choose(key, "go");
      return sortOut.preview(keys);
    },
    remove: (chosen: { key: string; signature: string }[], backupDays?: number) => sortOut.remove(chosen, backupDays),
  };
}
