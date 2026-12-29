import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type MatchResult, msg, type OperationRecord, recoverDownload, recoverReplace, saveDownload } from "@namarr/core";
import { planTags, readTags, restoreTags, type TagChange, TagError, type TagErrorCode, type TagValues, writeTags } from "@namarr/core/tags";
import {
  allItems,
  type Db,
  getItem,
  insertOperation,
  type Job,
  type JobItem,
  listOperations,
  liveOperations,
  markUndone,
  type Operation,
  operationsOfItem,
  operationsTo,
  setOperation,
  setTagStep,
  type TagStep,
  tagSteps,
  updateItem,
} from "@namarr/db";
import type { CoverArtProvider } from "@namarr/providers";
import { AlbumCache, albumsComing, albumsPlaced } from "./job-album.server.ts";
import { JobError, type JobServiceDeps } from "./job-common.server.ts";

// The tags of music files and the covers of albums: written after the files are at their place, each on its own.

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A picture of the album that is there already: no other is fetched. */
export const PICTURE = /^(cover|folder|front)\.(jpe?g|png|webp|gif|bmp|tiff?)$/i;

export const wantsTags = (job: Job) => job.config.media === "music" && Boolean(job.config.tags);

/**
 * What the matched release says of this track; a value it has none for stays as the file has it. Only for a track of
 * the release, never for an extra one.
 */
export function tagChangeFor(item: Pick<JobItem, "matchJson">, current: TagValues): TagChange | undefined {
  const match = item.matchJson as MatchResult | null;
  const best = match?.best;
  const track = match?.track;
  if (best?.kind !== "album" || !track || match.extraTrack) return undefined;
  const id = (value: string | undefined) => (value && MBID.test(value) ? value : undefined);
  const ids = (values: string[] | undefined) => (values?.length && values.every((v) => MBID.test(v)) ? values : undefined);
  const onDisc = best.tracks?.filter((t) => t.disc === track.disc).length;
  const date = best.date ?? (best.year ? String(best.year) : undefined);
  const artist = track.artist ?? best.artist;
  const several = (best.discCount ?? 1) > 1;
  const change: TagChange = {
    artist: artist ? [artist] : undefined,
    albumArtist: best.artist ? [best.artist] : undefined,
    album: best.title || undefined,
    title: track.title || undefined,
    track: track.position > 0 ? track.position : undefined,
    trackTotal: onDisc || undefined,
    disc: several ? track.disc : undefined,
    discTotal: several ? best.discCount : undefined,
    // A year alone does not replace the day the file knows
    date: date && !current.date?.startsWith(date) ? date : undefined,
    recordingId: id(track.recordingId),
    releaseTrackId: id(track.trackId),
    releaseId: best.provider === "musicbrainz" ? id(best.id) : undefined,
    releaseGroupId: id(best.releaseGroupId),
    artistIds: ids(track.artistIds ?? best.artistIds),
    albumArtistIds: ids(best.artistIds),
  };
  return Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
}

/** What the opened file of the rename page shows: the tags a run would change, or why it would write none. */
export async function tagPreview(db: Db, jobId: number, itemId: number) {
  const item = getItem(db, itemId);
  if (item?.jobId !== jobId) throw new JobError(msg("jobs_error_fileNotFound"));
  try {
    return { ...(await previewTags(item, item.sourcePath)), problem: undefined };
  } catch (e) {
    return { current: {}, diff: [], problem: tagProblem(e) };
  }
}

const comingCache = new AlbumCache();

/** The files a run would fetch a cover next to: the first track of each whole album that has none. */
export async function coversDue(db: Db, jobId: number, settings: Parameters<typeof albumsPlaced>[2]) {
  const due: number[] = [];
  for (const { release, target, folder, group } of await albumsComing(db, jobId, settings, comingCache)) {
    const comes = group.some((i) => i.companions.some((c) => c.album && c.to && PICTURE.test(path.basename(c.to))));
    if (!release.ids?.musicbrainz || comes || (await hasPicture(target)) || (await hasPicture(folder))) continue;
    due.push(...group.map((i) => i.id));
  }
  return due;
}

