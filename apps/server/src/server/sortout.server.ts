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
  fileArrivals,
  getJob,
  getSettings,
  type LibraryChoice,
  type LibraryFolder,
  type LibraryKeepKey,
  type LibraryTitleRow,
  listChoices,
  listCollections,
  listImdbRatings,
  listKeeps,
  listLibraryFiles,
  listLibraryTitles,
  listOmdbRatings,
  listQuasarrDownloads,
  type OmdbRating,
  replaceImdbRatings,
  setChoice,
  setSettings,
  undoChoice,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import {
  addedOf,
  type Critics,
  compareItems,
  DEFAULT_SORT,
  type Film,
  genreBars,
  isProtected,
  type Opinion,
  opinionOf,
  REASONS,
  type Reason,
  type ReasonKind,
  reasonsOf,
  type SortSettings,
  type Watch,
} from "~/lib/sortout";
import { isListed, type WatchedMode } from "~/lib/watched";
import type { CriticsFilm, OmdbRatings, OmdbStatus } from "./omdb.server.ts";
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
  /** Set only when critics' ratings are turned on; each value with where it is from. */
  critics?: CriticsShown;
  opinion?: Opinion;
  watch: "seen" | "started" | "never" | "unknown";
  lastPlayed?: number;
  /** Set when it was watched, and played more than once. */
  plays?: number;
  /** `plays` counts starts (Jellyfin and Emby). */
  starts?: boolean;
  /** Watched at a time nobody noted. */
  undated?: boolean;
  /** The files and what is known about watching, as shown: what a choice is bound to. */
  mark: string;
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

export type CriticsShown = {
  percent?: { value: number; from: "omdb" | "plex" | "jellyfin" | "emby" };
  /** Only OMDb has it. */
  metascore?: number;
};

/** What OMDb says, else what the media server has stored. */
function criticsShown(watch: Watch | undefined, omdb: OmdbRating | undefined): CriticsShown | undefined {
  const percent =
    omdb?.tomatoes != null
      ? { value: omdb.tomatoes, from: "omdb" as const }
      : watch?.critic && { value: watch.critic.percent, from: watch.critic.server };
  const metascore = omdb?.metascore ?? undefined;
  return percent || metascore !== undefined
    ? { ...(percent ? { percent } : {}), ...(metascore !== undefined ? { metascore } : {}) }
    : undefined;
}

const numbers = (c: CriticsShown | undefined): Critics | undefined => c && { percent: c.percent?.value, metascore: c.metascore };

export type CannotTell = { key: string; title: string; year: number | null; size: number; why: "noId" | "noRating" | "fewVotes" };

export type SortOverview = {
  configured: boolean;
  users: { key: string; name: string; server: string; chosen: boolean }[];
  mode: WatchedMode;
  /** Nobody has said yet whose watching counts: nothing is listed. */
  unchosen: boolean;
  stale: boolean;
  /** The media server was taken out of the settings and the people chosen on it are still saved. */
  serverGone: boolean;
  newUsers: string[];
  neverOff: boolean;
  plex: boolean;
  /** Films and seasons the servers do not say enough about. */
  unmatched: number;
  backupDays?: number;
  settings: SortSettings;
  /** The languages understood were taken from "languages to keep", nobody chose them here. */
  languagesPrefilled: boolean;
  /** Audio languages the files have. */
  languages: string[];
  ratings: { enabled: boolean; at?: number; error?: string; busy: boolean };
  info: { done: number; total: number; busy: boolean };
  /** Set only when critics' ratings are turned on. */
  critics?: OmdbStatus;
  items: SortItem[];
  /** Films without another reason whose rating cannot be told. */
  cannotTell: CannotTell[];
  /** Rating and votes of every film that has both: how many a threshold means. */
  rated: [number, number][];
  /** Chosen as "can go", and protected or changed by now: the choice is gone. */
  heldBack: number;
  at: number;
};

