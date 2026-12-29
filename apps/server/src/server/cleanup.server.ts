/**
 * "Clean up": every film of the library with what there is to know about it. Deleting is `WatchedService`'s
 * (preview, backup, history, undo), of whole films or single versions; nothing is chosen on its own.
 */
import { createHash } from "node:crypto";
import { isParked, rankOf } from "@namarr/core";
import {
  addKeep,
  allItems,
  type Db,
  fileArrivals,
  getJob,
  getSettings,
  type LibraryFileRow,
  type LibraryFolder,
  type LibraryKeepKey,
  type LibraryTitleRow,
  listCollections,
  listConversions,
  listImdbRatings,
  listKeeps,
  listLibraryFiles,
  listLibraryTitles,
  listOmdbRatings,
  listQuasarrDownloads,
  removeKeep,
  replaceImdbRatings,
  setSettings,
} from "@namarr/db";
import { type CleanupFilm, type CleanupVersion, versionGroups, weakGenre, weakLines } from "~/lib/cleanup";
import { isBroken, isExtra } from "~/lib/library-copies";
import { estimatedSize, formatName } from "~/lib/library-savings";
import type { WatchedMode } from "~/lib/watched";
import { withChecks } from "./library.server.ts";
import { runningTimes, tooShort } from "./library-health.server.ts";
import type { CriticsFilm, OmdbRatings, OmdbStatus } from "./omdb.server.ts";
import type { DeleteResult, DeleteUnit, PreviewUnit, WatchedService, WatchedState } from "./watched.server.ts";
import type { Watch } from "./watched-match.server.ts";

/** A film with fewer votes than this has no rating: a handful of votes says nothing. */
const MIN_VOTES = 1000;
const SEEN_YEARS = 1;
/** Never watched counts only where the server could have told for this long. */
const NEVER_YEARS = 2;
/** What was watched, started or added within this time is not ticked along with all. */
const RECENT_YEARS = 0.5;
const YEAR_MS = 365.25 * 24 * 3600_000;

/** What a ticked film is asked with: the film, the versions ticked, and what the page showed. */
export type Chosen = { id: number; versions: number[]; mark: string };

export type CleanupOverview = {
  films: CleanupFilm[];
  /** A media server is set up. */
  configured: boolean;
  /** What it says can be told: "never watched" and "not for long" mean something. */
  watchKnown: boolean;
  ratings: boolean;
  /** Why nothing can be deleted, or whose favourites the list does not know. */
  warning?: { kind: "unreachable" | "unconfirmed" | "stale" } | { kind: "newUsers"; names: string[] };
  /** Films the media servers do not say enough about, or cannot be found on. */
  unmatched: number;
  /** Something is being loaded that will change the list. */
  busy: boolean;
  at: number;
};

export type CleanupPreview = PreviewUnit & {
  /** What the list said about the film. */
  favorite?: boolean;
  recent?: boolean;
  unsure?: boolean;
  undated?: boolean;
  fresh?: boolean;
  coming?: boolean;
  /** How many versions of the film stay. */
  stays?: number;
  /** Every one of them is damaged. */
  damagedStays?: boolean;
};

export type CleanupSettings = {
  configured: boolean;
  users: { key: string; name: string; server: string; chosen: boolean }[];
  mode: WatchedMode;
  unchosen: boolean;
  stale: boolean;
  serverGone: boolean;
  newUsers: string[];
  neverOff: boolean;
  plex: boolean;
  /** Why the media servers could not be asked. */
  error?: string;
  ratings: { enabled: boolean; at?: number; error?: string; busy: boolean };
  info: { done: number; total: number; busy: boolean };
  /** Set only when critics' ratings are turned on. */
  critics?: OmdbStatus;
};

type Deps = {
  db: Db;
  watched: WatchedService;
  ratings?: { busy: boolean; refresh: (now?: boolean) => Promise<void> };
  omdb?: Pick<OmdbRatings, "load" | "status" | "cancel" | "forget">;
  info?: { busy: boolean; state: { done: number; total: number }; fill: () => Promise<void> };
  now?: () => number;
};

type Entry = {
  film: CleanupFilm;
  title: LibraryTitleRow;
  files: LibraryFileRow[];
  identity: LibraryKeepKey;
};