/** What a run did besides the tracks, as far as it is not undone: for the line under "moved". */
export function runExtras(db: Db, jobId: number) {
  const done = listOperations(db, { jobId, limit: 100_000 });
  const moved = new Set(done.map((o) => o.fromPath));
  const items = allItems(db, jobId);
  const tracks = new Set(items.map((i) => i.sourcePath));
  return {
    // Songs that got another place or name; one that only got tags did not move
    moved: new Set(done.filter((o) => ["move", "copy", "rename"].includes(o.action) && tracks.has(o.fromPath)).map((o) => o.fromPath)).size,
    tagged: new Set(done.filter((o) => o.action === "tags").map((o) => o.toPath)).size,
    cover: done.some((o) => o.action === "cover"),
    along: items.flatMap((i) => i.companions.filter((c) => c.album && moved.has(c.from)).map((c) => path.basename(c.from))),
  };
}

/** Old and new of each tag, as a run would write them; nothing is written. */
export async function previewTags(item: JobItem, file: string) {
  const current = (await readTags(file)).tags;
  const change = tagChangeFor(item, current);
  return { current, diff: change ? (await planTags(file, change)).diff : [] };
}

const PROBLEMS: Record<TagErrorCode, () => string> = {
  unsupported: () => msg("tags_error_unsupported"),
  unreadable: () => msg("tags_error_unreadable"),
  "not-a-file": () => msg("tags_error_notAFile"),
  value: () => msg("tags_error_value"),
  changed: () => msg("tags_error_changed"),
  verify: () => msg("tags_error_verify"),
};

/** Why a file got no new tags, as the user reads it. */
export const tagProblem = (e: unknown) =>
  e instanceof TagError ? PROBLEMS[e.code]() : msg("tags_error_failed", { why: (e as Error).message });

const insert = (db: Db, jobId: number | null, itemId: number | null, r: OperationRecord, extra: Partial<Operation> = {}) =>
  insertOperation(db, {
    jobId,
    jobItemId: itemId,
    action: r.action,
    fromPath: r.from,
    toPath: r.to,
    size: r.size,
    inode: r.inode,
    mtime: r.mtime === undefined ? null : Math.floor(r.mtime),
    backupPath: r.backup ?? null,
    createdDirs: r.createdDirs,
    digest: r.digest ?? null,
    executedAt: new Date(),
    ...extra,
  });

/** The history of new tags: how to get the old ones back with the backup, and without it. */
type Swap = Extract<TagStep, { replace: unknown }>;
const tagged = (step: Swap) => ({
  tags: { undo: step.undo!, inode: step.inode },
  removed: { audio: 0, subtitles: 0, size: step.undo!.before.size },
});

/** Writes the tags of the track at `file`. Returns why not; a rename that went before stays either way. */
export async function writeItemTags(deps: JobServiceDeps, jobId: number, itemId: number, file: string): Promise<string | undefined> {
  const { db } = deps;
  const item = getItem(db, itemId)!;
  // A run that was stopped here before
  if (operationsOfItem(db, itemId).some((o) => o.action === "tags" && o.toPath === file)) return;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return PROBLEMS["not-a-file"]();
    const change = tagChangeFor(item, (await readTags(file)).tags);
    if (!change) return;
    let step: Swap | undefined;
    const result = await (deps.writeTags ?? writeTags)(file, change, {
      onStep: (replace, undo) => {
        step = { kind: "tags", jobId, itemId, file, replace, undo, inode: stat.ino };
        setTagStep(db, file, step);
      },
    });
    if (result.status === "written")
      db.transaction(() => {
        insert(db, jobId, itemId, result.record, tagged(step!));
        setTagStep(db, file, undefined);
      });
  } catch (e) {
    // It may have failed after the swap
    await recoverTags(deps);
    return tagProblem(e);
  }
}

