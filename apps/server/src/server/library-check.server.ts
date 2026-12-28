import { type EpisodeInfo, type MatchResult, mapLimit, type Parsed, resolveInRoots } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allItems,
  allowedRoots,
  deletedOnPurpose,
  getJob,
  getSettings,
  type JobConfig,
  type JobItem,
  lastCheck,
  resolveFormats,
  type SeriesProvider,
  type Settings,
} from "@namarr/db";
import { AUTO_APPROVE } from "~/lib/constants";
import { deletedEpisode, isExtra } from "~/lib/library-copies";
import { isDoubtReason } from "./job-common.server.ts";
import type { Runtime } from "./runtime.server.ts";

/** Files or titles sent to the page per list; the counts are always complete. */
const SHOWN = 200;
const BUSY = ["pending", "scanning", "matching", "previewing"];

export type CheckFile = { itemId: number; path: string; size: number; quality?: string };
export type MissingSeason = { season: number; episodes: number[] /** Nothing of this season is there. */; whole: boolean };
export type LibraryReport = {
  /** The real path of the folder, which all paths below start with. */
  root: string;
  files: number;
  wrong: { total: number; shown: { itemId: number; from: string; to: string }[] };
  /** Without a sure match: they count for nothing else here. */
  unsure: number;
  duplicates: { total: number; shown: { title: string; year?: number; episode?: string; files: CheckFile[] }[] };
  missing: { total: number; shown: { title: string; year?: number; seasons: MissingSeason[] }[] };
  /** Series whose episodes the source did not tell. */
  unanswered: string[];
  /** Titles without a name: the format needs details the source did not give. */
  noDetails: string[];
};

/** Starts the check of a library folder: an ordinary preview, with the folder as source and as target. */
export async function startCheck(rt: Pick<Runtime, "db" | "jobs">, folder: string) {
  const settings = getSettings(rt.db);
  const root = await resolveInRoots(folder, allowedRoots(settings));
  const last = lastCheck(rt.db, folder);
  if (last && BUSY.includes(last.status)) return last;
  return rt.jobs.create({ paths: [root], config: checkConfig(settings, root, folder) });
}

/** A preview that only looks: the folder `root` is source and target, named `folder` in the settings. */
export function checkConfig(settings: Settings, root: string, folder: string): JobConfig {
  const formats = resolveFormats(settings, {});
  return {
    mode: "media",
    media: "video",
    template: { movie: formats.movie.template, episode: formats.series.template, album: formats.album.template },
    formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
    rules: [],
    action: "test",
    conflictPolicy: "skip",
    targets: { movie: root, series: root },
    check: folder,
  };
}

const two = (n: number) => String(n).padStart(2, "0");

