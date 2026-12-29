import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  inspectVideo,
  isCamRip,
  judgeRelease,
  judgeReplacement,
  type MediaInfo,
  nameWarnings,
  type Parsed,
  type Present,
  type ProbeVerdict,
  packedIn,
  parse,
  type ReplacementJudgement,
  rankOf,
  SUBTITLE_EXTENSIONS,
  subtitleLanguage,
  videoRate,
} from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allItems,
  brokenFiles,
  type Db,
  deletedOnPurpose,
  dismissQuasarrWish,
  findDoneItemByTarget,
  getJob,
  getLibraryFileByPath,
  getLibraryTitle,
  getSettings,
  type JobItem,
  type KeptRow,
  type LibraryEpisodeRow,
  type LibraryFileRow,
  type LibraryTitleRow,
  listImdbRatings,
  listKept,
  listLibraryEpisodes,
  listLibraryFiles,
  listLibraryTitles,
  listNamesBefore,
  listOperations,
  listQuasarrDownloads,
  type QuasarrDownloadRow,
  type Replacement,
  setKept,
} from "@namarr/db";
import { episodeKey, episodesOf, isExtra } from "~/lib/library-copies";
import { lacks } from "~/lib/library-health";
import { usualVideoRate } from "~/lib/library-savings";
import {
  DEFAULT_SORT,
  type Direction,
  firstDirection,
  type Kind,
  REASONS,
  type Reason,
  type Threshold,
  type UpgradeSort,
} from "~/lib/upgrade";
import { listBackups } from "./backups.server.ts";
import { fetchedFor } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { longFiles, runningTimes, tooShort } from "./library-health.server.ts";
import type { ParsedQuasarrRelease, QuasarrService, SearchContext } from "./quasarr.server.ts";
import { type Fact, isFree, STARVED, unknownWords, unproven } from "./replace-rule.server.ts";

/** "Could be better": what of the library is below what the user wants, and replacing it with a download. */

// ---------- the list ----------

export type ListOptions = {
  below: Threshold;
  wanted: string;
  /** Unset: films, or series where only they have something. */
  kind?: Kind;
  reason?: Reason;
  q?: string;
  sort?: UpgradeSort;
  dir?: Direction;
  /** The films and seasons left as they are, instead of the list. */
  kept?: boolean;
  limit: number;
};

/** What is there now, of one file or several. */
export type Have = { resolutions: string[]; sources: string[]; languages: string[]; size: number; files: number };

export type EpisodeEntry = { episode: number; reasons: Reason[]; have: Have };

/** One line of the table: a film, or one season of a series. */
export type UpgradeRow = {
  titleId: number;
  title: string;
  year: number | null;
  poster: string | null;
  searchable: boolean;
  /** Unset for a film. */
  season: number | null;
  /** The worst first; empty only for something left as it is that has nothing wrong with it any more. */
  reasons: Reason[];
  /** Of a season: how many of its episodes are affected, of how many. */
  episodes?: { affected: number; total: number };
  /** Numbers of the damaged ones among them. */
  damaged: number[];
  /** Of the affected files. */
  have: Have;
  /** IMDb's, where the ratings are turned on and it has one; of the series for a season. */
  rating?: number;
};

export type UpgradeList = {
  /** The first `limit` of them. */
  rows: UpgradeRow[];
  total: number;
  kind: Kind;
  /** Films or seasons of this kind with each reason, before filtering by one. */
  counts: Record<Reason, number>;
  /** Films or seasons of this kind left as they are. */
  keptCount: number;
  /** Files nobody looked into yet: only their names speak. */
  unread: number;
  /** Of the audio in the library, for choosing the one looked for. */
  languages: string[];
};

type FoundEpisode = { episode: number; reasons: Reason[]; files: LibraryFileRow[] };

/** A film or a season, with something wrong or left as it is. */
type Unit = {
  title: LibraryTitleRow;
  /** -1 for a film, as the kept ones are stored. */
  season: number;
  kept: boolean;
  /** Its title or season is ignored in the overview: shown only where it is left as it is. */
  ignored: boolean;
  reasons: Reason[];
  /** The files the row is about: the affected ones, or all of them where nothing is wrong. */
  files: LibraryFileRow[];
  /** Of a season: the affected episodes, or all of them where nothing is wrong. */
  episodes: FoundEpisode[];
  total: number;
};

/** What the name of a file says about where it comes from. */
type Named = { source?: string; cam: boolean };

/** What of the library falls short, before anyone filters or looks at a page of it. */
export type Survey = { units: Unit[]; named: (file: LibraryFileRow) => Named; unread: number; languages: string[] };

/** What the survey needs beside the titles and files. */
export type SurveyContext = {
  /** Paths the file check found damaged or unreadable. */
  broken?: Set<string>;
  episodes?: LibraryEpisodeRow[];
  /** The names files had before namarr renamed them. */
  before?: Map<string, { from: string; source: string | null }>;
  /** What parsing a name says, remembered between surveys. */
  parsed?: Map<string, string | undefined>;
};

function grouped<T, K>(all: T[], keyOf: (one: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const one of all) {
    const key = keyOf(one);
    const group = groups.get(key);
    if (group) group.push(one);
    else groups.set(key, [one]);
  }
  return groups;
}

const keptKey = (k: Pick<KeptRow, "provider" | "kind" | "externalId" | "season">) => `${k.provider}|${k.kind}|${k.externalId}|${k.season}`;
const titleKey = (t: Pick<KeptRow, "provider" | "kind" | "externalId">) => `${t.provider}|${t.kind}|${t.externalId}`;
const audioOf = (f: LibraryFileRow) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))];
const resolutionOf = (f: LibraryFileRow) => f.media?.resolution ?? f.quality ?? undefined;

/** Bit/s of the picture, where ffprobe or the size and the sound tell. */
const pictureRate = (f: LibraryFileRow) => videoRate({ media: f.media ?? undefined, size: f.size });

function isStarved(f: LibraryFileRow): boolean {
  const usual = usualVideoRate(f.media?.resolution, f.media?.videoCodec);
  const rate = usual && pictureRate(f);
  return Boolean(rate && rate < usual! * STARVED);
}

