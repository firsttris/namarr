/**
 * "Sort out": films with the reasons why they might go, and seasons watched long ago or never. The user says keep,
 * can go or later; deleting is `WatchedService`'s (preview, backup, history, undo). Nothing is chosen on its own.
 */
import { createHash } from "node:crypto";
import { isParked } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allItems,
  type Db,
  dropChoice,
  getJob,
  getSettings,
  type LibraryChoice,
  type LibraryKeepKey,
  type LibraryTitleRow,
  listChoices,
  listCollections,
  listImdbRatings,
  listKeeps,
  listLibraryFiles,
  listLibraryTitles,
  listQuasarrDownloads,
  setChoice,
  setSettings,
  undoChoice,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import {
  addedOf,
  compareItems,
  DEFAULT_SORT,
  type Film,
  genreBars,
  isProtected,
  REASONS,
  type Reason,
  type ReasonKind,
  reasonsOf,
  type SortSettings,
  type Watch,
} from "~/lib/sortout";
import { isListed, type WatchedMode } from "~/lib/watched";
import type { DeleteResult, PreviewUnit, WatchedService, WatchedState } from "./watched.server.ts";
import type { UnitFiles } from "./watched-match.server.ts";
import { unitKey } from "./watched-match.server.ts";

export type SortItem = {
  key: string;
  titleId: number;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  season: number | null;
  files: number;
  size: number;
  poster: string | null;
  genres: string[];
  rating?: number;
  votes?: number;
  watch: "seen" | "started" | "never" | "unknown";
  lastPlayed?: number;
  /** Set when it was watched more than once. */
  plays?: number;
  /** A media server is set up and says nothing sure about it. */
  unsure?: boolean;
  /** "Could be better" has a download on its way for it. */
  download?: boolean;
  /** No date says since when it is there. */
  addedUnknown?: boolean;
  reasons: Reason[];
  choice?: LibraryChoice;
  /** The order of the choices: the later one is higher. */
  chosenAt?: number;
  part?: { name: string; index: number; owned: number; total: number };
};

export type CannotTell = { key: string; title: string; year: number | null; size: number; why: "noId" | "noRating" | "fewVotes" };

export type SortOverview = {
  configured: boolean;
  users: { key: string; name: string; server: string; chosen: boolean }[];
  mode: WatchedMode;
  /** Nobody has said yet whose watching counts: nothing is listed. */
  unchosen: boolean;
  stale: boolean;
  newUsers: string[];
  neverOff: boolean;
  plex: boolean;
  /** Films and seasons the servers do not say enough about. */
  unmatched: number;
  backupDays?: number;
  settings: SortSettings;
  /** Audio languages the files have. */
  languages: string[];
  ratings: { enabled: boolean; at?: number; error?: string; busy: boolean };
  info: { done: number; total: number; busy: boolean };
  items: SortItem[];
  /** Films without another reason whose rating cannot be told. */
  cannotTell: CannotTell[];
  /** Rating and votes of every film that has both: how many a threshold means. */
  rated: [number, number][];
  /** Chosen as "can go", and protected or not to be told by now. */
  heldBack: number;
  at: number;
};

type Deps = {
  db: Db;
  watched: WatchedService;
  ratings?: { busy: boolean; refresh: (now?: boolean) => Promise<void> };
  info?: { busy: boolean; state: { done: number; total: number }; fill: () => Promise<void> };
  now?: () => number;
};

type Collected = {
  item: SortItem;
  unit: UnitFiles;
  /** Films only: what the reasons come from. */
  film?: Film;
};

