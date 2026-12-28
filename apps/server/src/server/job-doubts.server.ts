import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  APPROVED,
  ASSUMED,
  EPISODE_NOT_FOUND,
  type FileDoubt,
  mapLimit,
  msg,
  onDisk,
  type Parsed,
  type PreviewItem,
  packedIn,
  runningTimeCandidates,
  type SeasonDoubt,
  type SeasonFile,
  seasonDoubts,
} from "@namarr/core";
import { allItems, type Db, getLibraryFileByPath, type Job, type JobItem, updateItem } from "@namarr/db";
import type { JobServiceDeps, StoredMatch } from "./job-common.server.ts";

// Seasons whose numbers look doubtful wait for the user: what is judged, what is read for it, and what is said.

/** Files read at once, like for ffprobe elsewhere. */
const TOGETHER = 4;

export type SeasonItem = { item: JobItem; parsed: Parsed; match: StoredMatch & { best: NonNullable<StoredMatch["best"]> } };
export type Season = { season: number; items: SeasonItem[] };

/** A numbering namarr proposed: it waits for the user like every doubt, whatever the threshold. */
export const NUMBERED = msg("jobs_doubt_numbered");

/** Renamed by rules alone, or decided by hand in the check of the content: nothing to doubt. */
export const judged = (job: Pick<Job, "config">) => job.config.mode !== "rules" && job.config.media !== "music" && !job.config.decided;

/** The files of the job by series and season; specials, extras and what is left out are no part of it. */
export function seasonsOf(items: JobItem[]): Season[] {
  const seasons = new Map<string, Season>();
  for (const item of items) {
    const parsed = item.parsedJson;
    const match = item.matchJson as StoredMatch | null;
    const best = match?.best;
    if (!parsed || !best || best.kind !== "series" || item.excluded || item.state === "skipped") continue;
    if (parsed.sample || parsed.extra) continue;
    const season = match.episodes[0]?.season ?? parsed.season;
    if (season === undefined || season < 1) continue;
    const key = `${best.provider}:${best.id}:${season}`;
    let found = seasons.get(key);
    if (!found) {
      found = { season, items: [] };
      seasons.set(key, found);
    }
    found.items.push({ item, parsed, match: { ...match, best } });
  }
  return [...seasons.values()];
}

/** Seconds the episodes of a file run according to the source; unset where it does not say for each, or cuts differ. */
function expectedOf({ parsed, match }: SeasonItem): number | undefined {
  const { episodes } = match;
  // An extended cut is as long as it is
  if (parsed.edition || !episodes.length || episodes.length < parsed.episodes.length) return undefined;
  if (!episodes.every((e) => e.runtime)) return undefined;
  return episodes.reduce((sum, e) => sum + e.runtime! * 60, 0);
}

function seasonFile(entry: SeasonItem): SeasonFile {
  const { item, parsed, match } = entry;
  const numbers = match.episodes.length ? match.episodes.map((e) => e.episode) : parsed.episodes;
  return {
    name: path.basename(item.sourcePath),
    group: parsed.release.group,
    numbers: numbers.join(),
    count: Math.max(1, numbers.length),
    part: parsed.part,
    duration: parsed.duration,
    expected: expectedOf(entry),
    unlisted: match.reasons.includes(EPISODE_NOT_FOUND),
    otherTitle: match.otherTitle,
  };
}

/** After this long an unreadable file is worth another try: a drive may be back. */
const RETRY_MS = 5 * 60_000;

/** A read that took this long and said nothing ran into a drive that does not answer (ffprobe gives up after 30 s). */
const HANG_MS = 20_000;
/** So many of those in a row, and no more files are tried this time. */
const MAX_HANGS = 3;

/** When a file could not be read; `stalled`: because its drive did not answer, not because of the file. */
export type Unread = { at: number; stalled: boolean };