/** Fetches a cover for each of these albums that has none, once per release. */
export async function loadCovers(
  deps: JobServiceDeps,
  job: Job,
  ids: ReadonlySet<number>,
  settings: Parameters<typeof albumsPlaced>[2],
  signal: AbortSignal,
) {
  const { db, bus, coverArt } = deps;
  if (!coverArt || !job.config.cover || job.config.media !== "music") return;
  const fetched = new Map<string, Promise<Awaited<ReturnType<CoverArtProvider["front"]>>>>();
  for (const { release, target, folder, carrier } of await albumsPlaced(db, job.id, settings, ids)) {
    if (signal.aborted) return;
    const releaseId = release.ids?.musicbrainz;
    if (!releaseId || (await hasPicture(target)) || (await hasPicture(folder))) continue;
    const note = (reason: string) => {
      const item = getItem(db, carrier.id)!;
      if (!item.reasons.includes(reason)) updateItem(db, item.id, { reasons: [...item.reasons, reason] });
      bus.emit({ type: "item.updated", jobId: job.id, itemIds: [item.id] });
    };
    try {
      const wanted = fetched.get(releaseId) ?? coverArt.front(releaseId);
      fetched.set(releaseId, wanted);
      const cover = await wanted;
      if (!cover) {
        note(msg("jobs_reason_noCover"));
        continue;
      }
      const to = path.join(target, cover.type === "image/png" ? "cover.png" : "cover.jpg");
      const from = `https://coverartarchive.org/release/${releaseId}`;
      const result = await saveDownload(from, to, cover.bytes, (download) =>
        setTagStep(db, to, { kind: "cover", jobId: job.id, itemId: carrier.id, file: to, download }),
      );
      db.transaction(() => {
        if (result.status === "done") insert(db, job.id, carrier.id, { ...result.record, action: "cover" });
        setTagStep(db, to, undefined);
      });
      if (result.status === "failed") note(msg("jobs_reason_coverFailed"));
    } catch {
      note(msg("jobs_reason_coverFailed"));
    }
  }
}

async function hasPicture(dir: string) {
  return (await fs.readdir(dir).catch(() => [] as string[])).some((name) => PICTURE.test(name));
}

/** After a stop inside a swap of tags or the saving of a cover: the history gets what was finished. */
export async function recoverTags({ db, log }: Pick<JobServiceDeps, "db" | "log">) {
  for (const step of tagSteps(db)) {
    try {
      const known = (action: string) =>
        listOperations(db, { jobId: step.jobId ?? undefined, limit: 100_000 }).some((o) => o.action === action && o.toPath === step.file);
      if (step.kind === "cover") {
        const record = await recoverDownload(step.download);
        if (record && !known("cover")) insert(db, step.jobId, step.itemId, { ...record, action: "cover" });
      } else {
        const { done, record } = await recoverReplace(step.replace);
        // The drive is away: asked again later
        if (!done && !record) continue;
        if (record && step.kind === "tags" && !known("tags"))
          insert(db, step.jobId, step.itemId, { ...record, action: "tags" }, tagged(step));
        if (record && step.kind === "restore") await restored(db, step.operationId!, record);
      }
      setTagStep(db, step.file, undefined);
    } catch (err) {
      log.error({ err }, "A write of tags could not be tidied up");
    }
  }
}

/**
 * The old tags are back without the backup: the file is another one to the disk, though with the same content. What
 * the history knows of it is corrected, so that the move before it can still be undone. The tagged version goes.
 */
async function restored(db: Db, operationId: number, record: OperationRecord) {
  const [op] = liveOperations(db, [operationId]);
  if (!op?.tags) return;
  db.transaction(() => {
    // Of any job: one moved the file there, a later one found it in place and wrote its tags
    for (const earlier of operationsTo(db, op.toPath))
      if (earlier.id < op.id && earlier.inode === op.tags!.inode)
        setOperation(db, earlier.id, { inode: record.inode, mtime: record.mtime === undefined ? null : Math.floor(record.mtime) });
    markUndone(db, [operationId]);
  });
  if (record.backup) await fs.rm(record.backup, { force: true });
}

/**
 * Takes new tags back after the trash was emptied, from what the history keeps of the old ones. Returns why not: a
 * file that was changed since stays as it is.
 */
export async function restoreFromHistory(
  deps: Pick<JobServiceDeps, "db" | "log" | "restoreTags">,
  op: Operation,
): Promise<string | undefined> {
  const { db } = deps;
  if (!op.tags) return msg("fileops_undo_noBackup");
  try {
    const { record } = await (deps.restoreTags ?? restoreTags)(op.toPath, op.tags.undo, {
      onStep: (replace) =>
        setTagStep(db, op.toPath, {
          kind: "restore",
          jobId: op.jobId,
          itemId: op.jobItemId,
          file: op.toPath,
          replace,
          inode: op.inode,
          operationId: op.id,
        }),
    });
    await restored(db, op.id, record);
    setTagStep(db, op.toPath, undefined);
  } catch (e) {
    await recoverTags(deps);
    if (e instanceof TagError && e.code === "changed") return msg("fileops_undo_targetChanged");
    return tagProblem(e);
  }
}
