import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  inspectVideo,
  isCamRip,
  judgeRelease,
  judgeReplacement,
  type MediaInfo,
  type Parsed,
  type Present,
  type ProbeVerdict,
  packedIn,
  parse,
  type ReplacementJudgement,
  rankOf,
  SUBTITLE_EXTENSIONS,
  subtitleLanguage,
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
  type JobItem,
  type KeptRow,
  type LibraryEpisodeRow,
  type LibraryFileRow,
  type LibraryTitleRow,
  listKept,
  listLibraryEpisodes,
  listLibraryFiles,
  listLibraryTitles,
  listQuasarrDownloads,
  type QuasarrDownloadRow,
  type Replacement,
  setKept,
} from "@namarr/db";
import { episodeKey, episodesOf, isExtra } from "~/lib/library-copies";
import { lacks } from "~/lib/library-health";
import type { Reason, Threshold, UpgradeSort } from "~/lib/upgrade";
import { fetchedFor } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { longFiles, runningTimes, tooShort } from "./library-health.server.ts";
import type { ParsedQuasarrRelease, QuasarrService, SearchContext } from "./quasarr.server.ts";

/** "Could be better": what of the library is below what the user wants, and replacing it with a download. */

// ---------- the list ----------

export type ListOptions = {
  below: Threshold;
  wanted: string;
  reason?: Reason;
  q?: string;
  order?: UpgradeSort;
  limit: number;
};

/** What is there now, of one file or several. */
export type Have = { resolutions: string[]; languages: string[]; size: number; files: number };

export type EpisodeEntry = { episode: number; reasons: Reason[]; have: Have };
export type SeasonEntry = { season: number; reasons: Reason[]; episodes: number };

export type UpgradeEntry = {
  titleId: number;
  title: string;
  year: number | null;
  poster: string | null;
  searchable: boolean;
  reasons: Reason[];
} & ({ kind: "movie"; have: Have } | { kind: "series"; seasons: SeasonEntry[] });

export type KeptEntry = { titleId: number; title: string; year: number | null; kind: "movie" | "series"; season: number | null };

export type UpgradeList = {
  entries: UpgradeEntry[];
  /** Films and series that match; `entries` holds the first of them. */
  total: number;
  /** Films and seasons with each reason, before filtering by one. */
  counts: Record<Reason, number>;
  kept: KeptEntry[];
  /** Files nobody looked into yet: only their names speak. */
  unread: number;
  /** Of the audio in the library, for choosing the one looked for. */
  languages: string[];
};

type FoundEpisode = { episode: number; reasons: Reason[]; files: LibraryFileRow[] };
type FoundSeason = { season: number; reasons: Reason[]; episodes: FoundEpisode[] };
type Found = { title: LibraryTitleRow; reasons: Reason[] } & ({ files: LibraryFileRow[] } | { seasons: FoundSeason[] });

/** What of the library falls short, before anyone filters or looks at a page of it. */
export type Survey = { found: Found[]; kept: KeptEntry[]; unread: number; languages: string[] };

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

function fileReasons(f: LibraryFileRow, below: number, wanted: string, expected: number | undefined, broken: Set<string>): Reason[] {
  const reasons: Reason[] = [];
  const rank = rankOf("resolution", f.media?.resolution ?? f.quality ?? undefined);
  if (rank !== undefined && rank < below) reasons.push("resolution");
  if (f.media?.audio.length && lacks(audioOf(f), wanted)) reasons.push("language");
  if (f.media?.problem || tooShort(f, expected) || broken.has(f.path)) reasons.push("damaged");
  return reasons;
}

/** A reason holds where every file of a part has it: next to a good one, a bad one can just go. */
function unitReasons(files: LibraryFileRow[], reasons: Map<LibraryFileRow, Reason[]>): Reason[] {
  if (files.length === 1) return reasons.get(files[0]!)!;
  const found = new Set<Reason>();
  for (const part of grouped(files, (f) => f.part).values())
    for (const r of reasons.get(part[0]!)!) if (part.every((f) => reasons.get(f)!.includes(r))) found.add(r);
  return [...found];
}

