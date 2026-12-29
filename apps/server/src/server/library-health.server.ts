import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  inspectVideo,
  MEDIA_VERSION,
  type MediaInfo,
  mapLimit,
  type ProbeVerdict,
  resolveInRoots,
  seasonDoubts,
  sidecarLanguages,
  suggestRemoval,
  trackLanguage,
} from "@namarr/core";
import { FORMATS, type Format } from "@namarr/core/convert/options";
import {
  allowedRoots,
  type Db,
  getSettings,
  type LibraryCollectionRow,
  type LibraryFileRow,
  type LibraryTitleRow,
  listCollections,
  listLibraryFiles,
  listLibraryTitles,
  saveCollection,
  setFileMedia,
  setMovieDetails,
} from "@namarr/db";
import { episodesOf, isExtra, isSpare } from "~/lib/library-copies";
import { estimatedSize, type LeftOut, leftOut, soundRate } from "~/lib/library-savings";
import type { EventBus } from "./events.server.ts";
import type { ProviderChoice, ProviderFactory } from "./providers.server.ts";

/** How many files have exactly these languages; `und` stands for tracks that name none. */
export type LanguageSet = { languages: string[]; files: number };

export type Saving = {
  season: number | null;
  files: number;
  bytes: number;
  /** What they would take afterwards. */
  estimate: number;
  seconds: number;
  resolutions: string[];
  codecs: string[];
  /** Of the bytes it would free, those that removing the sound tracks nobody needs frees already. */
  overlap: number;
};

/** What the sound tracks take that are not in a language to keep, per season (movies: null). */
export type TrackSaving = {
  season: number | null;
  files: number;
  bytes: number;
  /** Of these files, how many do not say what such a track takes. */
  unknown: number;
};

/** Files that get no estimate, by the reason. */
export type Left = { reason: LeftOut; files: number; bytes: number };

type Held = {
  files: number;
  bytes: number;
  resolutions: { resolution: string; files: number; bytes: number }[];
  /** By video format; `codec` is empty where nobody knows it. */
  formats: { codec: string; files: number; bytes: number }[];
};

/** What one season of a series holds, so that the storage page can sum up a selection. */
export type SeasonHealth = Held & { season: number | null; duplicateBytes: number; counted: number; left: Left[] };

/** What the files of a title hold, counted so that the page can filter without asking again. */
export type LibraryHealth = {
  /** Files that were looked into. */
  inspected: number;
  bytes: number;
  /** What the smaller copies of duplicates take. */
  duplicateBytes: number;
  audio: LanguageSet[];
  subtitles: LanguageSet[];
  resolutions: Held["resolutions"];
  /** The seasons of a series, all files; none for a movie, whose title says it all. */
  seasons: SeasonHealth[];
  formats: Held["formats"];
  /** Files that are estimated or in `left`: neither spare copies (they are duplicates) nor extras of movies. */
  counted: number;
  left: Left[];
  /** Files that are worth converting, summed up per season (movies: null), by the format converted to. */
  savings: Record<Format, Saving[]>;
  /** Empty while no language to keep is set. */
  tracks: TrackSaving[];
  /** Unreadable, cut off, or much shorter than they should be. */
  damaged: number;
};

/** Shorter than this share of the expected time: no other cut of the film, but a part of it or another video. */
const SHORT = 0.7;
/** From so many files on, a season's own median tells how long an episode runs. */
const SEASON_FILES = 4;

/**
 * How long each file should run, in seconds: a movie as the source says, an episode like the others of its season. Only
 * for files where that can be told.
 */
export function runningTimes(
  title: Pick<LibraryTitleRow, "kind" | "runtime">,
  files: LibraryFileRow[],
  /** Files that hold several episodes (`longFiles`): they say nothing about how long one runs. */
  long: Set<LibraryFileRow> = new Set(),
): Map<LibraryFileRow, number> {
  const out = new Map<LibraryFileRow, number>();
  if (title.kind === "movie") {
    for (const f of files) if (title.runtime && f.part === null) out.set(f, title.runtime * 60);
    return out;
  }
  // Two episodes in one file run twice as long; per episode they compare
  const count = (f: LibraryFileRow) => episodesOf(f).length;
  const seasons = new Map<number, LibraryFileRow[]>();
  for (const f of files) {
    if (f.season === null || f.season < 1 || f.part !== null || !f.media?.duration || long.has(f)) continue;
    seasons.set(f.season, [...(seasons.get(f.season) ?? []), f]);
  }
  for (const own of seasons.values()) {
    if (own.length < SEASON_FILES) continue;
    const times = own.map((f) => f.media!.duration! / count(f)).sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    for (const f of own) out.set(f, median * count(f));
  }
  return out;
}

