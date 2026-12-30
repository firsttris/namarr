/**
 * The theme song of a film or series moves with it. Like the files of an album it is a companion of one item, marked
 * `album`, and moves only once all videos of its folder are through (`jobs.server.ts`). In doubt it stays: the folder
 * is shared, a video stays behind, the title goes to two places, or a song is there already.
 */
import * as path from "node:path";
import { isInside, type MatchResult, type MediaCandidate, type Parsed } from "@namarr/core";
import {
  allItems,
  allowedRoots,
  type Db,
  getJob,
  type JobItem,
  listWatchFolders,
  operationsOfItem,
  type SeriesProvider,
  updateItem,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { type AlbumDue, performed } from "./job-album.server.ts";
import { holdsOtherTitle, isRootFolder, titleFolderOf } from "./theme.server.ts";
import { themeFiles } from "./theme-files.server.ts";
import { otherVideo, SEASON_DIR } from "./watched-files.server.ts";

type Companion = JobItem["companions"][number];
type Settings = Parameters<typeof allowedRoots>[0];
type Kind = "movie" | "series";

const bestOf = (i: JobItem) => (i.matchJson as MatchResult | null)?.best;
const keyOf = (best: MediaCandidate) => `${best.provider}:${best.kind}:${best.id}`;
const isSample = (i: JobItem) => Boolean((i.parsedJson as Parsed | null)?.sample);
/** Trailers and samples are no videos of the title: they neither hold the song back nor take it along. */
const isMain = (i: JobItem) => !isSample(i) && !isExtra(i.sourcePath);
const seasonFolder = (dir: string) => (SEASON_DIR.test(path.basename(dir)) ? dir : undefined);

/** The folders a theme song may lie in, and where the same folder is for a target of one of its videos. */
function foldersOf(kind: Kind, source: string): { folder: string; at: (target: string) => string | undefined }[] {
  const above = { folder: titleFolderOf(source, kind), at: (target: string) => titleFolderOf(target, kind) };
  const season = kind === "series" ? seasonFolder(path.dirname(source)) : undefined;
  return season ? [above, { folder: season, at: (target) => seasonFolder(path.dirname(target)) }] : [above];
}

/**
 * Of each item that carries one: what goes with its title. `ran`: only where every video is through; before a run, where
 * every one is going to be.
 */
async function movesOfJob(db: Db, jobId: number, settings: Settings, ran = false): Promise<Map<number, Companion[]>> {
  const out = new Map<number, Companion[]>();
  const job = getJob(db, jobId);
  if (!job || job.config.media === "music" || job.config.mode === "rules" || job.config.decided) return out;
  const all = allItems(db, jobId);
  const folders = new Map<string, { group: JobItem[]; at: (target: string) => string | undefined }>();
  for (const item of all) {
    const best = bestOf(item);
    if (!isMain(item) || (best?.kind !== "movie" && best?.kind !== "series")) continue;
    for (const { folder, at } of foldersOf(best.kind, item.sourcePath)) {
      const found = folders.get(folder);
      if (found) found.group.push(item);
      else folders.set(folder, { group: [item], at });
    }
  }
  const roots = [
    ...allowedRoots(settings),
    ...listWatchFolders(db).map((w) => w.path),
    ...Object.values(job.config.targets ?? {}),
    job.config.targetRoot,
  ].filter((r) => r !== undefined);
  const taken = new Set<string>();

  for (const [folder, { group, at }] of folders) {
    const files = await themeFiles(folder);
    const best = bestOf(group[0]!)!;
    if (!files.length || (await isRootFolder(folder, roots))) continue;
    const through = (i: JobItem) =>
      (i.state === "done" || (!ran && i.state === "ready" && !i.excluded && i.conflict !== "duplicate")) && i.targetPath;
    if (!group.every((i) => through(i) && keyOf(bestOf(i)!) === keyOf(best))) continue;
    const targets = new Set(group.map((i) => at(i.targetPath!)));
    const [target] = targets;
    if (targets.size !== 1 || target === undefined || target === folder || (await isRootFolder(target, roots))) continue;
    const members = new Set(group.map((i) => i.id));
    if (
      all.some(
        (i) => !members.has(i.id) && i.targetPath && bestOf(i) && keyOf(bestOf(i)!) !== keyOf(best) && isInside(i.targetPath, target),
      )
    )
      continue;

    // Every video in the folder is one of these: else the song stays where one of them does
    const own = new Set([...group, ...all.filter((i) => !isMain(i))].map((i) => i.sourcePath));
    if (await otherVideo(folder, own).catch(() => true)) continue;
    const title = { provider: best.provider as SeriesProvider, kind: best.kind as Kind, externalId: best.id };
    if (holdsOtherTitle(db, target, title)) continue;
    // A film's folder is its own; one that is not there yet is nobody's
    const arriving = new Set([...own, ...group.map((i) => i.targetPath!)]);
    if (title.kind === "movie" && (await otherVideo(target, arriving).catch((e: NodeJS.ErrnoException) => e.code !== "ENOENT"))) continue;
    // Never onto or beside a song that is there, apart from what this job put there itself
    const placed = new Set(group.flatMap((i) => operationsOfItem(db, i.id).map((o) => o.toPath)));
    if ((await themeFiles(target, { links: true })).some((f) => !placed.has(f))) continue;

    const carrier = [...group].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || a.id - b.id)[0]!;
    const moves = files.flatMap((from) => {
      const to = path.join(target, path.relative(folder, from));
      if (taken.has(to)) return [];
      taken.add(to);
      return [{ from, to, album: true }];
    });
    out.set(carrier.id, [...(out.get(carrier.id) ?? []), ...moves]);
  }
  return out;
}

/**
 * Writes into the items which theme songs go with them and returns the changed ones. `preview`: a run that began
 * meanwhile keeps what was on screen.
 */
export async function planThemes(db: Db, jobId: number, settings: Settings, { preview = false } = {}): Promise<number[]> {
  const job = getJob(db, jobId);
  if (!job || job.config.media === "music") return [];
  const wanted = await movesOfJob(db, jobId, settings);
  return db.transaction(() => {
    if (preview && getJob(db, jobId)?.status === "executing") return [];
    const changed: number[] = [];
    for (const item of allItems(db, jobId)) {
      // Done items keep what they moved; the others get what is right now
      if (item.state === "done") continue;
      const companions = [...item.companions.filter((c) => !c.album), ...performed(db, item), ...(wanted.get(item.id) ?? [])];
      if (JSON.stringify(companions) === JSON.stringify(item.companions)) continue;
      updateItem(db, item.id, { companions });
      changed.push(item.id);
    }
    return changed;
  });
}

/**
 * The theme songs whose videos are all through: what the preview showed and what is still right now. Never replaces a
 * file.
 */
export async function themesDue(db: Db, jobId: number, settings: Settings): Promise<AlbumDue[]> {
  const job = getJob(db, jobId);
  if (!job || job.config.media === "music") return [];
  const items = allItems(db, jobId);
  if (!items.some((i) => i.companions.some((c) => c.album))) return [];
  const now = [...(await movesOfJob(db, jobId, settings, true)).values()].flat();
  const seen = new Set(items.flatMap((i) => performed(db, i).map((m) => m.from)));
  return items.flatMap((carrier) => {
    const moves = carrier.companions.filter((c) => c.album && !seen.has(c.from) && now.some((n) => n.from === c.from && n.to === c.to));
    for (const move of moves) seen.add(move.from);
    return moves.length ? [{ carrier, moves, replaced: false, placed: new Set<string>() }] : [];
  });
}