export class SortOutService {
  constructor(private readonly deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  settings(): SortSettings {
    const { sortOut, keepLanguages } = getSettings(this.deps.db);
    return {
      ...DEFAULT_SORT,
      ...sortOut,
      off: REASONS.filter((r) => sortOut?.off?.includes(r)),
      languages: sortOut?.languages ?? keepLanguages,
    };
  }

  saveSettings(patch: Partial<SortSettings>): void {
    setSettings(this.deps.db, { sortOut: { ...getSettings(this.deps.db).sortOut, ...patch } });
  }

  async setRatings(enabled: boolean): Promise<void> {
    const imdb = getSettings(this.deps.db).imdb;
    setSettings(this.deps.db, { imdb: { ...imdb, enabled, error: undefined } });
    if (enabled) void this.deps.ratings?.refresh(true);
  }

  /** The films and seasons that are listed now or may be: nothing protected, nothing kept without a choice. */
  private collect(state: WatchedState) {
    const { db, watched } = this.deps;
    const all = getSettings(db);
    const settings = this.settings();
    const configured = all.libraryRefresh.length > 0;
    // Without the people whose watching counts, a favourite could look like nobody's
    const blind = configured && (state.unchosen || state.stale || !state.chosen.size);
    const titles = listLibraryTitles(db);
    const files = listLibraryFiles(db);
    const titleById = new Map(titles.map((t) => [t.id, t]));
    const choices = new Map(listChoices(db).map((c) => [keyText(c), c]));
    const kept = new Set(listKeeps(db).map(keyText));
    const ratings = new Map(all.imdb?.enabled ? listImdbRatings(db).map((r) => [r.imdbId, r]) : []);
    const collections = new Map(listCollections(db).map((c) => [c.id, c]));
    const owned = groupBy(
      titles.filter((t) => t.kind === "movie" && t.collectionId),
      (t) => t.collectionId!,
    );
    const coming = downloadsOnTheWay(db);
    const onTheWay = (t: LibraryTitleRow, season: number | null) =>
      coming.some(
        (d) => d.of === `${t.provider}:${t.kind}:${t.externalId}` && (d.season === null || season === null || d.season === season),
      )
        ? true
        : undefined;
    const watches = blind ? new Map<number, Watch>() : watched.films(state);
    const movieFiles = groupBy(
      files.filter((f) => titleById.get(f.titleId)?.kind === "movie" && !isParked(f.path) && !isExtra(f.path)),
      (f) => f.titleId,
    );

    const films = [...movieFiles].map(([titleId, own]) => {
      const title = titleById.get(titleId)!;
      const r = title.imdbId ? ratings.get(title.imdbId) : undefined;
      const film: Film = {
        rating: r && r.rating !== null && r.votes !== null ? { rating: r.rating, votes: r.votes } : undefined,
        genres: title.genres ?? [],
        files: own,
        watch: watches.get(titleId),
      };
      return { title, own, film };
    });
    const bars = genreBars(
      films.map((f) => f.film),
      settings.minVotes,
    );

    const out = new Map<string, Collected>();
    const cannotTell: CannotTell[] = [];
    let heldBack = 0;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    for (const { title, own, film } of films) {
      const key = unitKey(title.id, null);
      const identity = identityOf(title, -1);
      const choice = choices.get(keyText(identity));
      if (kept.has(keyText(identity)) && choice?.choice !== "keep") continue;
      if (blind || isProtected(film, this.now())) {
        if (choice?.choice === "go") heldBack++;
        continue;
      }
      const reasons = reasonsOf(film, settings, bars, this.now());
      const size = own.reduce((n, f) => n + f.size, 0);
      if (!reasons.length && !choice) {
        // Only what was looked up: not before the source was asked for the ID, or the file for the rating
        const why = !title.imdbId
          ? title.infoAt
            ? "noId"
            : undefined
          : !ratings.has(title.imdbId)
            ? undefined
            : !film.rating
              ? "noRating"
              : film.rating.votes < settings.minVotes
                ? "fewVotes"
                : undefined;
        if (why) cannotTell.push({ key, title: title.title, year: title.year, size, why });
        continue;
      }
      const parts = title.collectionId ? collections.get(title.collectionId) : undefined;
      const released = parts?.parts
        .filter((p) => p.releaseDate && p.releaseDate <= today)
        .sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!));
      const index = released ? released.findIndex((p) => p.id === title.tmdbId) + 1 : 0;
      const watch = film.watch;
      const item: SortItem = {
        key,
        titleId: title.id,
        kind: "movie",
        title: title.title,
        year: title.year,
        season: null,
        files: own.length,
        size,
        poster: title.poster,
        genres: film.genres,
        ...film.rating,
        watch: !watch || watch.unsure ? "unknown" : !watch.touched ? "never" : watch.seenByAnyone ? "seen" : "started",
        lastPlayed: watch?.undated ? undefined : watch?.lastPlayed,
        plays: (watch?.plays ?? 0) > 1 ? watch!.plays : undefined,
        unsure: configured && (!watch || watch.unsure) ? true : undefined,
        addedUnknown: addedOf(film) === undefined ? true : undefined,
        download: onTheWay(title, null),
        reasons,
        choice: choice?.choice,
        chosenAt: choice?.id,
        part: index ? { name: parts!.name, index, owned: owned.get(title.collectionId!)!.length, total: released!.length } : undefined,
      };
      const unit: UnitFiles = { ...item, state: "never", fileRows: own, row: title };
      out.set(key, { item, unit, film });
    }