function haveOf(files: LibraryFileRow[]): Have {
  const unique = (of: (string | undefined | null)[]) => [...new Set(of.filter((v): v is string => Boolean(v)))];
  return {
    resolutions: unique(files.map((f) => f.media?.resolution ?? f.quality)).sort(
      (a, b) => (rankOf("resolution", a) ?? 0) - (rankOf("resolution", b) ?? 0),
    ),
    languages: unique(files.flatMap(audioOf)).sort(),
    size: files.reduce((sum, f) => sum + f.size, 0),
    files: files.length,
  };
}

const union = (all: Reason[][]) => (["resolution", "language", "damaged"] as const).filter((r) => all.some((some) => some.includes(r)));

type Wanting = {
  kept: Set<string>;
  broken: Set<string>;
  below: number;
  wanted: string;
  /** Running times of the episodes, by title. */
  episodes: Map<number, LibraryEpisodeRow[]>;
};

function foundOf(
  title: LibraryTitleRow,
  files: LibraryFileRow[],
  { kept, broken, below, wanted, episodes: runtimes }: Wanting,
): Found | undefined {
  const isKept = (season: number) => kept.size > 0 && kept.has(keptKey({ ...title, season }));
  const long = longFiles(files, runtimes.get(title.id) ?? []);
  const expected = runningTimes(title, files, long);
  const reasons = new Map(files.map((f) => [f, fileReasons(f, below, wanted, expected.get(f), broken)]));
  if (title.kind === "movie") {
    const film = files.filter((f) => !isExtra(f.path));
    if (isKept(-1) || !film.length) return;
    const found = unitReasons(film, reasons);
    return found.length ? { title, reasons: found, files: film } : undefined;
  }
  const episodes = new Map<string, LibraryFileRow[]>();
  for (const f of files) {
    if (f.season === null || f.episode === null) continue;
    for (const key of episodesOf(f)) {
      const own = episodes.get(key);
      if (own) own.push(f);
      else episodes.set(key, [f]);
    }
  }
  const seasons = new Map<number, FoundSeason>();
  for (const [key, own] of episodes) {
    const [season, episode] = key.split("x").map(Number) as [number, number];
    if (title.ignoredSeasons?.includes(season) || isKept(season)) continue;
    const found = unitReasons(own, reasons);
    if (!found.length) continue;
    const entry = seasons.get(season) ?? { season, reasons: [], episodes: [] };
    entry.episodes.push({ episode, reasons: found, files: own });
    seasons.set(season, entry);
  }
  if (!seasons.size) return;
  const list = [...seasons.values()].sort((a, b) => a.season - b.season);
  for (const s of list) {
    s.episodes.sort((a, b) => a.episode - b.episode);
    s.reasons = union(s.episodes.map((e) => e.reasons));
  }
  return { title, reasons: union(list.map((s) => s.reasons)), seasons: list };
}

export function survey(
  titles: LibraryTitleRow[],
  files: LibraryFileRow[],
  keptRows: KeptRow[],
  o: Pick<ListOptions, "below" | "wanted">,
  /** Paths the file check found damaged or unreadable. */
  broken: Set<string> = new Set(),
  episodes: LibraryEpisodeRow[] = [],
): Survey {
  const byTitle = grouped(files, (f) => f.titleId);
  const runtimes = grouped(episodes, (e) => e.titleId);
  const kept = new Set(keptRows.map(keptKey));
  const below = rankOf("resolution", o.below)!;
  const known = new Map(titles.map((t) => [titleKey(t), t]));
  const languages = new Set<string>();
  let unread = 0;
  for (const f of files) {
    if (!f.media) unread++;
    else for (const a of f.media.audio) if (a.language) languages.add(a.language);
  }
  return {
    found: titles.flatMap((t) =>
      t.ignored ? [] : (foundOf(t, byTitle.get(t.id) ?? [], { kept, broken, below, wanted: o.wanted, episodes: runtimes }) ?? []),
    ),
    kept: keptRows
      .flatMap((k) => {
        const t = known.get(titleKey(k));
        return t ? [{ titleId: t.id, title: t.title, year: t.year, kind: t.kind, season: k.season < 0 ? null : k.season }] : [];
      })
      .sort((a, b) => a.title.localeCompare(b.title) || (a.season ?? 0) - (b.season ?? 0)),
    unread,
    languages: [...languages].sort(),
  };
}