function fileReasons(
  f: LibraryFileRow,
  below: number,
  wanted: string,
  expected: number | undefined,
  broken: Set<string>,
  cam: boolean,
): Reason[] {
  const found: Record<Reason, boolean> = {
    damaged: Boolean(f.media?.problem || tooShort(f, expected) || broken.has(f.path)),
    cam,
    language: Boolean(f.media?.audio.length && lacks(audioOf(f), wanted)),
    resolution: (rankOf("resolution", resolutionOf(f)) ?? below) < below,
    compressed: isStarved(f),
  };
  return REASONS.filter((r) => found[r]);
}

/** A reason holds where every file of a part has it: next to a good one, a bad one can just go. */
function unitReasons(files: LibraryFileRow[], reasons: (f: LibraryFileRow) => Reason[]): Reason[] {
  if (!files.length) return [];
  if (files.length === 1) return reasons(files[0]!);
  const found = new Set<Reason>();
  for (const part of grouped(files, (f) => f.part).values())
    for (const r of reasons(part[0]!)) if (part.every((f) => reasons(f).includes(r))) found.add(r);
  return REASONS.filter((r) => found.has(r));
}

function haveOf(files: LibraryFileRow[], named?: Survey["named"]): Have {
  const unique = (of: (string | undefined | null)[]) => [...new Set(of.filter((v): v is string => Boolean(v)))];
  return {
    resolutions: unique(files.map(resolutionOf)).sort((a, b) => (rankOf("resolution", a) ?? 0) - (rankOf("resolution", b) ?? 0)),
    sources: unique(named ? files.map((f) => named(f).source) : []).sort((a, b) => (rankOf("source", a) ?? 0) - (rankOf("source", b) ?? 0)),
    languages: unique(files.flatMap(audioOf)).sort(),
    size: files.reduce((sum, f) => sum + f.size, 0),
    files: files.length,
  };
}

const union = (all: Reason[][]) => REASONS.filter((r) => all.some((some) => some.includes(r)));

export function survey(
  titles: LibraryTitleRow[],
  files: LibraryFileRow[],
  keptRows: KeptRow[],
  o: Pick<ListOptions, "below" | "wanted">,
  { broken = new Set(), episodes = [], before = new Map(), parsed = new Map() }: SurveyContext = {},
): Survey {
  const byTitle = grouped(files, (f) => f.titleId);
  const runtimes = grouped(episodes, (e) => e.titleId);
  const kept = new Set(keptRows.map(keptKey));
  const keptSeasons = grouped(keptRows, titleKey);
  const below = rankOf("resolution", o.below)!;
  const languages = new Set<string>();
  let unread = 0;
  for (const f of files) {
    if (!f.media) unread++;
    else for (const a of f.media.audio) if (a.language) languages.add(a.language);
  }
  const sourceIn = (name: string) => {
    if (!parsed.has(name)) parsed.set(name, parse(name).release.source);
    return parsed.get(name);
  };
  // The titles of a film or an episode are no tags of its file name
  const names = new Map<LibraryFileRow, Named>();
  const titlesOf = new Map<LibraryFileRow, string[]>();
  const named = (f: LibraryFileRow): Named => {
    let found = names.get(f);
    if (!found) {
      const old = before.get(f.path);
      const titles = titlesOf.get(f) ?? [];
      const own = path.basename(f.path);
      const cam = isCamRip(own, titles) || Boolean(old && isCamRip(path.basename(old.from), titles));
      // The name it had before namarr renamed it says more: the new one rarely names the source. Parsed only where a
      // row asks for it: most of a library is fine and never shown
      found = {
        get source() {
          return old ? (old.source ?? undefined) : sourceIn(own);
        },
        cam,
      };
      names.set(f, found);
    }
    return found;
  };

  const units: Unit[] = [];
  for (const title of titles) {
    const own = byTitle.get(title.id) ?? [];
    const rows = runtimes.get(title.id) ?? [];
    const long = longFiles(own, rows);
    const expected = runningTimes(title, own, long);
    const episodeNames = new Map(rows.map((e) => [episodeKey(e.season, e.episode), e.title]));
    for (const f of own) {
      const of = f.season === null || f.episode === null ? [] : episodesOf(f).map((key) => episodeNames.get(key));
      titlesOf.set(f, [title.title, ...of.filter((t): t is string => Boolean(t))]);
    }
    const found = new Map<LibraryFileRow, Reason[]>();
    const reasons = (f: LibraryFileRow) => {
      let of = found.get(f);
      if (!of) {
        of = fileReasons(f, below, o.wanted, expected.get(f), broken, named(f).cam);
        found.set(f, of);
      }
      return of;
    };
    const isKept = (season: number) => kept.size > 0 && kept.has(keptKey({ ...title, season }));
    const add = (unit: Pick<Unit, "season" | "reasons" | "files" | "episodes" | "total">, ignored: boolean) => {
      const leftAlone = isKept(unit.season);
      if (leftAlone || (!ignored && unit.reasons.length)) units.push({ title, kept: leftAlone, ignored, ...unit });
    };
    if (title.kind === "movie") {
      const film = own.filter((f) => !isExtra(f.path));
      add({ season: -1, reasons: unitReasons(film, reasons), files: film, episodes: [], total: 0 }, title.ignored);
      continue;
    }
    const byEpisode = new Map<string, LibraryFileRow[]>();
    for (const f of own) {
      if (f.season === null || f.episode === null) continue;
      for (const key of episodesOf(f)) {
        const list = byEpisode.get(key);
        if (list) list.push(f);
        else byEpisode.set(key, [f]);
      }
    }
    const seasons = new Map<number, FoundEpisode[]>();
    for (const [key, list] of byEpisode) {
      const [season, episode] = key.split("x").map(Number) as [number, number];
      const entry = { episode, reasons: unitReasons(list, reasons), files: list };
      const known = seasons.get(season);
      if (known) known.push(entry);
      else seasons.set(season, [entry]);
    }
    // A kept season without any file left is still shown, so that it can be taken back
    for (const k of keptSeasons.get(titleKey(title)) ?? []) if (k.season >= 0 && !seasons.has(k.season)) seasons.set(k.season, []);
    for (const [season, all] of seasons) {
      all.sort((a, b) => a.episode - b.episode);
      const wrong = all.filter((e) => e.reasons.length);
      const shown = wrong.length ? wrong : all;
      add(
        {
          season,
          reasons: union(wrong.map((e) => e.reasons)),
          // A file that holds two episodes counts once
          files: [...new Set(shown.flatMap((e) => e.files))],
          episodes: shown,
          total: all.length,
        },
        title.ignored || Boolean(title.ignoredSeasons?.includes(season)),
      );
    }
  }
  return { units, named, unread, languages: [...languages].sort() };
}