export const tooShort = (f: LibraryFileRow, expected: number | undefined): boolean =>
  Boolean(expected && f.media?.duration && f.media.duration < expected * SHORT);

export type SeasonHint = {
  season: number;
  files: number;
  /** Files that run a multiple of their episode's time. */
  long: number;
  times: number;
  /** Files filed as parts that are each as long as a whole episode. */
  parts: number;
};

type Runtimes = { season: number; episode: number; runtime: number | null }[];

/** The doubts about the filed files of each season, by the running times the source names. */
function filedDoubts(files: LibraryFileRow[], episodes: Runtimes) {
  const runtimes = new Map(episodes.map((e) => [`${e.season}x${e.episode}`, e.runtime]));
  const seasons = new Map<number, LibraryFileRow[]>();
  for (const f of files) {
    if (f.season === null || f.season < 1 || f.episode === null) continue;
    seasons.set(f.season, [...(seasons.get(f.season) ?? []), f]);
  }
  return [...seasons].map(([season, own]) => {
    const size = episodes.filter((e) => e.season === season).length;
    const { files: found } = seasonDoubts(
      own.map((f) => {
        const times = episodesOf(f).map((key) => runtimes.get(key) ?? 0);
        return {
          name: path.basename(f.path),
          numbers: episodesOf(f).join(),
          count: episodesOf(f).length,
          part: f.part ?? undefined,
          duration: f.media?.duration,
          // An extended cut is as long as it is
          expected: !f.edition && times.every(Boolean) ? times.reduce((sum, t) => sum + t * 60, 0) : undefined,
        };
      }),
      size,
    );
    return { season, own, found };
  });
}

/** Files whose numbers are in doubt, by what they run: a multiple of their time, or parts as long as a whole one. */
export function doubtfulFiles(files: LibraryFileRow[], episodes: Runtimes): Set<LibraryFileRow> {
  return new Set(filedDoubts(files, episodes).flatMap(({ own, found }) => own.filter((_, i) => found[i])));
}

/** Files that run a multiple of their episodes' time. */
export function longFiles(files: LibraryFileRow[], episodes: Runtimes): Set<LibraryFileRow> {
  return new Set(filedDoubts(files, episodes).flatMap(({ own, found }) => own.filter((_, i) => found[i]?.cause === "long")));
}

/** The same doubt as before renaming, for what is filed already. */
export function doubtfulSeasons(files: LibraryFileRow[], episodes: Runtimes): SeasonHint[] {
  return filedDoubts(files, episodes).flatMap(({ season, own, found }) => {
    const long = found.flatMap((d) => (d?.cause === "long" ? [d.times] : []));
    const parts = found.filter((d) => d && d.cause !== "long").length;
    if (!long.length && !parts) return [];
    return [{ season, files: own.length, long: long.length, times: Math.max(2, ...long), parts }];
  });
}

const flagged = (f: LibraryFileRow, broken: Set<string>) => (broken.has(f.path) ? { ...f, check: { state: "damaged" as const } } : f);

/**
 * The files that can go as duplicates: damaged and cut ones first, then the smallest. Each only while the others left
 * hold all of it, so that two never stand in for each other.
 */
export function spareFiles(
  files: LibraryFileRow[],
  expected: Map<LibraryFileRow, number>,
  broken: Set<string> = new Set(),
  /** A file that runs a multiple of its episode's time may be something else: nothing is deleted because of a doubt. */
  long: Set<LibraryFileRow> = new Set(),
): Set<LibraryFileRow> {
  const isWhole = (f: LibraryFileRow) => !f.media?.problem && !tooShort(f, expected.get(f)) && !broken.has(f.path);
  // Only files that share an episode can stand in: a long series is not compared file by file
  const holding = new Map<string, LibraryFileRow[]>();
  for (const f of files) {
    for (const e of episodesOf(f)) {
      const list = holding.get(e);
      if (list) list.push(f);
      else holding.set(e, [f]);
    }
  }
  const spare = new Set<LibraryFileRow>();
  for (const f of [...files].sort((a, b) => Number(isWhole(a)) - Number(isWhole(b)) || a.size - b.size)) {
    const others = episodesOf(f)
      .flatMap((e) => holding.get(e)!)
      // A part of a film does not replace a whole one
      .filter((o) => !spare.has(o) && (isWhole(o) || !isWhole(f)) && long.has(o) === long.has(f));
    // A broken file does not stand in for a whole one (`isSpare` knows it by its `check`)
    if (
      isSpare(
        flagged(f, broken),
        others.map((o) => flagged(o, broken)),
      )
    )
      spare.add(f);
  }
  return spare;
}

