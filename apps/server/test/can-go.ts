/**
 * The films "not watched for long" and "never watched" as "Clean up" filters them, with keeping, preview and deleting:
 * what the tests of deleting ask of namarr, asked of the paths the page takes.
 */
import { type Db, listKeeps } from "@namarr/db";
import { type CleanupFilm, filmSize } from "~/lib/cleanup";
import { CleanupService } from "~/server/cleanup.server";
import type { WatchedService } from "~/server/watched.server";

export type Category = "seen" | "never";
const WATCH = { seen: "long", never: "never" } as const;

/** Shared, as a preview may be confirmed by namarr after a restart. */
const asked = new Map<string, { id: number; versions: number[]; mark: string }>();

export function canGo(watched: WatchedService, db: Db, now: () => number) {
  const cleanup = new CleanupService({ db, watched, now });

  async function overview(fresh = false) {
    if (fresh) await watched.read(true).catch(() => {});
    const o = await cleanup.overview();
    const state = await watched.read(false);
    const { plex, neverOff } = await cleanup.settingsStatus();
    return {
      ...o,
      plex,
      neverOff,
      users: state.servers.flatMap((s) => s.users.map((u) => ({ key: u.key, name: u.name, chosen: state.chosen.has(u.key) }))),
      mode: "all" as const,
      unchosen: state.unchosen,
      stale: state.stale,
      newUsers: state.newUsers,
      units: o.films
        .filter((f) => !f.kept)
        .sort((a, b) => filmSize(b) - filmSize(a) || a.title.localeCompare(b.title))
        .map((f) => ({ ...f, key: String(f.id) })),
    };
  }

  const of = (units: (CleanupFilm & { key: string })[], category: Category) => units.filter((u) => u.watch === WATCH[category]);

  return {
    overview,
    of,
    /** Both lists, or one, for films watched or added before so many years. */
    async list(category: Category, _years?: number, fresh = true) {
      return of((await overview(fresh)).units, category);
    },
    async keep(key: string) {
      cleanup.keep([Number(key)]);
    },
    kept: () => listKeeps(db),
    unkeep: (id: number) => cleanup.unkeep([id]),
    choose: (...args: Parameters<WatchedService["choose"]>) => watched.choose(...args),
    recover: () => watched.recover(),
    async preview(keys: string[]) {
      const films = (await cleanup.overview()).films;
      const chosen = keys.map((key) => {
        const film = films.find((f) => f.id === Number(key));
        const c = { id: Number(key), versions: film?.versions.map((v) => v.id) ?? [Number(key)], mark: film?.mark ?? "" };
        asked.set(key, c);
        return c;
      });
      return cleanup.preview(chosen);
    },
    remove: (chosen: { key: string; signature: string }[], backupDays?: number) =>
      cleanup.remove(
        chosen.map((c) => ({ ...asked.get(c.key)!, signature: c.signature })),
        backupDays,
      ),
  };
}