    const matched = blind ? { units: [], unmatched: 0 } : watched.match(state);
    for (const unit of matched.units) {
      if (unit.kind !== "series") continue;
      const listed = isListed(unit, unit.state, unit.state === "seen" ? settings.seenYears : settings.neverYears, this.now());
      const kind: ReasonKind = unit.state === "seen" ? "long" : "never";
      // Watched again or fetched again: a choice made before does not stand
      if (!listed) continue;
      const reasons: Reason[] = settings.off.includes(kind)
        ? []
        : [unit.state === "seen" ? { kind: "long", date: unit.lastSeen! } : { kind: "never", since: unit.since! }];
      const choice = choices.get(keyText(identityOf(unit.row, unit.season!)));
      if (!reasons.length && !choice) continue;
      const item: SortItem = {
        key: unit.key,
        titleId: unit.titleId,
        kind: "series",
        title: unit.title,
        year: unit.year,
        season: unit.season,
        files: unit.files,
        size: unit.size,
        poster: unit.row.poster,
        genres: unit.row.genres ?? [],
        watch: unit.state,
        lastPlayed: unit.lastSeen,
        download: onTheWay(unit.row, unit.season),
        reasons,
        choice: choice?.choice,
        chosenAt: choice?.id,
      };
      out.set(unit.key, { item, unit });
    }
    // A season chosen before that is not on the lists any more
    for (const c of choices.values()) {
      if (c.choice !== "go" || c.season < 0) continue;
      const title = titles.find((t) => t.provider === c.provider && t.kind === c.kind && t.externalId === c.externalId);
      if (title && !out.has(unitKey(title.id, c.season))) heldBack++;
    }
    return { out, cannotTell, heldBack, unmatched: matched.unmatched, films, settings };
  }

  async overview(fresh = false): Promise<SortOverview> {
    const { db, watched, ratings, info } = this.deps;
    // In the background: neither is waited for
    void info?.fill();
    void ratings?.refresh();
    const state = await watched.read(fresh);
    const all = getSettings(db);
    const { out, cannotTell, heldBack, unmatched, films, settings } = this.collect(state);
    const found = films.flatMap((f) => f.own.flatMap((file) => file.media?.audio.flatMap((a) => a.language ?? []) ?? []));
    return {
      configured: all.libraryRefresh.length > 0,
      users: state.servers.flatMap((s) =>
        s.users.map((u) => ({ key: u.key, name: u.name, server: s.name, chosen: state.chosen.has(u.key) })),
      ),
      mode: all.watched?.mode ?? "all",
      unchosen: state.unchosen,
      stale: state.stale,
      newUsers: state.newUsers,
      neverOff: state.neverOff,
      // What Plex cannot tell matters only while its people count
      plex: state.servers.some((s) => s.target.kind === "plex" && s.users.some((u) => state.chosen.has(u.key))),
      unmatched,
      backupDays: all.backupDays,
      settings,
      languages: [...new Set(found)].filter((l) => l !== "und").sort(),
      ratings: { enabled: Boolean(all.imdb?.enabled), at: all.imdb?.at, error: all.imdb?.error, busy: Boolean(ratings?.busy) },
      info: { ...(info?.state ?? { done: 0, total: 0 }), busy: Boolean(info?.busy) },
      items: [...out.values()].map((c) => c.item).sort(compareItems("reasons")),
      cannotTell,
      rated: films.flatMap((f): [number, number][] => (f.film.rating ? [[f.film.rating.rating, f.film.rating.votes]] : [])),
      heldBack,
      at: state.at,
    };
  }

  /** The plot of a film, for the card of the pass. */
  plot(titleId: number): string | null {
    return listLibraryTitles(this.deps.db).find((t) => t.id === titleId)?.overview ?? null;
  }

  /** Undefined: the title is gone. */
  private identity(key: string): (LibraryKeepKey & { title: string }) | undefined {
    const [id, season] = key.split(":");
    const title = listLibraryTitles(this.deps.db).find((t) => t.id === Number(id));
    if (!title) return undefined;
    return { ...identityOf(title, season === "m" ? -1 : Number(season)), title: title.title };
  }

  /** `null`: not chosen any more. */
  async choose(key: string, choice: LibraryChoice | null): Promise<void> {
    const identity = this.identity(key);
    if (!identity) throw new Error(msg("gone_skip_changed"));
    if (choice) setChoice(this.deps.db, identity, choice);
    else dropChoice(this.deps.db, identity);
  }

  /** Takes back the latest choice and says which film or season it was. */
  undo(): string | undefined {
    const last = undoChoice(this.deps.db);
    if (!last) return undefined;
    const title = listLibraryTitles(this.deps.db).find(
      (t) => t.provider === last.provider && t.kind === last.kind && t.externalId === last.externalId,
    );
    return title && unitKey(title.id, last.season < 0 ? null : last.season);
  }

  /** What may be deleted: chosen, and still neither protected nor kept. */
  private eligible = (state: WatchedState) =>
    new Map([...this.collect(state).out].flatMap(([key, c]) => (c.item.choice === "go" ? [[key, c.unit] as const] : [])));

  /**
   * What is known about watching, as one short mark: a preview holds for this knowledge, and after another one nothing
   * is deleted without looking again.
   */
  private marks(state: WatchedState): Map<string, string> {
    return new Map(
      [...this.collect(state).out].map(([key, c]) => {
        const known = c.film ? c.film.watch : [c.item.watch, c.item.lastPlayed];
        return [
          key,
          createHash("sha256")
            .update(JSON.stringify(known ?? null))
            .digest("hex")
            .slice(0, 16),
        ];
      }),
    );
  }

  async preview(keys: string[]): Promise<PreviewUnit[]> {
    const units = await this.deps.watched.preview(keys, this.eligible);
    const marks = this.marks(await this.deps.watched.read(false));
    return units.map((u) => ("signature" in u ? { ...u, signature: `${u.signature}:${marks.get(u.key)}` } : u));
  }

  async remove(chosen: { key: string; signature: string }[], backupDays?: number): Promise<DeleteResult[]> {
    // Read before: the library forgets the files of what is deleted
    const identities = new Map(chosen.map(({ key }) => [key, this.identity(key)]));
    const signed = new Map(chosen.map(({ key, signature }) => [key, signature.split(":")]));
    // Against what the servers say now: the deletion asks them itself
    const eligible = (state: WatchedState) => {
      const marks = this.marks(state);
      return new Map([...this.eligible(state)].filter(([key]) => signed.get(key)?.[1] === marks.get(key)));
    };
    const files = chosen.map(({ key }) => ({ key, signature: signed.get(key)![0]! }));
    const results = await this.deps.watched.remove(files, eligible, backupDays);
    for (const r of results) if (r.status === "deleted") dropChoice(this.deps.db, identities.get(r.key)!);
    return results;
  }
}

const identityOf = (t: LibraryTitleRow, season: number): LibraryKeepKey => ({
  provider: t.provider,
  kind: t.kind,
  externalId: t.externalId,
  season,
});

/** Downloads of "Could be better" that are loading or wait to be compared. */
function downloadsOnTheWay(db: Db): { of: string; season: number | null }[] {
  return listQuasarrDownloads(db).flatMap((d) => {
    const { wish } = d;
    if (!wish || wish.dismissed || d.state === "removed") return [];
    const job = d.importedJobId ? getJob(db, d.importedJobId) : undefined;
    const items = job ? allItems(db, job.id) : [];
    if (items.length && items.every((i) => i.state === "done" || i.state === "skipped")) return [];
    return [{ of: `${wish.provider}:${wish.kind}:${wish.externalId}`, season: d.season }];
  });
}

function groupBy<T, K>(list: T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of list) {
    const k = key(item);
    const group = out.get(k);
    if (group) group.push(item);
    else out.set(k, [item]);
  }
  return out;
}

const keyText = (k: LibraryKeepKey) => `${k.provider}:${k.kind}:${k.externalId}:${k.season}`;