/** The sound tracks of a file that would be suggested for removal; only Matroska files can lose them. */
function unneeded(file: LibraryFileRow, keep: string[]): MediaInfo["audio"] {
  const { media } = file;
  if (!keep.length || !media || media.problem || path.extname(file.path).toLowerCase() !== ".mkv") return [];
  const tracks = media.audio.map((a, index) => ({ ...a, index, type: "audio" as const, language: trackLanguage(a.language) }));
  return suggestRemoval(tracks, keep).map((i) => media.audio[i]!);
}

/** Their size, by bit rate and running time; `unknown` where one of them names no bit rate. */
function weight(file: LibraryFileRow, gone: MediaInfo["audio"]) {
  const bytes = gone.reduce((sum, a) => sum + ((a.bitRate ?? 0) * (file.media!.duration ?? 0)) / 8, 0);
  return { bytes: Math.round(bytes), unknown: !file.media!.duration || gone.some((a) => !a.bitRate) };
}

/** The spare copies are counted as duplicates: not here again. */
function trackSavingsOf(
  title: LibraryTitleRow,
  files: LibraryFileRow[],
  spare: Set<LibraryFileRow>,
  expected: Map<LibraryFileRow, number>,
  keep: string[],
): TrackSaving[] {
  const seasons = new Map<number | null, TrackSaving>();
  for (const f of files) {
    if (spare.has(f) || tooShort(f, expected.get(f))) continue;
    const gone = unneeded(f, keep);
    if (!gone.length) continue;
    const season = title.kind === "movie" ? null : f.season;
    const sum = seasons.get(season) ?? { season, files: 0, bytes: 0, unknown: 0 };
    const { bytes, unknown } = weight(f, gone);
    sum.files++;
    sum.bytes += bytes;
    if (unknown) sum.unknown++;
    seasons.set(season, sum);
  }
  return [...seasons.values()];
}

function savingsOf(
  title: LibraryTitleRow,
  files: LibraryFileRow[],
  spare: Set<LibraryFileRow>,
  expected: Map<LibraryFileRow, number>,
  keep: string[],
  format: Format,
): Saving[] {
  // The spare copies are for cleaning up: counted there, their bytes must not be counted here again
  const seasons = new Map<number | null, Saving>();
  for (const f of files) {
    if (spare.has(f) || tooShort(f, expected.get(f)) || (title.kind === "movie" && isExtra(f.path))) continue;
    const estimate = estimatedSize(f, format);
    if (estimate === undefined) continue;
    const season = title.kind === "movie" ? null : f.season;
    const sum = seasons.get(season) ?? { season, files: 0, bytes: 0, estimate: 0, seconds: 0, resolutions: [], codecs: [], overlap: 0 };
    // Converting keeps every sound track: what the unneeded ones take beyond its estimate for them is in both ways
    const gone = unneeded(f, keep);
    const extra = weight(f, gone).bytes - (soundRate(gone) * f.media!.duration!) / 8;
    sum.overlap += Math.round(Math.min(Math.max(0, extra), f.size - estimate));
    sum.files++;
    sum.bytes += f.size;
    sum.estimate += estimate;
    sum.seconds += f.media!.duration!;
    sum.resolutions = [...new Set([...sum.resolutions, f.media!.resolution!])];
    sum.codecs = [...new Set([...sum.codecs, f.media!.videoCodec!])];
    seasons.set(season, sum);
  }
  return [...seasons.values()];
}

function languageSets(perFile: string[][]): LanguageSet[] {
  const sets = new Map<string, LanguageSet>();
  for (const found of perFile) {
    const languages = [...new Set(found)].sort();
    const key = languages.join();
    const set = sets.get(key) ?? { languages, files: 0 };
    set.files++;
    sets.set(key, set);
  }
  return [...sets.values()];
}