/** What a row is sorted by besides its name. */
type SortFacts = { resolution: number; source: number; rate: number; size: number };

/** Where the name says no source, neither the best nor the worst is taken for granted. */
const SOURCE_UNKNOWN = 3.5;

function sortFacts(files: LibraryFileRow[], named: Survey["named"]): SortFacts {
  let [resolution, source, rate, size] = [Infinity, Infinity, Infinity, 0];
  for (const f of files) {
    size += f.size;
    resolution = Math.min(resolution, rankOf("resolution", resolutionOf(f)) ?? Infinity);
    const { cam, source: said } = named(f);
    source = Math.min(source, cam ? -1 : (rankOf("source", said) ?? SOURCE_UNKNOWN));
    const own = pictureRate(f) ?? (f.media?.duration ? (f.size * 8) / f.media.duration : Infinity);
    rate = Math.min(rate, own);
  }
  return { resolution, source, rate, size };
}

/** `a - b`, also where both are the same infinity. */
const compare = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

type Listed = Unit & { rating?: number };

const byName = (a: Listed, b: Listed) => a.title.title.localeCompare(b.title.title) || a.title.id - b.title.id || a.season - b.season;

function sorted(units: Listed[], sort: UpgradeSort, dir: Direction, named: Survey["named"]): Listed[] {
  const sign = dir === "asc" ? 1 : -1;
  if (sort === "name") return units.sort((a, b) => sign * byName(a, b));
  if (sort === "imdb")
    // Without a rating there is nothing to compare: always last
    return units.sort(
      (a, b) =>
        Number(a.rating === undefined) - Number(b.rating === undefined) || sign * compare(a.rating ?? 0, b.rating ?? 0) || byName(a, b),
    );
  if (sort === "why") {
    // Ascending: the worst reason first, and more reasons before fewer
    const worst = (u: Listed) => (u.reasons.length ? REASONS.indexOf(u.reasons[0]!) : REASONS.length);
    return units.sort((a, b) => sign * (compare(worst(a), worst(b)) || compare(b.reasons.length, a.reasons.length)) || byName(a, b));
  }
  const facts = new Map(units.map((u) => [u, sortFacts(u.files, named)]));
  return units.sort((a, b) => {
    const [x, y] = [facts.get(a)!, facts.get(b)!];
    const by =
      sort === "size"
        ? compare(x.size, y.size)
        : compare(x.resolution, y.resolution) || compare(x.source, y.source) || compare(x.rate, y.rate) || compare(x.size, y.size);
    return sign * by || byName(a, b);
  });
}

/** Only what has the reason: its affected episodes and their files. */
function narrowed(unit: Unit, reason: Reason): Unit {
  if (unit.title.kind === "movie") return unit;
  const episodes = unit.episodes.filter((e) => e.reasons.includes(reason));
  return { ...unit, episodes, files: [...new Set(episodes.flatMap((e) => e.files))] };
}

export function upgradeList(
  all: Survey,
  o: Pick<ListOptions, "kind" | "reason" | "q" | "sort" | "dir" | "kept" | "limit">,
  ratings: Map<string, number | null> = new Map(),
): UpgradeList {
  const needle = o.q?.trim().toLowerCase();
  const inView = all.units.filter((u) => (o.kept ? u.kept : !u.kept && !u.ignored));
  const found = needle ? inView.filter((u) => u.title.title.toLowerCase().includes(needle)) : inView;
  const reason = o.kept ? undefined : o.reason;
  const matching = reason ? found.filter((u) => u.reasons.includes(reason)) : found;
  const has = (kind: Kind) => inView.some((u) => u.title.kind === kind && (!reason || u.reasons.includes(reason)));
  const kind = o.kind ?? (!has("movie") && has("series") ? "series" : "movie");
  const counts: Record<Reason, number> = { damaged: 0, cam: 0, language: 0, resolution: 0, compressed: 0 };
  for (const u of found) if (u.title.kind === kind) for (const r of u.reasons) counts[r]++;
  const shown: Listed[] = matching
    .filter((u) => u.title.kind === kind)
    .map((u) => {
      const rating = u.title.imdbId ? ratings.get(u.title.imdbId) : undefined;
      return { ...(reason ? narrowed(u, reason) : u), ...(rating == null ? {} : { rating }) };
    });
  const sort = o.sort ?? DEFAULT_SORT;
  const rows = sorted(shown, sort, o.dir ?? firstDirection(sort), all.named).slice(0, o.limit);
  return {
    rows: rows.map((u): UpgradeRow => {
      const { id: titleId, title, year, poster, imdbId } = u.title;
      return {
        titleId,
        title,
        year,
        poster,
        searchable: Boolean(imdbId),
        season: u.season < 0 ? null : u.season,
        reasons: u.reasons,
        ...(u.season < 0 ? {} : { episodes: { affected: u.reasons.length ? u.episodes.length : 0, total: u.total } }),
        damaged: u.episodes.filter((e) => e.reasons.includes("damaged")).map((e) => e.episode),
        have: haveOf(u.files, all.named),
        rating: u.rating,
      };
    }),
    total: shown.length,
    kind,
    counts,
    keptCount: all.units.filter((u) => u.kept && u.title.kind === kind).length,
    unread: all.unread,
    languages: all.languages,
  };
}

/** The episodes of one season that unfolds. */
export function upgradeEpisodes(all: Survey, titleId: number, season: number, reason?: Reason, kept = false): EpisodeEntry[] {
  const found = all.units.find((u) => u.title.id === titleId && u.season === season && u.kept === kept);
  return (found?.episodes ?? [])
    .filter((e) => e.files.length && (!reason || e.reasons.includes(reason)))
    .map((e) => ({ episode: e.episode, reasons: e.reasons, have: haveOf(e.files, all.named) }));
}