/** What the library read from exactly this file: same path, size and time stamp. */
async function knownDuration(db: Db, file: string): Promise<number | undefined> {
  const media = getLibraryFileByPath(db, file)?.media;
  if (!media?.duration) return undefined;
  const now = await fs.stat(onDisk(file)).catch(() => undefined);
  return now && now.size === media.size && Math.round(now.mtimeMs) === media.mtime ? media.duration : undefined;
}

/**
 * Reads the running times that can decide something and keeps them with the files (`parsed.duration`), so that the next
 * preview reads nothing. A file in an archive, or without ffprobe, stays unknown.
 */
export async function measureRunningTimes(
  deps: Pick<JobServiceDeps, "db" | "probe">,
  items: JobItem[],
  options: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    /** What could not be read, by item: it is not read again at every change of the preview. */
    failed?: Map<number, Unread>;
  } = {},
): Promise<void> {
  const { probe, db } = deps;
  if (!probe) return;
  const changed = new Set<JobItem>();
  const seasons = seasonsOf(items);
  const total = seasons.reduce((sum, s) => sum + s.items.length, 0);
  let done = 0;
  const failed = options.failed ?? new Map<number, Unread>();
  const justFailed = (id: number) => Date.now() - (failed.get(id)?.at ?? Number.NEGATIVE_INFINITY) < RETRY_MS;
  // A drive that hangs answers none of them, each only after half a minute. A damaged file answers at once
  let hangs = 0;
  for (const { items: entries } of seasons) {
    // Twice: a long file among the first ones has the whole season read
    for (let round = 0; round < 2; round++) {
      const files = entries.map((e) => ({ size: e.item.size, ...seasonFile(e) }));
      const todo = runningTimeCandidates(files)
        .map((i) => entries[i]!)
        // A file that is still in its archive has nothing to read
        .filter((e) => !e.parsed.duration && !justFailed(e.item.id) && !packedIn(e.item.sourcePath));
      if (!todo.length || options.signal?.aborted) break;
      await mapLimit(todo, TOGETHER, async ({ item, parsed }) => {
        if (options.signal?.aborted) return;
        const file = item.state === "done" && item.targetPath ? item.targetPath : item.sourcePath;
        // A file of the library was looked into already: every check of it would read the same again
        let duration = await knownDuration(db, file);
        if (!duration) {
          // Given up on the drive: what is left unread waits for the user, never passes as fine
          if (hangs >= MAX_HANGS) return void failed.set(item.id, { at: Date.now(), stalled: true });
          const asked = Date.now();
          const info = await probe(onDisk(file)).catch(() => undefined);
          const stalled = !info && Date.now() - asked >= HANG_MS;
          if (info) hangs = 0;
          else if (stalled) hangs++;
          if (stalled) failed.set(item.id, { at: Date.now(), stalled });
          duration = info?.duration;
        }
        if (duration && duration > 0) {
          parsed.duration = duration;
          failed.delete(item.id);
          changed.add(item);
        } else if (!failed.get(item.id)?.stalled) failed.set(item.id, { at: Date.now(), stalled: false });
        options.onProgress?.(Math.min(++done, total), total);
      });
    }
  }
  if (!changed.size) return;
  db.transaction(() => {
    for (const item of changed) updateItem(db, item.id, { parsedJson: item.parsedJson });
  });
}

/** How many episodes each file holds when all of the season are that long and the source's list is used up exactly. */
function timesEach(season: Season, doubts: (FileDoubt | undefined)[]): number | undefined {
  const [first] = doubts;
  const times = first?.cause === "long" ? first.times : undefined;
  if (!times || !doubts.every((d) => d?.cause === "long" && d.times === times)) return undefined;
  const whole = season.items.every((e) => e.item.state !== "done" && e.parsed.episodes.length === 1 && e.parsed.part === undefined);
  return whole && season.items[0]!.match.seasonSize === times * season.items.length ? times : undefined;
}

/** By their order only where the numbers say one: two versions of an episode, or a gap, would shift all that follow. */
function counted(season: Season): boolean {
  const numbers = season.items.map((e) => e.parsed.episodes[0]!).sort((a, b) => a - b);
  return numbers.every((n, i) => n === i + 1);
}