/** Files and bytes by resolution and by format. */
function held(files: LibraryFileRow[]): Held {
  const resolutions = new Map<string, Held["resolutions"][number]>();
  const formats = new Map<string, Held["formats"][number]>();
  let bytes = 0;
  for (const f of files) {
    bytes += f.size;
    const resolution = f.media?.resolution ?? f.quality ?? "";
    const entry = resolutions.get(resolution) ?? { resolution, files: 0, bytes: 0 };
    entry.files++;
    entry.bytes += f.size;
    resolutions.set(resolution, entry);
    const codec = f.media?.videoCodec ?? "";
    const format = formats.get(codec) ?? { codec, files: 0, bytes: 0 };
    format.files++;
    format.bytes += f.size;
    formats.set(codec, format);
  }
  return { files: files.length, bytes, resolutions: [...resolutions.values()], formats: [...formats.values()] };
}

/** Why files are missing from the estimate: the spare copies are duplicates, and extras of movies are no films. */
function leftOf(
  title: LibraryTitleRow,
  files: LibraryFileRow[],
  spare: Set<LibraryFileRow>,
  expected: Map<LibraryFileRow, number>,
): { counted: number; left: Left[] } {
  const reasons = new Map<LeftOut, Left>();
  let counted = 0;
  for (const f of files) {
    if (spare.has(f) || (title.kind === "movie" && isExtra(f.path))) continue;
    counted++;
    const reason = tooShort(f, expected.get(f)) ? "damaged" : leftOut(f);
    if (!reason) continue;
    const sum = reasons.get(reason) ?? { reason, files: 0, bytes: 0 };
    sum.files++;
    sum.bytes += f.size;
    reasons.set(reason, sum);
  }
  return { counted, left: [...reasons.values()] };
}

export function libraryHealth(
  title: LibraryTitleRow,
  files: LibraryFileRow[],
  spare: Set<LibraryFileRow>,
  keep: string[] = [],
  /** Paths the file check found damaged or unreadable. */
  broken: Set<string> = new Set(),
  long: Set<LibraryFileRow> = new Set(),
): LibraryHealth {
  const inspected = files.filter((f) => f.media);
  // A cut-off file may have lost the part that lists its tracks
  const readable = inspected.filter((f) => !f.media!.problem || f.media!.audio.length > 0 || f.media!.videoCodec);
  const expected = runningTimes(title, files, long);
  const seasons = new Map<number | null, LibraryFileRow[]>();
  if (title.kind === "series") {
    for (const f of files) {
      const own = seasons.get(f.season);
      if (own) own.push(f);
      else seasons.set(f.season, [f]);
    }
  }
  const spareBytes = (of: LibraryFileRow[]) => of.reduce((sum, f) => sum + (spare.has(f) ? f.size : 0), 0);
  const all = held(files);
  return {
    inspected: inspected.length,
    bytes: all.bytes,
    duplicateBytes: spareBytes(files),
    audio: languageSets(readable.filter((f) => f.media!.audio.length).map((f) => f.media!.audio.map((a) => a.language ?? "und"))),
    subtitles: languageSets(
      // Forced ones only cover foreign parts: whoever needs subtitles is not helped
      readable.map((f) => [...f.media!.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(f.sidecars ?? [])]),
    ),
    resolutions: all.resolutions,
    formats: all.formats,
    seasons: [...seasons].map(([season, own]) => ({
      season,
      ...held(own),
      duplicateBytes: spareBytes(own),
      ...leftOf(title, own, spare, expected),
    })),
    ...leftOf(title, files, spare, expected),
    savings: Object.fromEntries(
      FORMATS.map((format) => [format, savingsOf(title, files, spare, expected, keep, format)]),
    ) as LibraryHealth["savings"],
    tracks: trackSavingsOf(title, files, spare, expected, keep),
    damaged: files.filter((f) => f.media?.problem || tooShort(f, expected.get(f)) || broken.has(f.path)).length,
  };
}

export type FilmSeries = {
  id: string;
  name: string;
  poster: string | null;
  ignored: boolean;
  /** Released films, oldest first; `titleId` where the library has it. */
  films: { id: string; title: string; year?: number; poster?: string; titleId?: number }[];
  missing: number;
};