/** Whether the people whose watching counts are unknown: a favourite could look like nobody's. */
const blind = (state: WatchedState, configured: boolean) => state.stale || (configured && (state.unchosen || !state.chosen.size));

export class CleanupService {
  constructor(private readonly deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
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

  /** Every film OMDb is asked about, the weakest first: the day's requests may not reach them all. */
  private wanted(films: Entry[]): (CriticsFilm & { rating?: number })[] {
    const found = films.flatMap(({ title, film }) =>
      title.imdbId ? [{ imdbId: title.imdbId, year: title.year, rating: film.rating }] : [],
    );
    found.sort((a, b) => (a.rating ?? 11) - (b.rating ?? 11));
    return [...new Map(found.map(({ imdbId, year }) => [imdbId, { imdbId, year }])).values()];
  }

  /** Asks OMDb for what is missing, without the page being open; the day's requests go on the next day. */
  async loadCritics(): Promise<void> {
    const { critics, omdbApiKey } = getSettings(this.deps.db);
    // All answered last time: what is new since is asked for when the page is opened
    if (!critics?.enabled || !omdbApiKey || critics.pending === false) return;
    await this.deps.omdb?.load(this.wanted(this.collect()));
  }

  /** Every film with its versions; `state` unset or blind: nothing about watching. */
  private collect(state?: WatchedState): Entry[] {
    const { db, watched } = this.deps;
    const all = getSettings(db);
    const configured = all.libraryRefresh.length > 0;
    const known = state !== undefined && configured && !blind(state, configured);
    const titles = listLibraryTitles(db).filter((t) => t.kind === "movie");
    const byTitle = groupBy(
      withChecks(db, listLibraryFiles(db)).filter((f) => !isParked(f.path) && !isExtra(f.path)),
      (f) => f.titleId,
    );
    const ratings = new Map(all.imdb?.enabled ? listImdbRatings(db).map((r) => [r.imdbId, r]) : []);
    const omdb = new Map(all.critics?.enabled ? listOmdbRatings(db).map((r) => [r.imdbId, r]) : []);
    const kept = new Set(listKeeps(db).map(keyText));
    const watches = known ? watched.films(state) : new Map<number, Watch>();
    const placed = placedBy(db, all.folders);
    const coming = downloadsOnTheWay(db);
    // Those of the settings, and those once chosen under "Sort out"
    const languages = [...new Set([...(all.keepLanguages ?? []), ...(all.sortOut?.languages ?? [])])];
    const seenBefore = this.now() - SEEN_YEARS * YEAR_MS;
    const unseenBefore = this.now() - NEVER_YEARS * YEAR_MS;
    const converting = new Set(
      listConversions(db)
        .filter((c) => c.state === "queued" || c.state === "running" || c.step)
        .map((c) => c.fileId),
    );

    const collections = new Map(listCollections(db).map((c) => [c.id, c]));
    const today = new Date(this.now()).toISOString().slice(0, 10);
    /** Counted among the films of the series that are out; a series of one film says nothing. */
    const partOf = (title: LibraryTitleRow) => {
      const parts = title.collectionId ? collections.get(title.collectionId)?.parts : undefined;
      const released = parts
        ?.filter((p) => p.releaseDate && p.releaseDate <= today)
        .sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!));
      const index = released ? released.findIndex((p) => p.id === title.tmdbId) + 1 : 0;
      return index && released!.length > 1 ? { index, total: released!.length } : undefined;
    };

