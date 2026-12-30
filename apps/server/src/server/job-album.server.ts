import { existsSync } from "node:fs";
import * as path from "node:path";
import {
  type AlbumListing,
  isDiscFolder,
  isInside,
  isPlaylist,
  listAlbumFolder,
  type MatchResult,
  msg,
  type Parsed,
  pathKey,
  realpathOrName,
} from "@namarr/core";
import {
  allItems,
  allowedRoots,
  type Db,
  getJob,
  type Job,
  type JobItem,
  listWatchFolders,
  operationsOfItem,
  updateItem,
} from "@namarr/db";
import { isNote } from "./job-common.server.ts";

// The files next to the tracks of an album (cover, scans, rip files). They are companions of one of its tracks,
// marked `album`, and move only once all of its tracks are through (`jobs.server.ts`). In doubt they stay.
// The theme song of a film or series goes the same way (`job-theme.server.ts`).

type Companion = JobItem["companions"][number];
type Settings = Parameters<typeof allowedRoots>[0];

/** What the disk and the settings say; asked before the items are read, so deciding needs no waiting. */
type Ground = { listings: Map<string, AlbumListing>; roots: Set<string>; key: string };

/** `placed`: the names this job already gave to files of the album, by `pathKey`; none of them is replaced. */
export type AlbumDue = { carrier: JobItem; moves: Companion[]; replaced: boolean; placed: Set<string> };

/** How long a preview goes by what it read of the folders: every change of the format computes one. */
const FRESH_MS = 30_000;
const MAX_JOBS = 10;

/** What previews read of the album folders, per job. A run never goes by it. */
export class AlbumCache {
  private readonly jobs = new Map<number, { key: string; at: number; listings: Ground["listings"] }>();

  get(jobId: number, key: string) {
    const found = this.jobs.get(jobId);
    return found && found.key === key && Date.now() - found.at < FRESH_MS ? found.listings : undefined;
  }

  set(jobId: number, key: string, listings: Ground["listings"]) {
    this.jobs.delete(jobId);
    this.jobs.set(jobId, { key, at: Date.now(), listings });
    if (this.jobs.size > MAX_JOBS) this.jobs.delete(this.jobs.keys().next().value!);
  }

  forget(jobId: number) {
    this.jobs.delete(jobId);
  }
}

const PLAYLIST_NOTE = "jobs_reason_playlistNames";

/** The folder of the album this file is part of; a file named itself or looked up on its own is part of none. */
function folderOfAlbum(item: JobItem): string | undefined {
  const music = (item.parsedJson as Parsed | null)?.music;
  const alone = music?.loose || (item.matchJson as MatchResult | null)?.alone;
  return isNote(item) || alone ? undefined : music?.folder;
}

function albums(items: JobItem[]): Map<string, JobItem[]> {
  const groups = new Map<string, JobItem[]>();
  for (const item of items) {
    const folder = folderOfAlbum(item);
    if (folder === undefined) continue;
    const group = groups.get(folder);
    if (group) group.push(item);
    else groups.set(folder, [item]);
  }
  return groups;
}

async function groundOf(db: Db, job: Job, settings: Settings, cache?: AlbumCache): Promise<Ground> {
  const { targets, targetRoot } = job.config;
  const named = [
    ...allowedRoots(settings),
    ...listWatchFolders(db).map((w) => w.path),
    ...[targets?.music, targetRoot].filter((r) => r !== undefined),
  ];
  const roots = new Set((await Promise.all(named.map((r) => realpathOrName(r)))).concat(named).map((r) => path.resolve(r)));
  const items = allItems(db, job.id);
  const key = JSON.stringify([items.map((i) => i.sourcePath), [...roots]]);
  const cached = cache?.get(job.id, key);
  if (cached) return { listings: cached, roots, key };
  const listings = new Map<string, AlbumListing>();
  // A library or watch folder is no album, however much lies in it
  for (const folder of albums(items).keys()) if (!roots.has(path.resolve(folder))) listings.set(folder, await listAlbumFolder(folder));
  return { listings, roots, key };
}

/**
 * The release this whole album is, and the folder it goes to, or none: it is not all of one folder, or not all of it
 * goes to one place.
 */