const tmdbIdOf = (t: LibraryTitleRow) => (t.provider === "tmdb" ? t.externalId : t.tmdbId);

/** `gone`: films deleted on purpose, by TMDB id; they are not missing. */
export function filmSeries(
  collections: LibraryCollectionRow[],
  titles: LibraryTitleRow[],
  today: string,
  gone: Set<string> = new Set(),
): FilmSeries[] {
  const movies = titles.filter((t) => t.kind === "movie");
  const owned = new Map(movies.map((t) => [tmdbIdOf(t), t.id]));
  // An ignored movie does not ask for the rest of its series either
  const wanted = new Set(movies.filter((t) => !t.ignored).map((t) => t.collectionId));
  return collections.flatMap((c) => {
    const films = c.parts
      .filter((p) => p.releaseDate && p.releaseDate <= today)
      .sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!))
      .map(({ id, title, year, poster }) => ({ id, title, year, poster, titleId: owned.get(id) }));
    if (!wanted.has(c.id) || films.length < 2) return [];
    const shown = films.filter((f) => f.titleId || !gone.has(f.id));
    const missing = shown.filter((f) => !f.titleId).length;
    return [{ id: c.id, name: c.name, poster: c.poster, ignored: c.ignored, films: shown, missing }];
  });
}

const DAY = 86_400_000;
const DETAILS_DAYS = 30;
const COLLECTION_DAYS = 7;
/** So many errors in a row: the source is not there, and the next run asks again. */
const GIVE_UP = 3;

export type InspectionState = {
  running: boolean;
  done: number;
  total: number;
  /** Of these, how many wait for their first look. */
  unread: number;
  /** ffprobe is there. */
  available: boolean;
};

type Deps = {
  db: Db;
  bus: EventBus;
  provider: (choice?: ProviderChoice) => ReturnType<ProviderFactory>;
  probe: (file: string) => Promise<ProbeVerdict>;
  hasProbe: () => Promise<boolean>;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
};

/** Reads a file again. Undefined: nobody could tell, so what is there stays for a later try. */
async function reread(file: LibraryFileRow, unchanged: boolean, probe: Deps["probe"]): Promise<MediaInfo | undefined> {
  const found = await inspectVideo(file.path, probe);
  // Only more is wanted of an unchanged file. An answer without a video keeps what is there and is final
  if (unchanged && found && !(found.videoCodec || found.resolution)) return { ...file.media!, version: MEDIA_VERSION };
  return found;
}

/** Looks into the files of the library in the background, reading only what is new or changed. It never changes a file. */
export class LibraryInspector {
  readonly state: InspectionState = { running: false, done: 0, total: 0, unread: 0, available: true };
  private waiting: Set<number> | "all" | undefined;
  private work: Promise<void> | undefined;
  /** Files without an answer in this run. */
  private readonly unanswered = new Set<number>();
  /** Asked again during a run: there may be files that were never read. */
  private arrived = false;

  constructor(private readonly deps: Deps) {}

  /** Titles to look into; unset: all. While a run is on, the next one takes them. */
  run(titleIds?: number[]): Promise<void> {
    this.arrived = Boolean(this.work);
    if (!titleIds) this.waiting = "all";
    else if (this.waiting !== "all") this.waiting = new Set([...(this.waiting ?? []), ...titleIds]);
    this.work ??= this.loop();
    return this.work;
  }

  private async loop(): Promise<void> {
    this.state.running = true;
    try {
      while (this.waiting) {
        const titles = this.waiting;
        this.waiting = undefined;
        await this.files(titles);
        await this.films(titles).catch((err) => this.deps.log.warn({ err }, "Series of films could not be looked up"));
        this.deps.bus.emit({ type: "library.updated" });
      }
    } finally {
      // Together with the last look at `waiting`: a call right after it starts a new run
      this.work = undefined;
      this.unanswered.clear();
      this.state.running = false;
    }
  }