    const entries = titles.flatMap((title): Entry[] => {
      const files = byTitle.get(title.id);
      if (!files) return [];
      const imdb = title.imdbId ? ratings.get(title.imdbId) : undefined;
      const voted = imdb && imdb.rating !== null && imdb.votes !== null ? { rating: imdb.rating, votes: imdb.votes } : undefined;
      const rating = voted && voted.votes >= MIN_VOTES ? voted.rating : undefined;
      const meta = (title.imdbId ? omdb.get(title.imdbId)?.metascore : undefined) ?? undefined;
      const expected = runningTimes(title, files);
      const damaged = new Set(files.filter((f) => f.media?.problem || isBroken(f) || tooShort(f, expected.get(f))).map((f) => f.id));
      const versions = versionsOf(files, damaged, converting);
      const identity = { provider: title.provider, kind: title.kind, externalId: title.externalId, season: -1 };
      const watch = watches.get(title.id);
      const lastPlayed = watch?.undated ? undefined : watch?.lastPlayed;
      const film: CleanupFilm = {
        id: title.id,
        title: title.title,
        year: title.year,
        genres: title.genres ?? [],
        runtime: title.runtime ?? undefined,
        poster: title.poster,
        rating,
        few: voted && rating === undefined ? voted : undefined,
        part: partOf(title),
        meta,
        versions,
        duplicate: versions.some((v, i) => versions.findIndex((w) => w.edition === v.edition) !== i) || undefined,
        foreign: foreignIn(files, languages),
        kept: kept.has(keyText(identity)) || undefined,
        coming: coming.has(`${title.provider}:${title.kind}:${title.externalId}`) || undefined,
        critic: all.critics?.enabled && meta === undefined ? watch?.critic : undefined,
        mark: markOf(identity, files, [watch ? watchFacts(watch) : null, [...damaged].sort()]),
      };
      const recentSince = this.now() - RECENT_YEARS * YEAR_MS;
      const added = latest([watch?.added, ...files.map((f) => placed(f.path) ?? f.media?.mtime)]);
      film.fresh = (added !== undefined && added >= recentSince) || undefined;
      // With a server that cannot be asked, or nobody confirmed, nothing is known about any film
      film.unsure = (configured || state?.stale) && (!known || !watch || watch.unsure) ? true : undefined;
      if (known) {
        film.favorite = watch?.favorite || undefined;
        film.recent =
          (watch && ((watch.started && watch.undated) || (watch.touched && (watch.lastPlayed ?? 0) >= recentSince))) || undefined;
        film.undated = (watch?.undated && !film.recent) || undefined;
        if (watch && !watch.unsure) {
          if (!watch.touched && !watch.started) {
            if (watch.since !== undefined && added !== undefined && watch.since < unseenBefore && added < unseenBefore)
              film.watch = "never";
          }
          // What was watched long ago and fetched again since is new
          else if (
            watch.seen &&
            !watch.started &&
            !watch.dateless &&
            lastPlayed !== undefined &&
            lastPlayed < seenBefore &&
            added !== undefined &&
            added < seenBefore
          ) {
            film.watch = "long";
            film.lastYear = new Date(lastPlayed).getUTCFullYear();
          }
        }
      }
      return [{ film, title, files, identity }];
    });
    const lines = weakLines(entries.map((e) => e.film));
    for (const { film } of entries) film.weakFor = weakGenre(film, lines);
    return entries;
  }

  /** What the media servers say; undefined: they could not be asked, and nothing about watching is told. */
  private async stateIfAnswering(fresh: boolean): Promise<WatchedState | undefined> {
    try {
      return await this.deps.watched.read(fresh);
    } catch (e) {
      // By name: server.ts and the Start bundle each carry a copy of the class
      if ((e as Error).name === "MediaServerError") return undefined;
      throw e;
    }
  }

  async overview(fresh = false): Promise<CleanupOverview> {
    const { db, ratings, info, omdb } = this.deps;
    // In the background: neither is waited for
    void info?.fill();
    void ratings?.refresh();
    const state = await this.stateIfAnswering(fresh);
    const all = getSettings(db);
    const entries = this.collect(state);
    const wanted = this.wanted(entries);
    if (all.critics?.enabled) void omdb?.load(wanted);
    const configured = all.libraryRefresh.length > 0;
    const watchKnown = state !== undefined && configured && !blind(state, configured);
    return {
      films: entries.map((e) => e.film),
      unmatched: watchKnown ? entries.filter((e) => e.film.unsure).length : 0,
      configured,
      warning: warningOf(state, configured),
      watchKnown,
      ratings: Boolean(all.imdb?.enabled),
      busy: Boolean(ratings?.busy || info?.busy || (all.critics?.enabled && omdb?.status(wanted).busy)),
      at: state?.at ?? this.now(),
    };
  }

  /** What the settings page shows: whose watching counts, and the two sources of ratings. */
  async settingsStatus(): Promise<CleanupSettings> {
    const { db, watched, ratings, info, omdb } = this.deps;
    const all = getSettings(db);
    const configured = all.libraryRefresh.length > 0;
    let state: WatchedState | undefined;
    let error: string | undefined;
    try {
      state = await watched.read(false);
    } catch (e) {
      if ((e as Error).name !== "MediaServerError") throw e;
      error = (e as Error).message;
    }
    const critics = all.critics?.enabled;
    return {
      configured,
      users:
        state?.servers.flatMap((s) =>
          s.users.map((u) => ({ key: u.key, name: u.name, server: s.name, chosen: state.chosen.has(u.key) })),
        ) ?? [],
      mode: all.watched?.mode ?? "all",
      unchosen: Boolean(state?.unchosen),
      stale: Boolean(state?.stale),
      serverGone: !configured && Boolean(state?.stale),
      newUsers: state?.newUsers ?? [],
      neverOff: Boolean(state?.neverOff),
      // What Plex cannot tell matters only while its people count
      plex: Boolean(state?.servers.some((s) => s.target.kind === "plex" && s.users.some((u) => state.chosen.has(u.key)))),
      error,
      ratings: { enabled: Boolean(all.imdb?.enabled), at: all.imdb?.at, error: all.imdb?.error, busy: Boolean(ratings?.busy) },
      info: { ...(info?.state ?? { done: 0, total: 0 }), busy: Boolean(info?.busy) },
      ...(critics && omdb ? { critics: omdb.status(this.wanted(this.collect(state))) } : {}),
    };
  }

  /** Not shown any more, until taken back. */
  keep(ids: number[]): void {
    const titles = new Map(listLibraryTitles(this.deps.db).map((t) => [t.id, t]));
    for (const id of ids) {
      const t = titles.get(id);
      if (t) addKeep(this.deps.db, { provider: t.provider, kind: t.kind, externalId: t.externalId, season: -1, title: t.title });
    }
  }

  unkeep(ids: number[]): void {
    const titles = new Map(listLibraryTitles(this.deps.db).map((t) => [t.id, t]));
    for (const id of ids) {
      const t = titles.get(id);
      if (t) removeKeep(this.deps.db, { provider: t.provider, kind: t.kind, externalId: t.externalId, season: -1 });
    }
  }

  /**
   * What may be deleted of what was asked: the film as it was shown, not kept since, and only whole versions of it
   * that are there. Everything else is missing, and so skipped.
   */
  private eligible = (chosen: Chosen[]) => (state: WatchedState) => {
    const units = new Map<string, DeleteUnit>();
    const entries = new Map(this.collect(state).map((e) => [e.film.id, e]));
    for (const c of chosen) {
      const entry = entries.get(c.id);
      if (!entry || entry.film.kept || entry.film.mark !== c.mark) continue;
      const versions = entry.film.versions.filter((v) => c.versions.includes(v.id));
      if (!versions.length || versions.length !== new Set(c.versions).size) continue;
      const going = new Set(versions.flatMap((v) => v.files));
      units.set(String(c.id), {
        key: String(c.id),
        titleId: c.id,
        title: entry.film.title,
        year: entry.film.year,
        row: entry.title,
        fileRows: entry.files.filter((f) => going.has(f.id)),
        staying: entry.files.filter((f) => !going.has(f.id)),
        mark: entry.film.mark,
      });
    }
    return units;
  };

  async preview(chosen: Chosen[]): Promise<CleanupPreview[]> {
    const state = await this.deps.watched.read(false);
    const configured = getSettings(this.deps.db).libraryRefresh.length > 0;
    const shown = new Map(this.collect(state).map((e) => [e.film.id, e.film]));
    const results = await this.deps.watched.preview(
      chosen.map((c) => String(c.id)),
      this.eligible(chosen),
      blind(state, configured),
    );
    return results.map((r, i) => {
      const film = shown.get(chosen[i]!.id);
      return {
        ...r,
        title: r.title || (film?.title ?? ""),
        year: r.year ?? film?.year ?? null,
        ...(film
          ? {
              favorite: film.favorite,
              recent: film.recent,
              unsure: film.unsure,
              undated: film.undated,
              fresh: film.fresh,
              coming: film.coming,
              stays: film.versions.filter((v) => !chosen[i]!.versions.includes(v.id)).length || undefined,
              damagedStays: damagedStays(film, chosen[i]!.versions),
            }
          : {}),
      };
    });
  }

  remove(chosen: (Chosen & { signature: string })[], backupDays?: number): Promise<DeleteResult[]> {
    return this.deps.watched.remove(
      chosen.map((c) => ({ key: String(c.id), signature: c.signature })),
      this.eligible(chosen),
      backupDays,
    );
  }
}