function targetOfAlbum(group: JobItem[], others: JobItem[], audio: string[], { roots }: Pick<Ground, "roots">) {
  const match = (i: JobItem) => (i.matchJson as MatchResult | null)?.best;
  const release = match(group[0]!);
  if (release?.kind !== "album") return undefined;
  const through = (i: JobItem) =>
    (i.state === "ready" || i.state === "done") && !i.excluded && i.targetPath && i.conflict !== "duplicate" && match(i)?.id === release.id;
  if (!group.every(through)) return undefined;
  // A single track in a folder says nothing about the pictures there, unless it is all the release has
  if (group.length < 2 && (release.tracks?.length ?? release.trackCount) !== 1) return undefined;
  const sources = new Set(group.map((i) => path.resolve(i.sourcePath)));
  if (audio.some((f) => !sources.has(path.resolve(f)))) return undefined;

  // The folders of the tracks, and above disc folders the one of the album
  const above = new Set(
    group.map((i) => {
      const dir = path.dirname(i.targetPath!);
      return isDiscFolder(path.basename(dir)) ? path.dirname(dir) : dir;
    }),
  );
  const [target] = above;
  if (above.size !== 1 || target === undefined || roots.has(path.resolve(target))) return undefined;
  if (others.some((i) => i.targetPath && isInside(i.targetPath, target))) return undefined;
  return { release, target };
}

/** Where the files of this album go. */
function movesOfAlbum(folder: string, group: JobItem[], others: JobItem[], ground: Ground): Companion[] {
  const listing = ground.listings.get(folder);
  if (!listing || listing.blocked || !listing.extras.length) return [];
  const target = targetOfAlbum(group, others, listing.audio, ground)?.target;
  if (target === undefined) return [];

  return listing.extras.flatMap((extra) => {
    let base = target;
    if (extra.disc !== undefined) {
      const dir = path.join(folder, extra.disc);
      const discs = new Set(group.filter((i) => path.dirname(i.sourcePath) === dir).map((i) => path.dirname(i.targetPath!)));
      if (discs.size > 1) return [];
      base = [...discs][0] ?? path.join(target, extra.disc);
    }
    const to = path.join(base, extra.relative);
    return to === extra.path ? [] : [{ from: extra.path, to, album: true }];
  });
}

/**
 * The albums a run would complete, of which nothing is done yet: what may be said before a run, with no request made.
 */
export async function albumsComing(db: Db, jobId: number, settings: Settings, cache: AlbumCache) {
  const job = getJob(db, jobId);
  if (job?.config.media !== "music" || job.config.decided) return [];
  const ground = await groundOf(db, job, settings, cache);
  cache.set(jobId, ground.key, ground.listings);
  const all = allItems(db, jobId);
  return [...albums(all)].flatMap(([folder, group]) => {
    const listing = ground.listings.get(folder);
    if (!listing || listing.blocked || !group.some((i) => i.state === "ready")) return [];
    const members = new Set(group.map((i) => i.id));
    const found = targetOfAlbum(
      group,
      all.filter((i) => !members.has(i.id)),
      listing.audio,
      ground,
    );
    return found ? [{ ...found, folder, group }] : [];
  });
}

/**
 * The albums that are complete at their target after a run, of which one of these items is a track. `carrier`: the
 * track that what is made for the whole album is noted with.
 */
export async function albumsPlaced(db: Db, jobId: number, settings: Settings, ids: ReadonlySet<number>) {
  const job = getJob(db, jobId);
  if (job?.config.media !== "music" || job.config.decided) return [];
  const ground = await groundOf(db, job, settings);
  const all = allItems(db, jobId);
  return [...albums(all)].flatMap(([folder, group]) => {
    if (!group.some((i) => ids.has(i.id)) || !group.every((i) => i.state === "done")) return [];
    const members = new Set(group.map((i) => i.id));
    const listing = ground.listings.get(folder);
    // A folder that is gone by now was taken whole; one that is left says whether a track stayed
    const gone = listing?.blocked && !listing.audio.length && !existsSync(folder);
    if (!listing || (listing.blocked && !gone)) return [];
    const found = targetOfAlbum(
      group,
      all.filter((i) => !members.has(i.id)),
      listing.audio.filter((f) => !group.some((i) => i.targetPath && path.resolve(i.targetPath) === path.resolve(f))),
      ground,
    );
    if (!found) return [];
    const carrier = [...group].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath, "en"))[0]!;
    return [{ ...found, folder, carrier }];
  });
}

/** The companions of the tracks themselves: a lyrics or info file named like a track is not the album's. */
const ownOf = (items: JobItem[]) => new Set(items.flatMap((i) => i.companions.filter((c) => !c.album).map((c) => c.from)));

function plan(folder: string, group: JobItem[], all: JobItem[], ground: Ground): Companion[] {
  const members = new Set(group.map((i) => i.id));
  const own = ownOf(group);
  return movesOfAlbum(
    folder,
    group,
    all.filter((i) => !members.has(i.id)),
    ground,
  ).filter((m) => !own.has(m.from));
}