type Deps = {
  db: Db;
  watched: WatchedService;
  ratings?: { busy: boolean; refresh: (now?: boolean) => Promise<void> };
  omdb?: Pick<OmdbRatings, "load" | "status" | "cancel" | "forget">;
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
    setSettings(this.deps.db, { imdb: { ...imdb, enabled, at: enabled ? imdb?.at : undefined, error: undefined } });
    // Off and on starts anew: a file is measured against the ratings held, which may be what keeps it out
    if (!enabled) replaceImdbRatings(this.deps.db, []);
    if (enabled) void this.deps.ratings?.refresh(true);
  }

  setCritics(enabled: boolean): void {
    const { critics } = getSettings(this.deps.db);
    setSettings(this.deps.db, { critics: { ...critics, enabled } });
    // Turned on again is "try again"
    if (enabled) this.deps.omdb?.forget();
    else this.deps.omdb?.cancel();
  }

  /** Asks OMDb for what is missing, without the page being open; the day's requests go on the next day. */
  async loadCritics(): Promise<void> {
    const { critics, omdbApiKey } = getSettings(this.deps.db);
    // All answered last time: what is new since is asked for when the page is opened
    if (!critics?.enabled || !omdbApiKey || critics.pending === false) return;
    const state = await this.deps.watched.read(false);
    await this.deps.omdb?.load(this.collect(state).wanted);
  }

  /**
   * The films and seasons that are listed now or may be: nothing protected, nothing kept without a choice. A choice to
   * go or to wait that no longer holds counts as none; `forget` also removes it.
   */
  private collect(state: WatchedState, forget = false) {
    const { db, watched } = this.deps;
    const all = getSettings(db);
    const settings = this.settings();
    const configured = all.libraryRefresh.length > 0;
    // Without the people whose watching counts, a favourite could look like nobody's
    const blind = state.stale || (configured && (state.unchosen || !state.chosen.size));
    const titles = listLibraryTitles(db);
    const files = listLibraryFiles(db);
    const titleById = new Map(titles.map((t) => [t.id, t]));
    const choices = new Map(listChoices(db).map((c) => [keyText(c), c]));
    const kept = new Set(listKeeps(db).map(keyText));
    const ratings = new Map(all.imdb?.enabled ? listImdbRatings(db).map((r) => [r.imdbId, r]) : []);
    const critics = Boolean(all.critics?.enabled);
    const omdb = new Map(critics ? listOmdbRatings(db).map((r) => [r.imdbId, r]) : []);
    /** Films OMDb is worth asking about: listed, or near enough that critics could list them. */
    const wanted: (CriticsFilm & { rating?: number })[] = [];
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
      const shown = critics ? criticsShown(film.watch, title.imdbId ? omdb.get(title.imdbId) : undefined) : undefined;
      film.critics = numbers(shown);
      return { title, own, film, shown };
    });
    const placed = placedBy(db, all.folders);
    for (const f of films) f.film.placed = latest(f.own.map((file) => placed(file.path)));
    const marks = new Map<string, string>();
    /** A choice to go or to wait stands for the films and the knowledge it was made with, and nothing protected. */
    const judged = new Set<string>();
    const holding = (identity: LibraryKeepKey, mark: string | undefined) => {
      judged.add(keyText(identity));
      const choice = choices.get(keyText(identity));
      if (!choice || choice.choice === "keep" || (mark !== undefined && choice.mark === mark)) return choice;
      if (choice.choice === "go") heldBack++;
      // A "keep" that it replaced stands again: an old page must not undo it
      const keep = choice.before?.choice === "keep";
      if (forget) {
        if (keep) undoChoice(db, identity);
        else dropChoice(db, identity);
      }
      return keep ? { ...choice, choice: "keep" as const } : undefined;
    };
    const bars = genreBars(
      films.map((f) => f.film),
      settings.minVotes,
    );

    const out = new Map<string, Collected>();
    const cannotTell: CannotTell[] = [];
    let heldBack = 0;

    const today = new Date(this.now()).toISOString().slice(0, 10);
    for (const { title, own, film, shown } of films) {
      const key = unitKey(title.id, null);
      const identity = identityOf(title, -1);
      // Nothing is known that may be acted on, nor a choice judged
      if (blind) continue;
      if (kept.has(keyText(identity)) && choices.get(keyText(identity))?.choice !== "keep") continue;
      const protectedNow = isProtected(film, this.now());
      const mark = markOf(identity, own, film.watch && watchFacts(film.watch));
      const choice = holding(identity, protectedNow ? undefined : mark);
      if (protectedNow) continue;
      marks.set(key, mark);
      const reasons = reasonsOf(film, settings, bars, this.now());
      const near = film.rating && film.rating.votes >= settings.minVotes && film.rating.rating < settings.goodRating;
      if (critics && title.imdbId && (near || reasons.length || choice))
        wanted.push({ imdbId: title.imdbId, year: title.year, rating: film.rating?.rating });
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
        critics: shown,
        opinion: critics ? opinionOf(film, settings) : undefined,
        watch:
          !watch || watch.unsure
            ? "unknown"
            : !watch.touched
              ? "never"
              : watch.seenByAnyone
                ? "seen"
                : // Unmarked after it was finished, or started more often: nobody knows
                  watch.started || watch.unfinished
                  ? "started"
                  : "unknown",
        lastPlayed: watch?.undated ? undefined : watch?.lastPlayed,
        plays: watch?.seenByAnyone && (watch.plays ?? 0) > 1 ? watch.plays : undefined,
        starts: watch?.starts,
        undated: watch && !watch.unsure && watch.seenByAnyone && watch.undated ? true : undefined,
        mark,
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
      // What namarr put there counts as added, for a season too
      const put = latest(unit.fileRows.map((f) => placed(f.path)));
      const dated = (date: number | undefined) => (date === undefined || put === undefined ? date : Math.max(date, put));
      const since = dated(unit.since);
      const listed = isListed(
        { ...unit, added: dated(unit.added), since },
        unit.state,
        unit.state === "seen" ? settings.seenYears : settings.neverYears,
        this.now(),
      );
      const kind: ReasonKind = unit.state === "seen" ? "long" : "never";
      // Watched again or fetched again: a choice made before does not stand
      const identity = identityOf(unit.row, unit.season!);
      const mark = markOf(identity, unit.fileRows, [unit.state, unit.lastSeen ?? null]);
      const choice = holding(identity, listed ? mark : undefined);
      if (!listed) continue;
      marks.set(unit.key, mark);
      const reasons: Reason[] = settings.off.includes(kind)
        ? []
        : [unit.state === "seen" ? { kind: "long", date: unit.lastSeen! } : { kind: "never", since: since! }];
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
        mark,
        lastPlayed: unit.lastSeen,
        download: onTheWay(unit.row, unit.season),
        reasons,
        choice: choice?.choice,
        chosenAt: choice?.id,
      };
      out.set(unit.key, { item, unit });
    }
    // A season that is on no list by now (a favourite, started, unknown to the server) ends its choice as well
    if (!blind) for (const c of choices.values()) if (c.season >= 0 && !judged.has(keyText(c))) holding(c, undefined);
    // The weakest first: the day's requests may not reach them all
    wanted.sort((a, b) => (a.rating ?? 11) - (b.rating ?? 11));
    const once = [...new Map(wanted.map(({ imdbId, year }) => [imdbId, { imdbId, year }])).values()];
    return { out, marks, cannotTell, heldBack, unmatched: matched.unmatched, films, settings, wanted: once };
  }

  async overview(fresh = false): Promise<SortOverview> {
    const { db, watched, ratings, info } = this.deps;
    // In the background: neither is waited for
    void info?.fill();
    void ratings?.refresh();
    const state = await watched.read(fresh);
    const all = getSettings(db);
    const { out, cannotTell, heldBack, unmatched, films, settings, wanted } = this.collect(state, true);
    const critics = all.critics?.enabled;
    if (critics) void this.deps.omdb?.load(wanted);
    const found = films.flatMap((f) => f.own.flatMap((file) => file.media?.audio.flatMap((a) => a.language ?? []) ?? []));
    return {
      configured: all.libraryRefresh.length > 0,
      users: state.servers.flatMap((s) =>
        s.users.map((u) => ({ key: u.key, name: u.name, server: s.name, chosen: state.chosen.has(u.key) })),
      ),
      mode: all.watched?.mode ?? "all",
      unchosen: state.unchosen,
      stale: state.stale,
      serverGone: !all.libraryRefresh.length && state.stale,
      newUsers: state.newUsers,
      neverOff: state.neverOff,
      // What Plex cannot tell matters only while its people count
      plex: state.servers.some((s) => s.target.kind === "plex" && s.users.some((u) => state.chosen.has(u.key))),
      unmatched,
      backupDays: all.backupDays,
      settings,
      languagesPrefilled: !all.sortOut?.languages && Boolean(all.keepLanguages?.length),
      languages: [...new Set(found)].filter((l) => l !== "und").sort(),
      ratings: { enabled: Boolean(all.imdb?.enabled), at: all.imdb?.at, error: all.imdb?.error, busy: Boolean(ratings?.busy) },
      info: { ...(info?.state ?? { done: 0, total: 0 }), busy: Boolean(info?.busy) },
      ...(critics && this.deps.omdb ? { critics: this.deps.omdb.status(wanted) } : {}),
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

  /**
   * `null`: not chosen any more. `mark`: what the page showed when the choice was made; without it, what is known now.
   */
  async choose(key: string, choice: LibraryChoice | null, mark?: string): Promise<void> {
    const identity = this.identity(key);
    if (!identity) throw new Error(msg("gone_skip_changed"));
    if (!choice) {
      // Unticking takes back "can go" or "later", never a "keep": a page from before may not know of it
      const held = listChoices(this.deps.db).find((c) => keyText(c) === keyText(identity));
      if (held?.choice === "keep") return;
      if (held?.before?.choice === "keep") return void undoChoice(this.deps.db, identity);
      return dropChoice(this.deps.db, identity);
    }
    if (choice === "keep") return setChoice(this.deps.db, identity, choice);
    const known = mark ?? this.collect(await this.deps.watched.read(false)).marks.get(key);
    setChoice(this.deps.db, identity, choice, known ?? null);
  }

  /** Takes back a choice, the latest unless named, and says which film or season it was. */
  undo(key?: string): string | undefined {
    const unit = key === undefined ? undefined : this.identity(key);
    if (key !== undefined && !unit) return undefined;
    const last = undoChoice(this.deps.db, unit);
    if (!last) return undefined;
    const title = listLibraryTitles(this.deps.db).find(
      (t) => t.provider === last.provider && t.kind === last.kind && t.externalId === last.externalId,
    );
    return title && unitKey(title.id, last.season < 0 ? null : last.season);
  }

  /** What may be deleted: chosen, the choice still holding, and neither protected nor kept. */
  private eligible = (state: WatchedState) =>
    new Map([...this.collect(state).out].flatMap(([key, c]) => (c.item.choice === "go" ? [[key, c.unit] as const] : [])));

  preview(keys: string[]): Promise<PreviewUnit[]> {
    return this.deps.watched.preview(keys, this.eligible);
  }

  async remove(chosen: { key: string; signature: string }[], backupDays?: number): Promise<DeleteResult[]> {
    // Read before: the library forgets the files of what is deleted
    const identities = new Map(chosen.map(({ key }) => [key, this.identity(key)]));
    const results = await this.deps.watched.remove(chosen, this.eligible, backupDays);
    for (const r of results) if (r.status === "deleted") dropChoice(this.deps.db, identities.get(r.key)!);
    return results;
  }
}

/**
 * When namarr brought a file into the library, told by its history. Renames and moves within the library folders are
 * followed back to where it came from: tidying names adds nothing. A download folder is one of the folders too, but no
 * library; of folders inside each other the innermost says.
 */
function placedBy(db: Db, folders: LibraryFolder[]): (file: string) => number | undefined {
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

const latest = (dates: (number | undefined)[]) => {
  const known = dates.filter((d): d is number => d !== undefined);
  return known.length ? Math.max(...known) : undefined;
};

/** What of the watching a choice rests on; the reasons and thresholds may change under it. */
const watchFacts = (w: Watch) => [
  w.unsure,
  w.favorite,
  w.started,
  w.touched,
  w.seenByAnyone,
  w.undated,
  w.lastPlayed ?? null,
  w.plays ?? null,
];

/**
 * Of the title as it is matched, its files by the rows of the library (a file that left and came again is another one)
 * and what is known.
 */
const markOf = (title: LibraryKeepKey, files: { id: number; path: string; size: number }[], known: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify([keyText(title), files.map((f) => [f.id, f.path, f.size]).sort((a, b) => Number(a[0]) - Number(b[0])), known ?? null]),
    )
    .digest("hex")
    .slice(0, 16);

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