function warningOf(state: WatchedState | undefined, configured: boolean): CleanupOverview["warning"] {
  if (!state) return configured ? { kind: "unreachable" } : undefined;
  // Also the server taken out of the settings while people of it are still saved
  if (state.stale) return { kind: "stale" };
  if (configured && (state.unchosen || !state.chosen.size)) return { kind: "unconfirmed" };
  return state.newUsers.length ? { kind: "newUsers", names: state.newUsers } : undefined;
}

function damagedStays(film: CleanupFilm, going: number[]): true | undefined {
  const stays = film.versions.filter((v) => !going.includes(v.id));
  return (stays.length > 0 && stays.every((v) => v.damaged)) || undefined;
}

/** Films a download of "Could be better" is loading for, or waits to be compared with. */
function downloadsOnTheWay(db: Db): Set<string> {
  const of = listQuasarrDownloads(db).flatMap((d) => {
    const { wish } = d;
    if (!wish || wish.dismissed || d.state === "removed") return [];
    const job = d.importedJobId ? getJob(db, d.importedJobId) : undefined;
    const items = job ? allItems(db, job.id) : [];
    if (items.length && items.every((i) => i.state === "done" || i.state === "skipped")) return [];
    return [`${wish.provider}:${wish.kind}:${wish.externalId}`];
  });
  return new Set(of);
}