// ---------- releases ----------

/** What one release is, said first; `from` and `to` are what there is and what the name promises. */
export type Verdict = {
  kind: "better" | "large" | "unknown" | "notBetter" | "caution";
  why:
    | "resolution"
    | "language"
    | "source"
    | "repaired"
    | "notCam"
    | "lessCompressed"
    | "losesLanguage"
    | "noLanguage"
    | "unknown"
    | "lower"
    | "lessLanguage"
    | "same"
    | "cam"
    | "threeD"
    | "dubbed"
    | "screener"
    | "altered"
    | "wrongTitle"
    | "wrongSeason"
    | "wrongEpisode";
  from?: string;
  to?: string;
};

type Release = ParsedQuasarrRelease & {
  compare?: ReturnType<typeof judgeRelease>;
  cam?: boolean;
  flaw?: "threeD" | "dubbed" | "screener" | "altered";
  verdict: Verdict;
};

/** Much more than what is there, and large in itself: said, not refused. */
const LARGE_TIMES = 4;
const LARGE_BYTES = 20 * 1000 ** 3;

const MISMATCHED = { wrong_title: "wrongTitle", wrong_season: "wrongSeason", wrong_episode: "wrongEpisode" } as const;

/** `reasons`: what is wrong with what is there. `size`: of the release, where it compares to what is there. */
export function releaseVerdict(
  release: Omit<Release, "verdict">,
  present: Present,
  reasons: Reason[],
  wanted: string,
  size: number | null,
): Verdict {
  if (release.mismatch) return { kind: "caution", why: MISMATCHED[release.mismatch] };
  if (release.cam) return { kind: "caution", why: "cam" };
  // A name that says so is never called better
  if (release.flaw) return { kind: "unknown", why: release.flaw };
  const result = (key: string) => release.compare?.find((p) => p.key === key)?.result;
  const [resolution, language, source] = [result("resolution"), result("language"), result("source")];
  const to = { from: present.resolution, to: release.resolution };
  if (resolution === "worse") return { kind: "notBetter", why: "lower", ...to };
  if (language === "worse")
    return {
      kind: resolution === "better" ? "unknown" : "notBetter",
      why: resolution === "better" ? "losesLanguage" : "lessLanguage",
      ...to,
    };
  const better = (why: Verdict["why"], values: { from?: string; to?: string } = to): Verdict => ({
    kind: size !== null && size >= LARGE_BYTES && size >= present.size * LARGE_TIMES ? "large" : "better",
    why,
    ...values,
  });
  const stillMissing = reasons.includes("language") && release.languages.length > 0 && !release.languages.includes(wanted);
  if (resolution === "better") return stillMissing ? { kind: "unknown", why: "noLanguage", ...to } : better("resolution");
  if (language === "better") return better("language");
  if (reasons.includes("damaged")) return better("repaired");
  if (resolution !== "same") return { kind: "unknown", why: "unknown" };
  if (reasons.includes("cam")) return better("notCam");
  if (reasons.includes("compressed") && size !== null && size > present.size * 1.5) return better("lessCompressed");
  if (source === "better") return better("source", { from: present.source, to: release.source });
  return { kind: "notBetter", why: "same", ...to };
}

const VERDICT_ORDER: Verdict["kind"][] = ["better", "large", "unknown", "notBetter", "caution"];

/** The best first: by the verdict, then more pixels, then the smaller download. */
const bestFirst = (a: Release, b: Release) =>
  VERDICT_ORDER.indexOf(a.verdict.kind) - VERDICT_ORDER.indexOf(b.verdict.kind) ||
  (rankOf("resolution", b.resolution) ?? -1) - (rankOf("resolution", a.resolution) ?? -1) ||
  compare(a.sizeBytes ?? Infinity, b.sizeBytes ?? Infinity);

export type ReleaseSearch = {
  /** `cam`: filmed in a cinema, as the name says. */
  items: Release[];
  present: Present;
  complete: boolean;
  hasMore: boolean;
};

// ---------- what arrived ----------

/** Why a file cannot simply replace one of the library. */
export type Obstacle = "unsure" | "packed" | "several" | "double" | "oldGone" | "gone" | "link";

export type Facts = {
  file: string;
  size: number;
  resolution?: string;
  videoCodec?: string;
  hdr?: string;
  source?: string;
  duration?: number;
  audio: { language: string; channels?: number }[];
  subtitles: { language: string; forced: boolean }[];
};

export type Candidate = {
  itemId: number;
  season?: number;
  episodes: number[];
  next: Facts;
  old?: Facts;
  /** Unset where `obstacle` says why it cannot be compared; `new`: the library has no such file. */
  judgement?: ReplacementJudgement | "new";
  obstacle?: Obstacle;
  /** Another cut of the film than the old one. */
  otherEdition?: boolean;
  /** The film is in parts, and this would replace one of them. */
  onePart?: boolean;
  /** The facts not proven equal or better: with any of them it is asked before replacing. */
  asks?: Fact[];
  /** May replace without asking. */
  free?: boolean;
  /** Words of the new name that nothing reads. */
  words?: string[];
  /** There is no old one because it was deleted on purpose ("can go"). */
  deleted?: boolean;
  /** A label in the old name, which the new file would take, that no longer fits: `720p`. */
  label?: string;
  /** Of the last attempt to replace. */
  error?: string;
  /** What was compared; replacing checks that it is still so. */
  seen?: Seen;
};

export type Arrival = {
  downloadId: string;
  release: string;
  /** Unset where the library no longer has the title. */
  titleId?: number;
  title: string;
  jobId?: number;
  /** Where Quasarr put or puts the files, as namarr sees it. */
  folder?: string;
  /** Why nothing comes of it: the download, the import or the reading of its files. */
  error?: string;
  year: number | null;
  poster: string | null;
  /** What was asked for; unset for a film, `episode` also for a season pack. */
  season?: number;
  episode?: number;
} & (
  | { state: "loading"; progress: number | null; failed: boolean; gone: boolean }
  | { state: "reading" }
  | { state: "arrived"; files: Candidate[] }
);