/** Those of the album's files an item carries that are moved already. */
export function performed(db: Db, item: JobItem): Companion[] {
  const listed = item.companions.filter((c) => c.album);
  if (!listed.length) return [];
  const done = new Set(operationsOfItem(db, item.id).map((o) => o.fromPath));
  return listed.filter((c) => done.has(c.from));
}

/** Playlists name the tracks: whether those are called or placed differently afterwards. */
function playlistNote(folder: string, group: JobItem[], moves: Companion[]): string | undefined {
  const lists = moves.filter((m) => isPlaylist(m.from));
  if (!lists.length) return undefined;
  const target = path.dirname(lists[0]!.to);
  const changed = group.some((i) => path.relative(folder, i.sourcePath) !== path.relative(target, i.targetPath!));
  return changed ? msg("jobs_reason_playlistNames", { files: lists.map((m) => path.relative(folder, m.from)).join(", ") }) : undefined;
}

/**
 * Writes into the items which files of their albums go with them: the first track still to run carries them. Returns
 * the changed items. `preview`: it may go by folders read shortly before, and a run that began meanwhile keeps what
 * was on screen.
 */
export async function planAlbums(
  db: Db,
  jobId: number,
  settings: Settings,
  { cache, preview = false }: { cache: AlbumCache; preview?: boolean },
): Promise<number[]> {
  const job = getJob(db, jobId);
  if (job?.config.media !== "music" || job.config.decided) return [];
  const ground = await groundOf(db, job, settings, preview ? cache : undefined);
  // Also after a run: the folders are as it left them
  if (!preview || !cache.get(jobId, ground.key)) cache.set(jobId, ground.key, ground.listings);
  return db.transaction(() => {
    if (preview && getJob(db, jobId)?.status === "executing") return [];
    const all = allItems(db, jobId);
    const wanted = new Map<number, { moves: Companion[]; note?: string }>();
    for (const [folder, group] of albums(all)) {
      const carrier = group.filter((i) => i.state === "ready").sort((a, b) => a.sourcePath.localeCompare(b.sourcePath, "en"))[0];
      if (!carrier) continue;
      const moves = plan(folder, group, all, ground);
      wanted.set(carrier.id, { moves, note: playlistNote(folder, group, moves) });
    }
    const changed: number[] = [];
    for (const item of all) {
      const moved = performed(db, item);
      const next = wanted.get(item.id);
      const companions = [...item.companions.filter((c) => !c.album), ...moved, ...(next?.moves ?? [])];
      const had = item.reasons.find((r) => r.includes(`"${PLAYLIST_NOTE}"`));
      const note = next?.note ?? (moved.some((m) => isPlaylist(m.from)) ? had : undefined);
      const reasons = [...item.reasons.filter((r) => r !== had), ...(note ? [note] : [])];
      if (JSON.stringify([companions, reasons]) === JSON.stringify([item.companions, item.reasons])) continue;
      updateItem(db, item.id, { companions, reasons });
      changed.push(item.id);
    }
    return changed;
  });
}

/**
 * The albums among these items whose tracks are all through, with what of their files still is to move: what the
 * preview showed and what is still right now, with the folder as it is after the run.
 */
export async function albumsDue(db: Db, jobId: number, settings: Settings, ids: ReadonlySet<number>): Promise<AlbumDue[]> {
  const job = getJob(db, jobId);
  if (job?.config.media !== "music" || job.config.decided) return [];
  if (!allItems(db, jobId).some((i) => i.companions.some((c) => c.album))) return [];
  const ground = await groundOf(db, job, settings);
  const all = allItems(db, jobId);
  return [...albums(all)].flatMap(([folder, group]) => {
    if (!group.some((i) => ids.has(i.id)) || !group.every((i) => i.state === "done")) return [];
    const now = plan(folder, group, all, ground);
    const done = group.flatMap((i) => operationsOfItem(db, i.id));
    const replaced = done.some((o) => o.backupPath);
    const extras = new Set(group.flatMap((i) => i.companions.filter((c) => c.album).map((c) => c.from)));
    const placed = new Set(done.filter((o) => extras.has(o.fromPath)).map((o) => pathKey(o.toPath)));
    return group.flatMap((carrier) => {
      const moved = new Set(performed(db, carrier).map((m) => m.from));
      const moves = carrier.companions.filter((c) => c.album && !moved.has(c.from) && now.some((n) => n.from === c.from && n.to === c.to));
      return moves.length ? [{ carrier, moves, replaced, placed }] : [];
    });
  });
}