/** The copies of a film, the best first: whole, the most lines, the newest format, the largest. */
function versionsOf(files: LibraryFileRow[], damaged: Set<number>, converting: Set<number>): CleanupVersion[] {
  const read = files.map((file) => ({
    id: file.id,
    path: file.path,
    part: file.part,
    edition: file.edition,
    quality: file.media?.resolution ?? file.quality,
    codec: file.media?.videoCodec,
    file,
  }));
  return (
    versionGroups(read)
      .map((group): CleanupVersion => {
        const first = group[0]!;
        const lines = rankOf("resolution", first.quality ?? undefined);
        const codec = first.codec ? formatName(first.codec) : undefined;
        return {
          id: first.id,
          files: group.map((f) => f.id),
          lines: first.quality ? Number.parseInt(first.quality, 10) || undefined : undefined,
          quality: first.quality ?? undefined,
          codec,
          rank: lines === undefined ? undefined : lines * 10 + (rankOf("codec", first.codec) ?? 0),
          old: codec !== undefined && codec !== "H.265" && codec !== "AV1",
          size: group.reduce((n, f) => n + f.file.size, 0),
          audio: [...new Set(group.flatMap((f) => f.file.media?.audio.map((a) => a.language ?? "und") ?? []))],
          edition: first.edition ?? undefined,
          savings: savingsOf(group.map((f) => f.file)),
          damaged: group.some((f) => damaged.has(f.id)) || undefined,
          queued: group.some((f) => converting.has(f.id)) || undefined,
        };
      })
      // What is damaged stands behind what is whole, whatever its picture
      .sort(
        (a, b) =>
          Number(a.damaged ?? false) - Number(b.damaged ?? false) || (b.rank ?? -1) - (a.rank ?? -1) || b.size - a.size || a.id - b.id,
      )
  );
}

/** What converting these files is estimated to save, as the storage page says it; undefined: not worth it. */
function savingsOf(files: LibraryFileRow[]): number | undefined {
  const saved = files.reduce((n, f) => {
    const after = estimatedSize(f);
    return after === undefined ? n : n + f.size - after;
  }, 0);
  return saved || undefined;
}

/** No track and no subtitle in a language the user understands, and every one of them says its language. */
function foreignIn(files: LibraryFileRow[], languages: string[]): string[] | undefined {
  if (!languages.length) return undefined;
  const audio = new Set<string>();
  for (const file of files) {
    if (!file.media?.audio.length) return undefined;
    const all = [
      ...file.media.audio.map((a) => a.language ?? "und"),
      ...file.media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"),
      ...(file.sidecars ?? []),
    ];
    if (all.some((l) => l === "und" || languages.includes(l))) return undefined;
    for (const a of file.media.audio) audio.add(a.language!);
  }
  return audio.size ? [...audio].sort() : undefined;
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

/** What of the watching a tick rests on. */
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