/** Of the title a download was asked for; `id` 0 where the library dropped it. */
type Wished = Pick<LibraryTitleRow, "id" | "provider" | "kind" | "externalId" | "title" | "runtime">;

type Planned = {
  item: JobItem;
  season: number | undefined;
  episodes: number[];
  old?: LibraryFileRow;
  obstacle?: Obstacle;
  otherEdition?: boolean;
  onePart?: boolean;
};

export type Replaced = {
  titleId?: number;
  title: string;
  year: number | null;
  /** Still being replaced. */
  running: boolean;
  operationIds: number[];
  /** Operations whose replaced file is still kept. */
  backups: number[];
  bytes: number;
};

type Deps = {
  db: Db;
  jobs: Pick<JobService, "replace">;
  quasarr: Pick<QuasarrService, "search" | "grab" | "mapOutputPath">;
  probe: (file: string) => Promise<ProbeVerdict>;
  /** What only the frames say; unset or undefined: nobody can tell. */
  frames?: (file: string) => Promise<{ hdr10plus: boolean; interlaced: boolean } | undefined>;
};

const entryOf = ({ season, episode, episodeEnd, episodes, quality, edition, part }: LibraryFileRow): Replacement["entry"] => ({
  season,
  episode,
  episodeEnd,
  episodes,
  quality,
  edition,
  part,
});

/** The old name may call itself `720p` while the new file is more: the new one takes the name as it is. */
function staleLabel(file: string, next: MediaInfo | undefined, source: string | undefined): string | undefined {
  const named = parse(path.basename(file)).release;
  if (named.resolution && next?.resolution && named.resolution !== next.resolution) return named.resolution;
  return named.source && source && named.source !== source ? named.source : undefined;
}

const factsOf = (file: string, size: number, media: MediaInfo | undefined, source: string | undefined, extra: string[]): Facts => ({
  file: path.basename(file),
  size,
  resolution: media?.resolution,
  videoCodec: media?.videoCodec,
  hdr: media?.hdr,
  source,
  duration: media?.duration,
  audio: media?.audio.map((a) => ({ language: a.language ?? "und", channels: a.channels })) ?? [],
  subtitles: [
    ...(media?.subtitles.map((s) => ({ language: s.language ?? "und", forced: s.forced })) ?? []),
    ...extra.map((language) => ({ language, forced: false })),
  ],
});

const seenOf = (st: { size: number; mtimeMs: number; ino: number }, file: string) => ({
  file,
  size: st.size,
  mtime: Math.floor(st.mtimeMs),
  inode: st.ino,
});

/** The two files, and what was said about replacing one with the other. */
type Seen = { old: Replacement["old"] | null; source: Replacement["source"]; judged: string };

/** All that is shown before the question: with another of it, the answer no longer holds. */
const judgedOf = ({ judgement, deleted, label, otherEdition, onePart, asks, words }: Omit<Candidate, "seen">) =>
  JSON.stringify([judgement, deleted, label, otherEdition, onePart, asks, words]);

/** Field by field: what comes back from the browser has its keys in another order. */
const same = (a: Seen, b: Seen) =>
  a.judged === b.judged &&
  a.source.size === b.source.size &&
  a.source.mtime === b.source.mtime &&
  a.old?.file === b.old?.file &&
  a.old?.size === b.old?.size &&
  a.old?.mtime === b.old?.mtime &&
  a.old?.inode === b.old?.inode;

export class UpgradeService {
  /** What ffprobe read, until the file changes. */
  private readonly read = new Map<string, MediaInfo>();
  /** The last survey, while nothing was written to the database. */
  private surveyed?: { key: string; survey: Survey };

  constructor(private readonly deps: Deps) {}

  /** What parsing a file name says, which stays the same. */
  private readonly parsed = new Map<string, string | undefined>();

  /** Reading 45,000 files takes a few hundred milliseconds that block everything: once per change. */
  private survey(o: Pick<ListOptions, "below" | "wanted">): Survey {
    const { db } = this.deps;
    const written = db.$client.query("SELECT total_changes() AS n").get() as { n: number };
    const elsewhere = db.$client.query("PRAGMA data_version").get() as { data_version: number };
    const key = `${written.n}|${elsewhere.data_version}|${o.below}|${o.wanted}`;
    if (this.surveyed?.key !== key) {
      if (this.parsed.size > 100_000) this.parsed.clear();
      this.surveyed = {
        key,
        survey: survey(listLibraryTitles(db), listLibraryFiles(db), listKept(db), o, {
          broken: brokenFiles(db),
          episodes: listLibraryEpisodes(db),
          before: listNamesBefore(db),
          parsed: this.parsed,
        }),
      };
    }
    return this.surveyed.survey;
  }

  list(options: ListOptions): UpgradeList {
    const all = this.survey(options);
    const rated = getSettings(this.deps.db).imdb?.enabled ? listImdbRatings(this.deps.db) : [];
    return upgradeList(all, options, new Map(rated.map((r) => [r.imdbId, r.rating])));
  }

  episodes(options: Pick<ListOptions, "below" | "wanted" | "reason" | "kept"> & { titleId: number; season: number }): EpisodeEntry[] {
    const { titleId, season, reason, kept } = options;
    return upgradeEpisodes(this.survey(options), titleId, season, kept ? undefined : reason, kept);
  }

  keep(titleId: number, season: number | null, kept: boolean): void {
    const title = getLibraryTitle(this.deps.db, titleId);
    if (!title) throw new Error("Title not found in library");
    const { provider, kind, externalId } = title;
    setKept(this.deps.db, { provider, kind, externalId, season: kind === "movie" ? -1 : (season ?? 0) }, kept);
  }

  /** The files of a film, a season or one episode. */
  private filesOf(title: LibraryTitleRow, season?: number, episode?: number): LibraryFileRow[] {
    const files = listLibraryFiles(this.deps.db, title.id);
    if (title.kind === "movie") return files.filter((f) => !isExtra(f.path));
    if (episode === undefined) return files.filter((f) => f.season === season);
    return files.filter((f) => episodesOf(f).includes(episodeKey(season ?? null, episode)));
  }

  private releaseOf(file: string) {
    // The name it had before namarr renamed it says more: the new one rarely names the source
    return (findDoneItemByTarget(this.deps.db, file)?.parsedJson as Parsed | undefined)?.release ?? parse(file).release;
  }