const affected = (f: Found, reason: Reason | undefined) =>
  "files" in f ? 1 : f.seasons.reduce((n, s) => n + s.episodes.filter((e) => !reason || e.reasons.includes(reason)).length, 0);

export function upgradeList(all: Survey, o: Pick<ListOptions, "reason" | "q" | "order" | "limit">): UpgradeList {
  const needle = o.q?.trim().toLowerCase();
  const found = needle ? all.found.filter((f) => f.title.title.toLowerCase().includes(needle)) : all.found;
  const counts: Record<Reason, number> = { resolution: 0, language: 0, damaged: 0 };
  for (const f of found)
    for (const reasons of "files" in f ? [f.reasons] : f.seasons.map((s) => s.reasons)) for (const r of reasons) counts[r]++;
  const { reason } = o;
  const shown = reason ? found.filter((f) => f.reasons.includes(reason)) : [...found];
  const weight = o.order === "most" ? new Map(shown.map((f) => [f, affected(f, reason)])) : undefined;
  shown.sort((a, b) => (weight ? weight.get(b)! - weight.get(a)! : 0) || a.title.title.localeCompare(b.title.title));
  return {
    entries: shown.slice(0, o.limit).map((f): UpgradeEntry => {
      const { id: titleId, title, year, poster, imdbId } = f.title;
      const base = { titleId, title, year, poster, searchable: Boolean(imdbId), reasons: f.reasons };
      if ("files" in f) return { ...base, kind: "movie", have: haveOf(f.files) };
      const seasons = f.seasons
        .filter((s) => !reason || s.reasons.includes(reason))
        .map((s) => ({
          season: s.season,
          reasons: s.reasons,
          episodes: reason ? s.episodes.filter((e) => e.reasons.includes(reason)).length : s.episodes.length,
        }));
      return { ...base, kind: "series", seasons };
    }),
    total: shown.length,
    counts,
    kept: all.kept,
    unread: all.unread,
    languages: all.languages,
  };
}

/** The episodes of one season that unfolds. */
export function upgradeEpisodes(all: Survey, titleId: number, season: number, reason?: Reason): EpisodeEntry[] {
  const found = all.found.find((f) => f.title.id === titleId);
  if (!found || "files" in found) return [];
  return (found.seasons.find((s) => s.season === season)?.episodes ?? [])
    .filter((e) => !reason || e.reasons.includes(reason))
    .map((e) => ({ episode: e.episode, reasons: e.reasons, have: haveOf(e.files) }));
}

// ---------- releases ----------

export type ReleaseSearch = {
  /** `cam`: filmed in a cinema, as the name says. */
  items: (ParsedQuasarrRelease & { compare?: ReturnType<typeof judgeRelease>; cam?: boolean })[];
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
};

