import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  AUDIO_EXTENSIONS,
  exists,
  type MatchResult,
  type MetadataProvider,
  msg,
  onDisk,
  pacer,
  parse,
  resolveInRoots,
  SIDECAR_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "@namarr/core";
import { allItems, allowedRoots, type Db, getItem, getJob, getSettings, listOperations, type SeriesProvider } from "@namarr/db";
import { companionName } from "~/lib/rename-view";
import { runFingerprint, runsOf } from "~/lib/run-fingerprint";
import { JOB_NOT_FOUND, JobError, NO_PROVIDER } from "./job-common.server.ts";

// What the rename page asks besides the jobs: what there is to choose, what stays behind, what a run would replace.

/** More files below one entry are not counted: a whole library ticked by mistake must not hold up the list. */
const COUNT_MAX = 2000;
const NAMES = 7;
const ARCHIVES = ["rar", "zip", "7z"];

export type SourceEntry = {
  name: string;
  path: string;
  dir: boolean;
  video: number;
  audio: number;
  /** Neither video nor music, nor what belongs to one (subtitles, NFO). */
  other: number;
  archive: number;
  /** There are more files than were counted. */
  more: boolean;
  size: number;
  mtime: number;
  /** Belongs to a video or album beside it (subtitle, NFO, artwork): not shown, goes along. */
  companion: boolean;
  /** The title the name says, for videos. */
  title?: string;
  year?: number;
  season?: number;
};

const ext = (p: string) => path.extname(p).slice(1).toLowerCase();
const IMAGES = ["jpg", "jpeg", "png"];
/** Pictures a media server keeps beside a film. Any other picture is a photo. */
const ARTWORK = /^(poster|fanart|banner|folder|cover|thumb|logo|backdrop|clearart|disc|season\d+)\b/i;
const stem = (p: string) => path.basename(p, path.extname(p)).toLowerCase();

/** Artwork of a video or album beside it: by its name, not by being a picture. */
const isArtwork = (file: string, videos: string[]) =>
  IMAGES.includes(ext(file)) &&
  (ARTWORK.test(stem(file)) || videos.some((v) => path.dirname(v) === path.dirname(file) && stem(file).startsWith(stem(v))));

const hidden = (name: string) => name.startsWith(".") || name === "@eaDir";

async function* walk(dir: string): AsyncGenerator<string> {
  const entries: Dirent[] = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (hidden(e.name)) continue;
    const file = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(file);
    else yield file;
  }
}

const isMedia = (file: string) => VIDEO_EXTENSIONS.includes(ext(file)) || AUDIO_EXTENSIONS.includes(ext(file));
/** A subtitle, NFO or artwork goes with a video or album in its folder; without one it is a file like any other. */
const belongs = (file: string, media: string[]) =>
  media.some((m) => path.dirname(m) === path.dirname(file)) &&
  (kindOf(file) === "sidecar" ||
    isArtwork(
      file,
      media.filter((m) => kindOf(m) === "video"),
    ));

/** Which of the counts a file goes into. */
function kindOf(file: string): "video" | "audio" | "other" | "archive" | "sidecar" {
  const e = ext(file);
  if (VIDEO_EXTENSIONS.includes(e)) return "video";
  if (AUDIO_EXTENSIONS.includes(e)) return "audio";
  if (ARCHIVES.includes(e) || /^r\d\d$/.test(e)) return "archive";
  return SIDECAR_EXTENSIONS.includes(e) && !IMAGES.includes(e) ? "sidecar" : "other";
}

async function entryOf(file: string, name: string, dir: boolean, companion: boolean): Promise<SourceEntry | undefined> {
  const st = await fs.stat(file).catch(() => undefined);
  if (!st) return undefined;
  const entry: SourceEntry = {
    name,
    path: file,
    dir,
    video: 0,
    audio: 0,
    other: 0,
    archive: 0,
    more: false,
    size: 0,
    mtime: st.mtimeMs,
    companion,
  };
  const count = (f: string) => {
    const kind = kindOf(f);
    entry[kind === "sidecar" ? "other" : kind]++;
  };
  if (!dir) {
    if (!companion) count(file);
    entry.size = st.size;
  } else {
    const breathe = pacer();
    const found: string[] = [];
    for await (const f of walk(file)) {
      if (found.length === COUNT_MAX) {
        entry.more = true;
        break;
      }
      found.push(f);
      await breathe();
    }
    const media = found.filter(isMedia);
    for (const f of found) {
      if (!belongs(f, media)) count(f);
      entry.size += (await fs.lstat(f).catch(() => undefined))?.size ?? 0;
      await breathe();
    }
  }
  if (entry.video) {
    const { title, year, season } = parse(name);
    Object.assign(entry, { title, year, season });
  }
  return entry;
}