  private presentOf(files: LibraryFileRow[]): Present {
    const shared = (of: (string | undefined)[]) => (of.every((v) => v === of[0]) ? of[0] : undefined);
    const have = haveOf(files);
    // A language counts when every file has it
    const languages = have.languages.filter((l) => l === "und" || files.every((f) => audioOf(f).includes(l)));
    return {
      resolution: have.resolutions[0],
      source: shared(files.map((f) => this.releaseOf(f.path).source)),
      videoCodec: shared(files.map((f) => f.media?.videoCodec)),
      languages: files.every((f) => f.media) ? languages : undefined,
      size: have.size,
    };
  }

  /** What Quasarr offers for one film, season or episode, each next to what is there. */
  async search(input: { titleId: number; season?: number; episode?: number; wanted: string; below?: Threshold }): Promise<ReleaseSearch> {
    const title = getLibraryTitle(this.deps.db, input.titleId);
    if (!title) throw new Error("Title not found in library");
    if (!title.imdbId) throw new Error(msg("quasarr_error_noImdb"));
    const files = this.filesOf(title, input.season, input.episode);
    // Deleted or gone since the list was shown
    if (!files.length) throw new Error(msg("upgrade_error_changed"));
    const present = this.presentOf(files);
    const ctx: SearchContext = {
      kind: title.kind,
      title: title.title,
      imdbId: title.imdbId,
      season: input.season,
      episode: input.episode,
      preferredLanguage: input.wanted,
    };
    if (title.order === "absolute" && input.episode !== undefined) {
      const row = this.deps.db.$client
        .query("SELECT absolute FROM library_episodes WHERE title_id = ? AND season = ? AND episode = ?")
        .get(title.id, input.season ?? 0, input.episode) as { absolute: number | null } | null;
      if (row?.absolute) ctx.absoluteEpisode = row.absolute;
    }
    const found = await this.deps.quasarr.search(ctx);
    const reasons = this.reasonsOf(input);
    const items = found.items.map((release) => {
      const cam = isCamRip(release.title, [title.title]);
      // A pack and one episode are not compared by size
      const pack = title.kind === "series" && !release.episodes.length;
      const comparable = !release.mismatch && (title.kind === "movie" || pack === (input.episode === undefined));
      const size = comparable ? release.sizeBytes : null;
      const compared = release.mismatch ? {} : { compare: judgeRelease(release, size, present, input.wanted) };
      const flaw = nameWarnings(release.title, [title.title]).find((w) => w !== "cam");
      const next = { ...release, cam, flaw, ...compared };
      return { ...next, verdict: releaseVerdict(next, present, reasons, input.wanted, size) };
    });
    items.sort(bestFirst);
    return { items, present, complete: found.complete, hasMore: found.hasMore };
  }

  /** What is wrong with what a search is for. */
  private reasonsOf(input: { titleId: number; season?: number; episode?: number; wanted: string; below?: Threshold }): Reason[] {
    const { units } = this.survey({ below: input.below ?? "1080p", wanted: input.wanted });
    const unit = units.find((u) => u.title.id === input.titleId && u.season === (u.title.kind === "movie" ? -1 : input.season));
    if (!unit) return [];
    if (input.episode === undefined) return unit.reasons;
    return unit.episodes.find((e) => e.episode === input.episode)?.reasons ?? [];
  }

  private async media(file: string): Promise<MediaInfo | undefined> {
    const st = await fs.stat(file).catch(() => undefined);
    if (!st) return undefined;
    const key = `${file}|${st.size}|${Math.floor(st.mtimeMs)}`;
    const known = this.read.get(key);
    if (known) return known;
    let found = await inspectVideo(file, this.deps.probe);
    // Only the frames say HDR10+, which can lie only over such a picture, and half pictures no field order names
    const pq = found?.hdr === "HDR10" || found?.hdr === "DV";
    if (found && !found.problem && (pq || found.interlaced === undefined)) {
      const frames = await this.deps.frames?.(file);
      if (frames) found = { ...found, interlaced: found.interlaced ?? frames.interlaced, ...(pq ? { hdr10plus: frames.hdr10plus } : {}) };
    }
    if (found) {
      if (this.read.size > 2000) this.read.clear();
      this.read.set(key, found);
    }
    return found;
  }

  /** `wanted`: the language looked for. The downloads asked for in the list that are not dealt with yet, and what each file of them would replace. */
  async arrivals(wanted: string, only?: string): Promise<Arrival[]> {
    const { db } = this.deps;
    const out: Arrival[] = [];
    const wishes = listQuasarrDownloads(db).filter((dl) => dl.wish && !dl.wish.dismissed && (only === undefined || dl.id === only));
    if (!wishes.length) return out;
    const titles = new Map(listLibraryTitles(db).map((t) => [titleKey(t), t]));
    for (const dl of wishes) {
      const wish = dl.wish!;
      const known = titles.get(titleKey(wish));
      const title: Wished = known ?? { ...wish, id: 0, runtime: null };
      const folder = dl.outputPath ? this.deps.quasarr.mapOutputPath(dl.outputPath) : undefined;
      const base = {
        downloadId: dl.id,
        release: dl.title,
        titleId: known?.id,
        title: title.title,
        year: known?.year ?? wish.year,
        poster: known?.poster ?? null,
        folder,
        ...(dl.season === null ? {} : { season: dl.season }),
        ...(dl.episode === null ? {} : { episode: dl.episode }),
      };
      const job = dl.importedJobId ? getJob(db, dl.importedJobId) : undefined;
      if (!job) {
        const failed = dl.state === "failed" || Boolean(dl.error);
        const loading = { state: "loading" as const, progress: dl.progressPercent, failed, gone: dl.state === "removed" };
        out.push({ ...base, ...loading, ...(dl.error ? { error: dl.error } : {}) });
        continue;
      }
      if (["pending", "scanning", "matching", "previewing", "executing"].includes(job.status)) {
        out.push({ ...base, jobId: job.id, state: "reading" });
        continue;
      }
      const all = allItems(db, job.id);
      // Samples and the like are no candidates
      const items = all.filter((i) => i.state !== "done" && i.state !== "skipped");
      if (!items.length && all.some((i) => i.state === "done")) continue;
      // Why there is nothing to compare, where the reading or the files themselves say it
      const why =
        job.error ?? (job.status === "cancelled" ? msg("upgrade_cancelled") : all.map((i) => i.error ?? i.reasons.at(-1)).find(Boolean));
      const files = await this.compare(dl, title, items, wanted);
      out.push({ ...base, jobId: job.id, state: "arrived", files, ...(!items.length && why ? { error: why } : {}) });
    }
    return out;
  }