/** What the check found: from its job's files, and the episode lists of the source. */
export async function libraryReport(
  rt: Pick<Runtime, "db" | "provider">,
  jobId: number,
  today = new Date(),
): Promise<LibraryReport | null> {
  const job = getJob(rt.db, jobId);
  if (!job?.config.check || job.config.titleCheck !== undefined || BUSY.includes(job.status)) return null;
  const items = allItems(rt.db, jobId).filter(isThere);
  // Stopped before anything was recognized: that says nothing about the folder
  if (job.status === "cancelled" && !items.some((i) => i.matchJson)) return null;
  const sure = items.filter(isSure);
  // A name in doubt is not listed as the right one
  const doubted = (i: JobItem) => !i.approved && i.reasons.some(isDoubtReason);
  const wrong = items.filter((i) => i.state !== "done" && i.targetPath && i.targetPath !== i.sourcePath && isSure(i) && !doubted(i));

  const copies = new Map<string, { title: string; year?: number; episode?: string; files: CheckFile[] }>();
  const bySeries = new Map<string, { match: MatchResult; items: JobItem[] }>();
  for (const item of sure) {
    const match = item.matchJson as MatchResult;
    const best = match.best!;
    // Only for movies: an episode's title may end like that, and a series may be called "Extras"
    if (best.kind === "movie" && isExtra(item.sourcePath)) continue;
    const parsed = item.parsedJson as Parsed | null;
    const file = { itemId: item.id, path: pathOf(item), size: item.size, quality: parsed?.release.resolution };
    const id = `${best.provider}:${best.kind}:${best.id}`;
    const episodes = best.kind === "series" ? match.episodes : [undefined];
    for (const e of episodes) {
      // CD1 and CD2, or two cuts of a film, are no copies of each other
      // Files of every season can hang on one AniDB entry, where each counts from 1
      const season = best.seasonsAsEntries ? (parsed?.season ?? 1) : undefined;
      const key = [id, season, e && `${e.season}x${e.episode}`, parsed?.part, editionOf(item)].join("|");
      const entry = copies.get(key) ?? {
        title: best.title,
        year: best.year,
        episode: e && `S${two(e.season)}E${two(e.episode)}`,
        files: [],
      };
      entry.files.push(file);
      copies.set(key, entry);
    }
    if (best.kind === "series") {
      const entry = bySeries.get(id) ?? { match, items: [] };
      entry.items.push(item);
      bySeries.set(id, entry);
    }
  }
  const duplicates = [...copies.values()].filter((c) => c.files.length > 1);

  const settings = getSettings(rt.db);
  const unanswered: string[] = [];
  type Gaps = LibraryReport["missing"]["shown"][number];
  const gone = deletedOnPurpose(rt.db).seasons;
  const missing = await mapLimit([...bySeries.values()], 4, async ({ match, items: own }): Promise<Gaps | undefined> => {
    const best = match.best!;
    try {
      // The source that gave the id: the settings may name another one by now
      const provider = rt.provider({ series: best.provider as SeriesProvider });
      if (!provider) throw new Error("no source");
      const all = await provider.episodes(best.id, { language: job.config.language ?? settings.language, order: job.config.order });
      const have = own.flatMap((i) => (i.matchJson as MatchResult).episodes);
      const there = new Set(have.map((e) => `${e.season}x${e.episode}`));
      const title = { provider: best.provider, externalId: best.id };
      // What was deleted on purpose is not missed
      const wanted = all.filter((e) => there.has(`${e.season}x${e.episode}`) || !deletedEpisode(gone, title, e));
      const seasons = missingEpisodes(wanted, have, today, best.seasonsAsEntries);
      return { title: best.title, year: best.year, seasons };
    } catch {
      unanswered.push(best.title);
      return undefined;
    }
  });
  const gaps = missing.filter((s): s is Gaps => Boolean(s?.seasons.length));
  const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);
  return {
    root: job.sourcePaths[0]!,
    files: items.length,
    wrong: { total: wrong.length, shown: wrong.slice(0, SHOWN).map((i) => ({ itemId: i.id, from: i.sourcePath, to: i.targetPath! })) },
    unsure: items.length - sure.length,
    duplicates: { total: duplicates.length, shown: duplicates.sort(byTitle).slice(0, SHOWN) },
    missing: { total: gaps.length, shown: gaps.sort(byTitle).slice(0, SHOWN) },
    unanswered,
    noDetails: [
      ...new Set(items.flatMap((i) => (i.matchJson?.detailsFailed && !i.targetPath && i.matchJson.best ? [i.matchJson.best.title] : []))),
    ],
  };
}

const TAKEN = msg("jobs_reason_takenByOtherJob");

/** Skipped is also what has the right name already, was left out by hand or found its target taken: still there. */
const isThere = (i: JobItem) => {
  const parsed = i.parsedJson as Parsed | null;
  return i.state !== "skipped" || !(parsed?.sample || parsed?.extra || i.reasons.includes(TAKEN));
};

/** Plex allows any text as an edition: `{edition-Fan Edit}`. */
const editionOf = (i: JobItem) =>
  (/\{edition-([^}]+)\}/i.exec(i.sourcePath)?.[1] ?? (i.parsedJson as Parsed | null)?.edition)?.toLowerCase();

const pathOf = (i: JobItem) => (i.state === "done" && i.targetPath ? i.targetPath : i.sourcePath);

function isSure(item: JobItem): boolean {
  const match = item.matchJson as MatchResult | null;
  return Boolean(match?.best) && (match!.overridden || item.approved || match!.confidence >= AUTO_APPROVE);
}

/** Aired episodes that are not there, by season. Specials do not count: hardly anyone has them all. */
export function missingEpisodes(all: EpisodeInfo[], have: EpisodeInfo[], today: Date, oneSeason = false): MissingSeason[] {
  const season = (e: EpisodeInfo) => (oneSeason && e.season > 0 ? 1 : e.season);
  const owned = new Set(have.map((e) => `${season(e)}x${e.episode}`));
  const ownedSeasons = new Set(have.map(season));
  const day = today.toISOString().slice(0, 10);
  // A source that knows dates leaves them out for what is only announced
  const dated = all.some((e) => e.airDate);
  const gaps = new Map<number, number[]>();
  for (const e of all) {
    const s = season(e);
    if (s < 1 || owned.has(`${s}x${e.episode}`) || (dated && !(e.airDate && e.airDate <= day))) continue;
    gaps.set(s, [...(gaps.get(s) ?? []), e.episode]);
  }
  return [...gaps]
    .sort(([a], [b]) => a - b)
    .map(([s, episodes]) => ({ season: s, episodes: episodes.sort((a, b) => a - b), whole: !ownedSeasons.has(s) }));
}