type Deps = {
  db: Db;
  jobs: Pick<JobService, "replace">;
  quasarr: Pick<QuasarrService, "search" | "grab" | "mapOutputPath">;
  probe: (file: string) => Promise<ProbeVerdict>;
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

const camName = (release: string, file: string) => (isCamRip(release) ? release : path.basename(file));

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

type Seen = { old: Replacement["old"] | null; source: Replacement["source"] };

/** Field by field: what comes back from the browser has its keys in another order. */
const same = (a: Seen, b: Seen) =>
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

  /** Reading 45,000 files takes a few hundred milliseconds that block everything: once per change. */
  private survey(o: Pick<ListOptions, "below" | "wanted">): Survey {
    const { db } = this.deps;
    const written = db.$client.query("SELECT total_changes() AS n").get() as { n: number };
    const elsewhere = db.$client.query("PRAGMA data_version").get() as { data_version: number };
    const key = `${written.n}|${elsewhere.data_version}|${o.below}|${o.wanted}`;
    if (this.surveyed?.key !== key)
      this.surveyed = {
        key,
        survey: survey(listLibraryTitles(db), listLibraryFiles(db), listKept(db), o, brokenFiles(db), listLibraryEpisodes(db)),
      };
    return this.surveyed.survey;
  }

  list(options: ListOptions): UpgradeList {
    return upgradeList(this.survey(options), options);
  }

  episodes(options: Pick<ListOptions, "below" | "wanted" | "reason"> & { titleId: number; season: number }): EpisodeEntry[] {
    return upgradeEpisodes(this.survey(options), options.titleId, options.season, options.reason);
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
  async search(input: { titleId: number; season?: number; episode?: number; wanted: string }): Promise<ReleaseSearch> {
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
    const items = found.items.map((release) => {
      const cam = isCamRip(release.title);
      if (release.mismatch) return { ...release, cam };
      // A pack and one episode are not compared by size
      const pack = title.kind === "series" && !release.episodes.length;
      const comparable = title.kind === "movie" || pack === (input.episode === undefined);
      const size = comparable ? release.sizeBytes : null;
      return { ...release, cam, compare: judgeRelease(release, size, present, input.wanted) };
    });
    return { items, present, complete: found.complete, hasMore: found.hasMore };
  }

  private async media(file: string): Promise<MediaInfo | undefined> {
    const st = await fs.stat(file).catch(() => undefined);
    if (!st) return undefined;
    const key = `${file}|${st.size}|${Math.floor(st.mtimeMs)}`;
    const known = this.read.get(key);
    if (known) return known;
    const found = await inspectVideo(file, this.deps.probe);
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
      const base = { downloadId: dl.id, release: dl.title, titleId: known?.id, title: title.title, folder };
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
        oldMedia =
          old.media?.size === oldStat.size && old.media.mtime === Math.round(oldStat.mtimeMs) ? old.media : await this.media(old.path);
        candidate.old = factsOf(old.path, oldStat.size, oldMedia, this.releaseOf(old.path).source, old.sidecars ?? []);
      }
      if (old && oldStat) candidate.label = staleLabel(old.path, media, release?.source);
      const why = packed ? "packed" : !stat ? "gone" : (obstacle ?? (uses.get(old?.id ?? -1)! > 1 ? "several" : link ? "link" : undefined));
      if (why) out.push({ ...candidate, obstacle: why });
      else if (old && !oldStat) out.push({ ...candidate, obstacle: "oldGone" });
      else {
        const seen = { old: old ? seenOf(oldStat!, old.path) : null, source: { size: stat!.size, mtime: Math.floor(stat!.mtimeMs) } };
        const judgement = old
          ? judgeReplacement(
              { size: stat!.size, media, release, name: camName(dl.title, item.sourcePath), sidecars: [...subtitles, ...staying] },
              { size: oldStat!.size, media: oldMedia, release: this.releaseOf(old.path), sidecars: gone, broken: broken.has(old.path) },
              wanted,
              expected.get(old),
            )
          : ("new" as const);
        // Another cut is not the same film in better
        if (judgement !== "new" && at.otherEdition && judgement.verdict === "better") judgement.verdict = "unsure";
        out.push({ ...candidate, judgement, seen });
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
      const edition = parsed?.edition?.toLowerCase() ?? null;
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
    return { ...at, old: own[0], otherEdition };
  }

  /**
   * Replaces what the user ticked. Compared again first: only what still is as it was seen, and never with a file that
   * is not fit or does not improve anything.
   */
  async replace(downloadId: string, wanted: string, picks: { itemId: number; seen: NonNullable<Candidate["seen"]> }[]): Promise<void> {
    const [arrival] = await this.arrivals(wanted, downloadId);
    if (arrival?.state !== "arrived" || !arrival.jobId) throw new Error(msg("upgrade_error_changed"));
    const chosen = picks.map((pick) => {
      const c = arrival.files.find((f) => f.itemId === pick.itemId);
      if (!c?.seen || !same(c.seen, pick.seen)) throw new Error(msg("upgrade_error_changed"));
      if (c.judgement !== "new" && c.judgement?.verdict === "notBetter") throw new Error(msg("upgrade_error_notBetter"));
      const row = c.seen.old && getLibraryFileByPath(this.deps.db, c.seen.old.file);
      return { itemId: c.itemId, ...c.seen, entry: row ? entryOf(row) : null };
    });
    await this.deps.jobs.replace(arrival.jobId, chosen);
  }

  /** The old files stay, the download stays where it is. */
  dismiss(downloadId: string): void {
    dismissQuasarrWish(this.deps.db, downloadId);
  }
}