  private async compare(dl: QuasarrDownloadRow, title: Wished, items: JobItem[], wanted: string): Promise<Candidate[]> {
    const files = listLibraryFiles(this.deps.db, title.id);
    const expected = runningTimes(title, files, longFiles(files, listLibraryEpisodes(this.deps.db, title.id)));
    const planned = items.map((item) => this.planned(dl, title, item, files));
    const episodes = listLibraryEpisodes(this.deps.db, title.id);
    const uses = new Map<number, number>();
    for (const p of planned) if (p.old) uses.set(p.old.id, (uses.get(p.old.id) ?? 0) + 1);
    const gone = deletedOnPurpose(this.deps.db);
    const wasDeleted = ({ season, episodes }: Pick<Planned, "season" | "episodes">) => {
      if (title.kind === "movie") return title.provider === "tmdb" && gone.films.has(title.externalId);
      const known = gone.seasons.get(`${title.provider}:${title.externalId}`)?.get(season ?? -1);
      return episodes.some((e) => known?.episodes.has(episodeKey(season ?? null, e)));
    };
    const broken = brokenFiles(this.deps.db);
    const out: Candidate[] = [];
    for (const { item, old, obstacle, ...at } of planned) {
      const packed = Boolean(packedIn(item.sourcePath));
      const release = (item.parsedJson as Parsed | null)?.release;
      const stat = packed ? undefined : await fs.stat(item.sourcePath).catch(() => undefined);
      const media = stat ? await this.media(item.sourcePath) : undefined;
      // The subtitle files that come along with the new one
      const along = item.companions.filter((c) => SUBTITLE_EXTENSIONS.includes(path.extname(c.from).slice(1).toLowerCase()));
      const subtitles = along.filter((c) => !/forced/i.test(c.suffix ?? "")).map((c) => subtitleLanguage(c.suffix ?? "") ?? "und");
      const next = factsOf(item.sourcePath, item.size, media, release?.source, subtitles);
      const candidate: Candidate = { itemId: item.id, ...at, next, ...(item.error ? { error: item.error } : {}) };
      if (!old && wasDeleted(at)) candidate.deleted = true;
      // Replacing a link would leave its file, or take the file of something else
      const link = old ? (await fs.lstat(old.path).catch(() => undefined))?.isSymbolicLink() : false;
      const oldStat = old ? await fs.stat(old.path).catch(() => undefined) : undefined;
      let gone: string[] = [];
      let staying: string[] = [];
      let oldMedia: MediaInfo | undefined;
      if (old && oldStat) {
        // Subtitles namarr fetched go into the backup with the old file, the user's own stay where they are
        const fetched = await fetchedFor(this.deps.db, old.path).catch(() => []);
        const languageIn = (file: string) => subtitleLanguage(file.slice(old.path.length - path.extname(old.path).length)) ?? "und";
        gone = fetched.map(languageIn);
        staying = (old.sidecars ?? []).filter((l) => !gone.includes(l));
        // Read from the file itself, as the new one is; what the library holds only where it cannot be read
        const held = old.media?.size === oldStat.size && old.media.mtime === Math.round(oldStat.mtimeMs) ? old.media : undefined;
        oldMedia = (await this.media(old.path)) ?? held;
        candidate.old = factsOf(old.path, oldStat.size, oldMedia, this.releaseOf(old.path).source, old.sidecars ?? []);
      }
      if (old && oldStat) candidate.label = staleLabel(old.path, media, release?.source);
      const why = packed ? "packed" : !stat ? "gone" : (obstacle ?? (uses.get(old?.id ?? -1)! > 1 ? "several" : link ? "link" : undefined));
      if (why) out.push({ ...candidate, obstacle: why });
      else if (old && !oldStat) out.push({ ...candidate, obstacle: "oldGone" });
      else {
        const titles = [
          title.title,
          ...episodes.filter((e) => e.season === at.season && at.episodes.includes(e.episode)).flatMap((e) => e.title ?? []),
        ];
        const history = old ? findDoneItemByTarget(this.deps.db, old.path) : undefined;
        const before = history?.sourcePath;
        // A cut is named wherever somebody knew it: the library, what namarr read before it renamed, either name
        const cut = (...said: (string | null | undefined)[]) => said.find(Boolean)?.toLowerCase() ?? null;
        const editionOld = cut(
          old?.edition,
          (history?.parsedJson as Parsed | undefined)?.edition,
          old && parse(path.basename(old.path)).edition,
          before && parse(path.basename(before)).edition,
        );
        const editionNew = cut(
          (item.parsedJson as Parsed | null)?.edition,
          parse(path.basename(item.sourcePath)).edition,
          parse(`${dl.title}.mkv`).edition,
        );
        const otherEdition = Boolean(old) && (at.otherEdition || editionOld !== editionNew);
        const sides = old && {
          next: {
            size: stat!.size,
            media,
            release,
            name: [dl.title, path.basename(item.sourcePath)],
            titles,
            sidecars: [...subtitles, ...staying],
          },
          old: {
            size: oldStat!.size,
            media: oldMedia,
            release: this.releaseOf(old.path),
            name: [path.basename(old.path), ...(before ? [path.basename(before)] : [])],
            titles,
            sidecars: gone,
            broken: broken.has(old.path),
          },
        };
        const judgement = sides ? judgeReplacement(sides.next, sides.old, wanted, expected.get(old!)) : ("new" as const);
        const asks = sides
          ? unproven({
              ...sides,
              expected: expected.get(old!),
              otherEdition,
              onePart: Boolean(at.onePart),
              sure: !obstacle,
            })
          : [];
        const words = asks.includes("words") ? unknownWords(sides!) : undefined;
        if (otherEdition) candidate.otherEdition = true;
        // Another cut is not the same film in better
        if (judgement !== "new" && (otherEdition || at.onePart) && judgement.verdict === "better") judgement.verdict = "unsure";
        const said = { ...candidate, judgement, asks, words, free: isFree({ ...candidate, judgement, asks }) };
        const seen = {
          old: old ? seenOf(oldStat!, old.path) : null,
          source: { size: stat!.size, mtime: Math.floor(stat!.mtimeMs) },
          judged: judgedOf(said),
        };
        out.push({ ...said, seen });
      }
    }
    return out.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episodes[0] ?? 0) - (b.episodes[0] ?? 0));
  }

  /** Which file of the library this one of the download stands for. */
  private planned(dl: QuasarrDownloadRow, title: Wished, item: JobItem, files: LibraryFileRow[]): Planned {
    const parsed = item.parsedJson as Parsed | null;
    const match = item.matchJson;
    const at = {
      item,
      season: title.kind === "series" ? (match?.episodes[0]?.season ?? undefined) : undefined,
      episodes: title.kind === "series" ? (match?.episodes.map((e) => e.episode) ?? []) : [],
    };
    const sure = match?.best?.id === title.externalId && item.confidence >= 0.9 && (title.kind === "movie" || at.episodes.length > 0);
    // Asked for one episode or season: a file of another one was not asked for
    const asked = (dl.season === null || at.season === dl.season) && (dl.episode === null || at.episodes.includes(dl.episode));
    if (!sure || (title.kind === "series" && !asked)) return { ...at, obstacle: "unsure" as const };
    let own: LibraryFileRow[];
    let otherEdition = false;
    if (title.kind === "movie") {
      own = files.filter((f) => !isExtra(f.path) && (f.part ?? null) === (parsed?.part ?? null));
      // The release may name the cut where the file in it does not
      const edition = (parsed?.edition ?? parse(`${dl.title}.mkv`).edition)?.toLowerCase() ?? null;
      if (own.length > 1) own = own.filter((f) => (f.edition ?? null) === edition);
      else otherEdition = own.length === 1 && (own[0]!.edition ?? null) !== edition;
      // Files that are no part, or other parts: nothing says which one this stands for
      if (!own.length && files.some((f) => !isExtra(f.path))) return { ...at, obstacle: "several" as const };
    } else {
      const keys = at.episodes.map((e) => episodeKey(at.season!, e));
      own = files.filter((f) => episodesOf(f).some((e) => keys.includes(e)));
      // Replacing a double episode with one of its halves would lose the other, and a double has another name
      const there = own.length === 1 ? episodesOf(own[0]!) : undefined;
      if (there && (there.length !== keys.length || !there.every((e) => keys.includes(e)))) return { ...at, obstacle: "double" as const };
      if (own.length > 1 && keys.length > 1) return { ...at, obstacle: "double" as const };
    }
    if (own.length > 1) return { ...at, obstacle: "several" as const };
    const part = own[0]?.part ?? null;
    const onePart = title.kind === "movie" && part !== null && files.some((f) => !isExtra(f.path) && f.part !== part);
    return { ...at, old: own[0], otherEdition, onePart };
  }

  /**
   * Replaces what the user ticked. Compared again first: only what still is as it was seen, and never with a file that
   * is not fit or does not improve anything.
   */
  async replace(
    downloadId: string,
    wanted: string,
    picks: { itemId: number; seen: NonNullable<Candidate["seen"]> }[],
    /** The user was asked and said yes. Without it only one clearly better file is replaced. */
    confirmed = false,
  ): Promise<void> {
    // Decided again, on what the files hold now
    this.read.clear();
    const [arrival] = await this.arrivals(wanted, downloadId);
    if (arrival?.state !== "arrived" || !arrival.jobId) throw new Error(msg("upgrade_error_changed"));
    const chosen = picks.map((pick) => {
      const c = arrival.files.find((f) => f.itemId === pick.itemId);
      if (!c?.seen || !same(c.seen, pick.seen)) throw new Error(msg("upgrade_error_changed"));
      if (c.judgement !== "new" && c.judgement?.verdict === "notBetter") throw new Error(msg("upgrade_error_notBetter"));
      if (!confirmed && (picks.length > 1 || !c.free)) throw new Error(msg("upgrade_error_confirm"));
      const row = c.seen.old && getLibraryFileByPath(this.deps.db, c.seen.old.file);
      return { itemId: c.itemId, ...c.seen, entry: row ? entryOf(row) : null };
    });
    await this.deps.jobs.replace(arrival.jobId, chosen);
  }

  /**
   * What replacing with a download did and can still be taken back: the operations of its files, and those among them
   * whose backup is still there. `itemIds` empty: all of the download.
   */
  async replaced(downloadId: string, itemIds: number[]): Promise<Replaced> {
    const { db } = this.deps;
    const dl = listQuasarrDownloads(db).find((d) => d.id === downloadId && d.wish);
    const job = dl?.importedJobId ? getJob(db, dl.importedJobId) : undefined;
    if (!dl?.wish || !job) return { title: "", year: null, running: false, operationIds: [], backups: [], bytes: 0 };
    const known = listLibraryTitles(db).find((t) => titleKey(t) === titleKey(dl.wish!));
    const about = { titleId: known?.id, title: known?.title ?? dl.wish.title, year: known?.year ?? dl.wish.year };
    if (["pending", "scanning", "matching", "previewing", "executing"].includes(job.status))
      return { ...about, running: true, operationIds: [], backups: [], bytes: 0 };
    const chosen = new Set(itemIds);
    const ops = listOperations(db, { jobId: job.id, limit: 100_000 }).filter(
      (o) => o.jobItemId !== null && (!chosen.size || chosen.has(o.jobItemId)),
    );
    const ids = new Set(ops.map((o) => o.id));
    const backups = (await listBackups(db)).filter((b) => ids.has(b.operationId));
    return {
      ...about,
      running: false,
      operationIds: [...ids],
      backups: backups.map((b) => b.operationId),
      bytes: backups.reduce((sum, b) => sum + b.size, 0),
    };
  }

  /** The old files stay, the download stays where it is. */
  dismiss(downloadId: string): void {
    dismissQuasarrWish(this.deps.db, downloadId);
  }
}