/** A folder of the allowed ones with what lies in it; without a path only the allowed folders. */
export async function listSources(db: Db, dir?: string) {
  const roots = allowedRoots(getSettings(db));
  if (!dir) return { path: null, roots, entries: [] as SourceEntry[] };
  let real = await resolveInRoots(dir, roots);
  // A link to a single file: its folder, where it can be ticked
  if ((await fs.stat(real).catch(() => undefined))?.isFile()) real = await resolveInRoots(path.dirname(real), roots);
  const entries: SourceEntry[] = [];
  const dirents = (await fs.readdir(real, { withFileTypes: true }))
    .filter((d) => !hidden(d.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "de", { numeric: true }));
  const media = dirents.filter((d) => !d.isDirectory() && isMedia(d.name)).map((d) => path.join(real, d.name));
  for (const d of dirents) {
    const file = path.join(real, d.name);
    let dir = d.isDirectory();
    if (d.isSymbolicLink()) {
      // Where a link leads counts: outside the allowed folders it is not even measured
      const target = await resolveInRoots(file, roots).catch(() => undefined);
      if (target === undefined) continue;
      dir = (await fs.stat(target).catch(() => undefined))?.isDirectory() ?? false;
    }
    const entry = await entryOf(file, d.name, dir, !dir && belongs(file, media));
    if (entry) entries.push(entry);
  }
  return { path: real, roots, entries };
}

/** Files below the sources of a job that are none of its files: photos beside films stay where they are. */
export async function jobLeftovers(db: Db, jobId: number) {
  const job = getJob(db, jobId);
  if (!job) throw new JobError(JOB_NOT_FOUND);
  // Its files and what goes with them, and whatever the job has put on disk: a name given in place is no leftover
  const part = new Set(
    [
      ...allItems(db, jobId).flatMap((i) => [i.sourcePath, ...i.companions.map((c) => c.from)]),
      ...listOperations(db, { jobId, limit: Number.MAX_SAFE_INTEGER }).map((o) => o.toPath),
    ].map(onDisk),
  );
  const folders = new Map<string, { folder: string; count: number; names: string[] }>();
  const breathe = pacer();
  for (const source of job.sourcePaths) {
    const st = await fs.stat(source).catch(() => undefined);
    if (!st) continue;
    const folder = st.isFile() ? path.dirname(source) : source;
    // All of them: "everything is in its place" hangs on it, and the job has read these folders whole anyway
    for await (const file of st.isFile() ? [source] : walk(source)) {
      await breathe();
      // With "unpack archives" they have rows of their own
      const kind = kindOf(file);
      if (part.has(onDisk(file)) || (kind === "archive" && job.config.unpack)) continue;
      const found = folders.get(folder) ?? { folder, count: 0, names: [] };
      folders.set(folder, found);
      found.count++;
      found.names.push(path.relative(folder, file));
    }
  }
  return [...folders.values()].map((f) => ({
    ...f,
    names: f.names.sort((a, b) => a.localeCompare(b, "de", { numeric: true })).slice(0, NAMES),
  }));
}

/** The episodes of the series a file was matched with, to choose another one. */
export async function listEpisodes(
  rt: { db: Db; provider: (choice: { series?: SeriesProvider }) => MetadataProvider | undefined },
  jobId: number,
  itemId: number,
) {
  const job = getJob(rt.db, jobId);
  const item = getItem(rt.db, itemId);
  const best = (item?.matchJson as MatchResult | null)?.best;
  if (!job || item?.jobId !== jobId || best?.kind !== "series") throw new JobError(msg("jobs_error_fileNotFound"));
  const provider = rt.provider({ series: best.provider as SeriesProvider });
  if (!provider) throw new JobError(NO_PROVIDER);
  const list = await provider.episodes(best.id, {
    language: job.config.language ?? getSettings(rt.db).language,
    order: job.config.order,
  });
  return list.map(({ season, episode, title }) => ({ season, episode, title }));
}

/** Throws when the names the job holds are no longer the ones that were on screen. */
export function assertSeen(db: Db, jobId: number, seen: string, conflictPolicy: string): void {
  if (runFingerprint(allItems(db, jobId), conflictPolicy) !== seen) throw new JobError(msg("jobs_error_outdated"));
}

/** The files that go with this one and whose name at the target is taken, by their names. */
export async function takenCompanions(db: Db, jobId: number, itemId: number): Promise<string[]> {
  const item = getItem(db, itemId);
  if (item?.jobId !== jobId) throw new JobError(msg("jobs_error_fileNotFound"));
  const taken = new Set<string>();
  for (const c of item.companions)
    if (c.to && c.to !== c.from && (await exists(c.to))) taken.add(c.album ? companionName(item, c) : path.basename(c.from));
  return [...taken];
}

/** How many files of a run have something at their target already, the files or what goes with them. */
export async function wouldReplace(db: Db, jobId: number, itemIds?: number[]): Promise<number> {
  let n = 0;
  const only = itemIds && new Set(itemIds);
  for (const item of runsOf(allItems(db, jobId)).filter((i) => !only || only.has(i.id))) {
    const moves = [{ from: item.sourcePath, to: item.targetPath! }, ...item.companions];
    for (const { from, to } of moves) {
      if (to && to !== from && (await exists(to))) {
        n++;
        break;
      }
    }
  }
  return n;
}