  private async files(titles: Set<number> | "all"): Promise<void> {
    const { db } = this.deps;
    this.state.available = await this.deps.hasProbe();
    if (!this.state.available) return;
    // Never read first: they have nothing to show yet, and the old ones can take hours on a NAS
    const files = listLibraryFiles(db)
      .filter((f) => titles === "all" || titles.has(f.titleId))
      .sort((a, b) => Number(Boolean(a.media)) - Number(Boolean(b.media)));
    Object.assign(this.state, { done: 0, total: files.length, unread: files.filter((f) => !f.media).length });
    const folders = new Map<string, Promise<string[] | undefined>>();
    const namesIn = (dir: string) => {
      const known = folders.get(dir) ?? fs.readdir(dir).catch(() => undefined);
      folders.set(dir, known);
      return known;
    };
    const roots = allowedRoots(getSettings(db));
    const look = async (file: LibraryFileRow) => {
      try {
        // A folder taken out of the settings, or a link that leads out of them; also a drive that is gone
        const inside = await resolveInRoots(file.path, roots).then(
          () => true,
          () => false,
        );
        if (!inside) return;
        const names = await namesIn(path.dirname(file.path));
        const sidecars = names ? sidecarLanguages(file.path, names) : file.sidecars;
        const st = await fs.stat(file.path).catch(() => undefined);
        const same = file.media && st && file.media.size === st.size && file.media.mtime === Math.round(st.mtimeMs);
        let media = file.media;
        if (st && !(same && file.media?.version === MEDIA_VERSION) && !this.unanswered.has(file.id)) {
          const found = await reread(file, !!same, this.deps.probe);
          if (found) media = found;
          else this.unanswered.add(file.id);
        }
        if (media !== file.media || String(sidecars) !== String(file.sidecars)) setFileMedia(db, file, media, sidecars);
      } finally {
        this.state.done++;
        if (!file.media) this.state.unread--;
      }
    };
    /** Files this pass has read or is going to. */
    const taken = new Set(files.map((f) => f.id));
    // What a check or a rename brought meanwhile need not wait for the next pass
    const newcomers = async () => {
      if (!this.arrived) return;
      this.arrived = false;
      const fresh = listLibraryFiles(db).filter((f) => !f.media && !taken.has(f.id));
      for (const f of fresh) taken.add(f.id);
      // Their subtitles came with them
      if (fresh.length) folders.clear();
      this.state.total += fresh.length;
      this.state.unread += fresh.length;
      for (const file of fresh) await look(file);
    };
    // Two at a time: more only makes the heads of a hard disk jump
    await mapLimit(files, 2, async (file) => {
      if (file.media) await newcomers();
      await look(file);
    });
  }

  /** Running time and series of films for the movies, then the films of these series. From TMDB: no other source has both. */
  private async films(only: Set<number> | "all"): Promise<void> {
    const { db, log } = this.deps;
    const tmdb = this.deps.provider({ movies: "tmdb" });
    if (!tmdb?.collection) return;
    const { language } = getSettings(db);
    const age = (d: Date | null | undefined) => (d ? Date.now() - d.getTime() : Number.POSITIVE_INFINITY);
    let failed = 0;
    const attempt = async (about: string, ask: () => Promise<void>) => {
      if (failed >= GIVE_UP) return;
      try {
        await ask();
        failed = 0;
      } catch (err) {
        // The source is there, it only does not have this one
        if ((err as { status?: number }).status === 404) return;
        if (++failed === GIVE_UP) log.warn({ err, about }, "TMDB does not answer, series of films wait for the next check");
      }
    };

    const movies = listLibraryTitles(db).filter((t) => t.kind === "movie" && (only === "all" || only.has(t.id)));
    for (const title of movies.filter((t) => age(t.detailsRefreshedAt) > DETAILS_DAYS * DAY)) {
      await attempt(title.title, async () => {
        const id =
          tmdbIdOf(title) ?? (title.imdbId ? (await tmdb.findById?.("movie", { imdb: title.imdbId }, { language }))?.id : undefined);
        const found = id ? await tmdb.details("movie", id, { language, full: true }) : undefined;
        const { runtime = null, collectionId = null } = found?.details ?? {};
        setMovieDetails(db, title, { runtime, collectionId, tmdbId: id ?? null, imdbId: title.imdbId ?? found?.ids?.imdb });
      });
    }

    const known = new Map(listCollections(db).map((c) => [c.id, c]));
    const wanted = new Set(listLibraryTitles(db).flatMap((t) => (t.collectionId ? [t.collectionId] : [])));
    for (const id of wanted) {
      if (age(known.get(id)?.refreshedAt) <= COLLECTION_DAYS * DAY) continue;
      await attempt(id, async () => saveCollection(db, await tmdb.collection!(id, { language })));
    }
  }
}