/** How many episodes per file to number the season in order with; unset: not to be offered. */
export function inOrder(season: Season, doubts: (FileDoubt | undefined)[]): number | undefined {
  const times = timesEach(season, doubts);
  return times && counted(season) ? times : undefined;
}

function seasonReason(season: Season, { cause, n, total, times = 2 }: SeasonDoubt, files: (FileDoubt | undefined)[]): string {
  const fits = cause === "long" && timesEach(season, files);
  if (fits && counted(season)) return msg("jobs_doubt_seasonFits", { n, total, times: fits, episodes: season.items[0]!.match.seasonSize! });
  if (fits) return msg("jobs_doubt_seasonUncounted", { n, total, times: fits });
  if (cause === "long") return msg("jobs_doubt_seasonLong", { n, total, times });
  if (cause === "titles") return msg("jobs_doubt_seasonTitles", { n, total });
  if (cause === "numbers") return msg("jobs_doubt_seasonNumbers", { n, total });
  return msg("jobs_doubt_seasonParts", { n, total });
}

function fileReason(doubt: FileDoubt): string {
  if (doubt.cause === "long") return msg("jobs_doubt_long", { times: doubt.times });
  if (doubt.cause === "titles") return msg("jobs_doubt_title");
  return doubt.cause === "parts" ? msg("jobs_doubt_parts") : msg("jobs_doubt_names");
}

/**
 * Holds what is doubtful: a file alone, or all of its season with one reason. `previews` belong to `open`; `all` are
 * every file of the job, so that what already ran still counts. A confirmation holds for exactly the reason and target
 * that were on screen. Returns the files whose earlier approval meant something else.
 */
export function markDoubts(
  job: Pick<Job, "config">,
  previews: PreviewItem[],
  open: JobItem[],
  all: JobItem[],
  unread: Map<number, Unread> = new Map(),
): Set<number> {
  const outdated = new Set<number>();
  if (!judged(job)) return outdated;
  const at = new Map(open.map((item, i) => [item.id, previews[i]!]));
  for (const season of seasonsOf(all)) {
    const { files, season: whole } = seasonDoubts(season.items.map(seasonFile), season.items[0]!.match.seasonSize);
    // Nobody could say how long they run because the drive did not answer: that is not "fine"
    const stalled = season.items.some((e) => !e.parsed.duration && unread.get(e.item.id)?.stalled);
    const shared = whole ? seasonReason(season, whole, files) : stalled ? msg("jobs_doubt_unread") : undefined;
    season.items.forEach(({ item, match }, i) => {
      const preview = at.get(item.id);
      const own = files[i];
      const reason = shared ?? (own ? fileReason(own) : match.reasons.includes(NUMBERED) ? NUMBERED : undefined);
      // A name typed by hand is what the user wants; so is what they picked in a comparison
      if (!preview || !reason || preview.state === "skipped" || item.overrideTarget || (job.config.wish && item.approved)) return;
      preview.reasons = [reason, ...preview.reasons.filter((r) => r !== reason)];
      // The title may be sure, what the file is called is not
      preview.confidence = Math.min(preview.confidence, ASSUMED);
      if (item.approved && item.reasons.includes(reason) && item.targetPath === preview.target) return;
      preview.state = "needs_review";
      preview.reasons = preview.reasons.filter((r) => r !== APPROVED);
      if (item.approved) outdated.add(item.id);
    });
  }
  return outdated;
}

/** The season of one file of the job, with its doubts; for numbering it in order. */
export function seasonAround(db: Db, jobId: number, itemId: number) {
  const season = seasonsOf(allItems(db, jobId)).find((s) => s.items.some((e) => e.item.id === itemId));
  if (!season) return undefined;
  const { files } = seasonDoubts(season.items.map(seasonFile), season.items[0]!.match.seasonSize);
  return { ...season, times: inOrder(season, files) };
}
