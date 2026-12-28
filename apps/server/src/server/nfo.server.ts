import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  backupNameOf,
  type EpisodeInfo,
  episodeNfo,
  exists,
  isNfoWrite,
  isParked,
  msg,
  type NfoEpisode,
  numbersInNfo,
  packedIn,
  parse,
  partialOf,
  removeNfo,
  renumberNfo,
  resolveInRoots,
  splitExtension,
  writeNfo,
} from "@namarr/core";
import {
  allItems,
  allowedRoots,
  type Db,
  dropOperation,
  getJob,
  getLibraryTitle,
  getSettings,
  hasNfoWrites,
  insertOperation,
  isBeingHandled,
  type Job,
  type JobItem,
  type LibraryFileRow,
  listLibraryFiles,
  listOperations,
  markUndone,
  nfoOperationsAt,
  OPEN,
  openNfoOperations,
  openOperations,
  type SeriesProvider,
  setOperation,
  updateJob,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { hasTwin, isVideo, type JobServiceDeps } from "./job-common.server.ts";

/**
 * Info files (`<video>.nfo`) for the episodes of a series, so that a media server shows the titles namarr filed them
 * under. namarr's own are told by the history and their content; every other one is left alone.
 */

export const nfoDigest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Info files are small; a larger one is not one of ours. */
const MAX_BYTES = 256 * 1024;

const list = (dir: string) => fs.readdir(dir).catch(() => [] as string[]);

/** Reads each folder once: a season of a thousand episodes in one folder is not listed a thousand times. */
function folders(read: typeof list) {
  const seen = new Map<string, Promise<Map<string, string[]>>>();
  return (dir: string) => {
    let folder = seen.get(dir);
    if (!folder) {
      folder = read(dir).then((names) => {
        const byName = new Map<string, string[]>();
        for (const name of names.sort()) {
          const key = name.normalize("NFC").toLowerCase();
          byName.set(key, [...(byName.get(key) ?? []), name]);
        }
        return byName;
      });
      seen.set(dir, folder);
    }
    return folder;
  };
}
type Folders = ReturnType<typeof folders>;

/** The info files of this video, whatever the case of their name. */
export async function nfoNames(video: string, inFolder: Folders = folders(list)): Promise<string[]> {
  const wanted = `${splitExtension(path.basename(video)).stem}.nfo`.normalize("NFC").toLowerCase();
  return (await inFolder(path.dirname(video))).get(wanted) ?? [];
}

const nfoPathOf = (video: string) => path.join(path.dirname(video), `${splitExtension(path.basename(video)).stem}.nfo`);

/**
 * Every content namarr ever wrote to this path: a file that holds one of them is namarr's, whether that writing was
 * taken back since or not.
 */
const written = (db: Db, file: string): Set<string> =>
  new Set(nfoOperationsAt(db, file, true).flatMap((o) => (o.action !== "nfo-remove" && o.digest ? [o.digest] : [])));

/** The bytes of a real, small file; undefined for links, folders and what cannot be read. */
async function contentOf(file: string): Promise<Buffer | undefined> {
  const st = await fs.lstat(file).catch(() => undefined);
  if (!st?.isFile() || st.size > MAX_BYTES) return undefined;
  return fs.readFile(file).catch(() => undefined);
}

/** namarr's own, unchanged since it wrote it. */
export async function isOwnNfo(db: Db, file: string): Promise<boolean> {
  const data = await contentOf(file);
  return Boolean(data && written(db, file).has(nfoDigest(data)));
}

/**
 * What was noted and then stopped: it is in the history if the disk has it, else the note goes. On a drive without hard
 * links a stop inside a replacement leaves the old file in the backup and nothing at its name: it goes back. In the file
 * queue only, where nothing is being written.
 */
export async function settleNfo(db: Db): Promise<void> {
  for (const op of openNfoOperations(db)) {
    const file = op.toPath;
    // Perhaps the drive is not there: asked again later
    if (!(await exists(path.dirname(file)))) continue;
    const backup = op.backupPath && (await exists(op.backupPath)) ? op.backupPath : undefined;
    const data = await contentOf(file);
    const removal = op.action === "nfo-remove";
    const done = removal ? !(await exists(file)) && (!op.backupPath || backup) : data && nfoDigest(data) === op.digest;
    await fs.rm(partialOf(file), { force: true });
    if (done) {
      const st = await fs.lstat(removal ? (backup ?? path.dirname(file)) : file);
      setOperation(db, op.id, { inode: st.ino, size: st.size, mtime: Math.floor(st.mtimeMs), undoneAt: null });
      continue;
    }
    if (backup && !(await exists(file))) await fs.rename(backup, file);
    else if (backup && data?.equals(await fs.readFile(backup))) await fs.rm(backup);
    dropOperation(db, op.id);
  }
}

type Change = { content: string; over?: string } | { content?: undefined; over: string; keep: boolean };

/**
 * Writes or removes an info file. The history knows of it before the disk changes, so that a stop in between leaves
 * no file that nobody owns. Returns why it did not work.
 */
async function apply(db: Db, file: string, change: Change, job?: { jobId: number; jobItemId: number }): Promise<string | undefined> {
  let noted: number | undefined;
  const { content, over } = change;
  const note = (backup?: string) => {
    const action = content === undefined ? "nfo-remove" : over ? "nfo-renew" : "nfo";
    noted = insertOperation(db, {
      ...job,
      action,
      fromPath: file,
      toPath: file,
      size: content === undefined ? 0 : Buffer.byteLength(content),
      inode: 0,
      backupPath: backup ?? null,
      createdDirs: [],
      digest: content === undefined ? over : nfoDigest(content),
      executedAt: new Date(),
      undoneAt: OPEN,
    }).id;
  };
  const done =
    change.content === undefined ? await removeNfo(file, change.over, note, change.keep) : await writeNfo(file, change.content, over, note);
  if (done.status === "failed") {
    if (noted !== undefined) dropOperation(db, noted);
    return done.error;
  }
  const { inode, size, mtime } = done.record;
  setOperation(db, noted!, { inode, size, mtime: mtime === undefined ? null : Math.floor(mtime), undoneAt: null });
}

type Keys = { season: number; episode: number }[];
type Built = { content: string } | { reason: string };

/**
 * The info file of this video. `keys`: its episodes as the source numbers them; the file carries the numbers of the
 * video's name. A new file needs a title for every episode and a name that fits them. `renewed`: ours is there and
 * must not keep saying something else, so it gets the numbers and whatever is known.
 */
function build(
  video: string,
  keys: Keys,
  source: EpisodeInfo[],
  idType: SeriesProvider,
  entriesAsSeasons: boolean,
  renewed = false,
): Built {
  const name = parse(video);
  const numbers = name.episodes.length ? name.episodes : name.absolute === undefined ? [] : [name.absolute];
  if (!numbers.length || !keys.length) return { reason: msg("nfo_reason_noNumber") };
  const found = keys.map((k) =>
    source.find((e) => e.episode === k.episode && (entriesAsSeasons ? (e.season === 0) === (k.season === 0) : e.season === k.season)),
  );
  if (!renewed && found.some((e) => !e?.title)) return { reason: msg("nfo_reason_unknown") };
  const sorted = [...numbers].sort((a, b) => a - b);
  const same = (other: (number | undefined)[]) =>
    other.length === sorted.length && [...other].sort((a, b) => a! - b!).every((n, i) => n === sorted[i]);
  const bySeason = same(keys.map((k) => k.episode)) && (name.season === undefined || keys.every((k) => k.season === name.season));
  const absolute = !bySeason && same(found.map((e) => e?.absolute));
  if (!renewed && !bySeason && !absolute) return { reason: msg("nfo_reason_nameDiffers") };
  // "Show - 014" is S02E01 to the source: there is no episode 14 of that season. A name that says another season means it
  const counted = absolute && (name.season === undefined || keys.every((k) => k.season === name.season));
  const order = keys.map((_, i) => i).sort((a, b) => keys[a]!.season - keys[b]!.season || keys[a]!.episode - keys[b]!.episode);
  const entries = sorted.map((number, i): NfoEpisode => {
    // Where the name counts other episodes than the match, nobody knows which title is which
    const at = sorted.length === order.length ? order[i] : undefined;
    const e = at === undefined ? undefined : found[at];
    return {
      title: e?.title,
      season: counted && at !== undefined ? keys[at]!.season : (name.season ?? keys[at ?? 0]!.season),
      episode: counted && at !== undefined ? keys[at]!.episode : number,
      aired: e?.airDate,
      plot: e?.overview,
      ...(e?.id ? { id: { type: idType, value: e.id } } : {}),
    };
  });
  return { content: episodeNfo(entries) };
}

/** The episodes a library file holds, as "season x episode". */
function keysOf(file: LibraryFileRow): Keys {
  if (file.episodes?.length)
    return file.episodes.map((key) => {
      const [season, episode] = key.split("x").map(Number) as [number, number];
      return { season, episode };
    });
  if (file.season === null || file.episode === null) return [];
  const last = file.episodeEnd ?? file.episode;
  return Array.from({ length: last - file.episode + 1 }, (_, i) => ({ season: file.season!, episode: file.episode! + i }));
}

export type NfoRow = {
  fileId: number;
  /** The video. */
  path: string;
  /** The info file. */
  name: string;
  season: number | null;
  episode: number | null;
  /** write: there is none; renew: ours, with other content; same: nothing to do; kept: not ours; skip: none can be made. */
  state: "write" | "renew" | "same" | "kept" | "skip";
  reason?: string;
  /** What would be written. */
  content?: string;
  /** Of `content`: what was looked at is what gets written. */
  digest?: string;
};

export type NfoPreview = { rows: NfoRow[] };
export type NfoPick = { fileId: number; digest: string };
export type NfoResult = { written: number; failed: { file: string; reason: string }[] };

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  provider: (choice: { series: SeriesProvider }) => { episodes: (id: string, opts?: object) => Promise<EpisodeInfo[]> } | undefined;
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  /** Before files are changed: what a rename left half done is settled (`JobService.settleFirst`). */
  settleFirst?: () => Promise<void>;
  /** Tells the media servers. */
  refresh: () => Promise<void>;
};

/** Row and where it is written to. `over`: the digest of our own file that is replaced. */
type Planned = NfoRow & { target: string; over?: string };

export class NfoService {
  constructor(private readonly deps: Deps) {}

  /** The names in a folder; replaced in tests. */
  listing = list;

  private titleOf(titleId: number) {
    const title = getLibraryTitle(this.deps.db, titleId);
    if (title?.kind !== "series") throw new Error(msg("common_notFound"));
    return title;
  }

  private async episodesOf(titleId: number): Promise<EpisodeInfo[]> {
    const title = this.titleOf(titleId);
    const provider = this.deps.provider({ series: title.provider });
    if (!provider) throw new Error(msg("jobs_error_noProvider"));
    return provider.episodes(title.externalId, { language: getSettings(this.deps.db).language, order: title.order });
  }

  private async plan(titleId: number, source: EpisodeInfo[], wanted: (file: LibraryFileRow) => boolean): Promise<Planned[]> {
    const { db } = this.deps;
    const title = this.titleOf(titleId);
    const files = listLibraryFiles(db, titleId)
      .filter(wanted)
      .sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.path.localeCompare(b.path));
    const roots = allowedRoots(getSettings(db));
    const taken = new Set<string>();
    const inFolder = folders(this.listing);
    const rows: Planned[] = [];
    for (const file of files) {
      const there = await nfoNames(file.path, inFolder);
      const target = there.length ? path.join(path.dirname(file.path), there[0]!) : nfoPathOf(file.path);
      const row: Planned = {
        fileId: file.id,
        path: file.path,
        name: path.basename(target),
        season: file.season,
        episode: file.episode,
        state: "skip",
        target,
      };
      rows.push(row);
      const stop = (state: "kept" | "skip", reason: string) => Object.assign(row, { state, reason });
      if (isExtra(file.path)) {
        stop("skip", msg("nfo_reason_extra"));
        continue;
      }
      // Two videos of one name share their info file
      if (taken.has(target)) {
        stop("skip", msg("nfo_reason_shared"));
        continue;
      }
      try {
        await resolveInRoots(path.dirname(file.path), roots);
        if (!(await fs.stat(file.path)).isFile()) throw new Error(msg("nfo_reason_gone"));
      } catch (e) {
        stop("skip", (e as NodeJS.ErrnoException).code === "ENOENT" ? msg("nfo_reason_gone") : (e as Error).message);
        continue;
      }
      const built = build(file.path, keysOf(file), source, title.provider, title.seasonsAsEntries);
      if ("reason" in built) {
        stop(there.length ? "kept" : "skip", built.reason);
        continue;
      }
      taken.add(target);
      Object.assign(row, { content: built.content, digest: nfoDigest(built.content) });
      if (!there.length) {
        row.state = "write";
        continue;
      }
      const data = await contentOf(target);
      const digest = data && nfoDigest(data);
      const ours = written(db, target);
      if (there.length === 1 && digest === row.digest) row.state = "same";
      else if (there.length === 1 && digest && ours.has(digest)) Object.assign(row, { state: "renew", over: digest });
      else stop("kept", ours.size ? msg("nfo_reason_edited") : msg("nfo_reason_foreign"));
    }
    return rows;
  }

  /** Looks only: what a stop left is settled at the start and before something is written. */
  async preview(titleId: number): Promise<NfoPreview> {
    const rows = await this.plan(titleId, await this.episodesOf(titleId), () => true);
    return { rows: rows.map(({ target: _, over: __, ...row }) => row) };
  }

  /** Writes the picked files as they were shown; what changed since is said, not written. */
  async write(titleId: number, picks: NfoPick[]): Promise<NfoResult> {
    const { db, log } = this.deps;
    const result: NfoResult = { written: 0, failed: [] };
    // Asked before the queue: a slow source must not hold up other file work
    const source = await this.episodesOf(titleId);
    await this.deps.inFileQueue(async () => {
      await this.deps.settleFirst?.();
      await settleNfo(db);
      // Only the picked ones are looked at again: the file queue waits meanwhile
      const picked = new Set(picks.map((p) => p.fileId));
      const rows = await this.plan(titleId, source, (f) => picked.has(f.id));
      for (const pick of picks) {
        const row = rows.find((r) => r.fileId === pick.fileId);
        const fail = (reason: string) => result.failed.push({ file: row?.name ?? String(pick.fileId), reason });
        if (!row || (row.state !== "write" && row.state !== "renew") || row.digest !== pick.digest) {
          fail(msg("nfo_error_outdated"));
          continue;
        }
        if (isBeingHandled(db, row.path) || isBeingHandled(db, row.target)) {
          fail(msg("tracks_refused_busy"));
          continue;
        }
        const problem = await apply(db, row.target, { content: row.content!, over: row.over });
        if (problem) {
          log.error({ file: row.target, reason: problem }, "Info file could not be written");
          fail(problem);
          continue;
        }
        result.written++;
      }
    });
    if (result.written) void this.deps.refresh().catch((err) => log.error({ err }, "Refresh failed"));
    return result;
  }
}

/** Whether a media server, which takes its titles from TMDB, may number this series otherwise. */
const mayDiffer = (provider: string, order: string) => provider !== "tmdb" || order !== "aired";

/** The numbers our file should carry now, from the name alone: for renames by rules, or while the source is away. */
function renumbered(video: string, content: string): string | undefined {
  const name = parse(video);
  const old = numbersInNfo(content);
  if (name.episodes.length !== old.length) return undefined;
  return renumberNfo(
    content,
    name.episodes.map((episode, i) => ({ season: name.season ?? old[i]!.season, episode })),
  );
}

const isInfoFile = (file: string) => /\.nfo$/i.test(file);

/** namarr's own info file of this video, if there is exactly one. */
async function ownOf(db: Db, video: string): Promise<string | undefined> {
  const names = await nfoNames(video);
  if (names.length !== 1) return undefined;
  const file = path.join(path.dirname(video), names[0]!);
  const data = await contentOf(file);
  return data && written(db, file).has(nfoDigest(data)) ? data.toString("utf8") : undefined;
}

/** Whether anything about info files is to be looked after for this job. */
export const caresForNfo = (db: Db, job: Job) => job.config.media !== "music" && (getSettings(db).episodeNfo || hasNfoWrites(db));

/**
 * Before the first video of a job moves or goes back: what lies next to these paths is noted, and that the info files
 * are to be settled. However often the server stops from here on, `settleInfo` comes to the same end.
 */
export async function noteInfo(db: Db, jobId: number, videos: string[]): Promise<void> {
  const job = getJob(db, jobId);
  if (!job || !caresForNfo(db, job)) return;
  const before = { ...job.config.info?.before };
  for (const video of videos) if (isVideo(video) && !(video in before)) before[video] = (await ownOf(db, video)) ?? null;
  updateJob(db, jobId, { config: { ...getJob(db, jobId)!.config, info: { before, pending: true } } });
}

/** Whether this is our info file of a video: it is not moved along, the video's new place gets what fits there. */
export const followsItsVideo = async (db: Db, file: string) => isInfoFile(file) && (await isOwnNfo(db, file));

/**
 * Takes our info file away from a video that is about to move, so that it is in no other file's way. Its content is
 * noted in the job or was written by it; only what is neither goes into the backup. `settleInfo` writes what fits.
 */
export async function takeAway(db: Db, jobId: number, video: string, jobItemId: number): Promise<void> {
  const info = getJob(db, jobId)?.config.info;
  // Another video of the same name keeps it
  if (!info?.pending || !isVideo(video) || packedIn(video) || (await hasTwin(video))) return;
  const content = await ownOf(db, video);
  if (content === undefined) return;
  const file = path.join(path.dirname(video), (await nfoNames(video))[0]!);
  // What this job wrote itself was not there before it
  const byJob = nfoOperationsAt(db, file).some((o) => o.jobId === jobId && o.digest === nfoDigest(content));
  if (typeof info.before[video] !== "string" && !byJob) {
    const before = { ...info.before, [video]: content };
    updateJob(db, jobId, { config: { ...getJob(db, jobId)!.config, info: { before, pending: true } } });
  }
  const over = nfoDigest(content);
  const again = info.before[video] === content || nfoOperationsAt(db, file).some((o) => o.jobId === jobId && o.digest === over);
  // A folder that cannot be written keeps it; the video does not move then either
  await apply(db, file, { over, keep: typeof info.before[video] === "string" && !again }, { jobId, jobItemId });
}

/** The old file of a video that can no longer be said anew, as a backup next to where the video is now. */
async function setAside(db: Db, file: string, content: string, job: { jobId: number; jobItemId: number }): Promise<void> {
  const backup = backupNameOf(file, Date.now());
  await fs.writeFile(backup, content, { flag: "wx" });
  const { ino, size, mtimeMs } = await fs.lstat(backup);
  insertOperation(db, {
    ...job,
    action: "nfo-remove",
    fromPath: file,
    toPath: file,
    size,
    inode: ino,
    mtime: Math.floor(mtimeMs),
    backupPath: backup,
    createdDirs: [],
    executedAt: new Date(),
  });
}

type Wanted = { content?: string; note?: string; leave?: boolean };

/** What the info file next to this placed video should say. */
function placedContent(db: Db, job: Job, item: JobItem, video: string, own: string | undefined): Wanted {
  const settings = getSettings(db);
  const before = job.config.info!.before;
  const best = item.matchJson?.best;
  const series = best?.kind === "series" && !isExtra(video) ? best : undefined;
  const had = before[item.sourcePath] ?? before[video] ?? own;
  const wanted = Boolean(settings.episodeNfo && series && mayDiffer(series.provider, job.config.order ?? "aired"));
  if (!had && !wanted) return { leave: true };
  const gone = { note: msg("nfo_error_setAside") };
  if (series) {
    const season = series.seasonsAsEntries ? (item.parsedJson?.season ?? 1) : undefined;
    const source = item.matchJson!.episodes;
    const keys = source.map((e) => ({ season: season ?? e.season, episode: e.episode }));
    // What the source said when the file was matched: it is not asked while files wait
    const built = build(video, keys, source, series.provider as SeriesProvider, Boolean(series.seasonsAsEntries), Boolean(had));
    if ("content" in built) return built;
    return had ? gone : { note: built.reason };
  }
  // A film now
  if (best) return had ? gone : { leave: true };
  // Renamed by rules: the episode is the same, only ours must not say other numbers than the name does
  const old = before[item.sourcePath];
  if (!old) return { leave: true };
  const content = renumbered(video, old) ?? (parse(video).episodes.length ? undefined : old);
  return content === undefined ? gone : { content };
}

/**
 * Brings the info file next to every video this job ever touched in line with the video that lies there now: after a
 * run, after an undo (a refused or partial one too), and at the start. namarr's own says what is there, gets its
 * earlier content back where the job was undone, and goes where no video is left; every other file is left alone.
 * Returns what is to be said at the items. Runs in the file queue.
 */
export async function settleInfo(db: Db, log: JobServiceDeps["log"], jobId: number): Promise<Map<number, string>> {
  const notes = new Map<number, string>();
  const job = getJob(db, jobId);
  const info = job?.config.info;
  if (!job || !info?.pending) return notes;
  await settleNfo(db);
  const items = allItems(db, jobId);
  const ops = listOperations(db, { jobId, limit: 100_000 });
  // Which item's video lies where now, as the history tells it
  const placed = new Map<string, JobItem>();
  for (const o of [...ops].reverse()) {
    if (isNfoWrite(o.action)) continue;
    if (o.action === "move" || o.action === "rename") placed.delete(o.fromPath);
    const item = items.find((i) => i.id === o.jobItemId);
    if (item && isVideo(o.toPath) && !isParked(o.toPath)) placed.set(o.toPath, item);
  }
  const videos = new Set(
    [...Object.keys(info.before), ...placed.keys(), ...items.flatMap((i) => [i.sourcePath, i.targetPath ?? ""])].filter(
      (f) => isVideo(f) && !isParked(f) && !packedIn(f),
    ),
  );
  // Not all is known while a file is half way
  let done = !job.config.step && !openOperations(db, jobId).length;
  /** Items whose info file cannot be said anew: what they left behind is kept. */
  const lost = new Set<number>();
  const roots = allowedRoots(getSettings(db));
  const settle = async (video: string) => {
    if (!(await exists(path.dirname(video)))) {
      // The drive is not there, perhaps
      if (placed.has(video)) done = false;
      return;
    }
    const there = await nfoNames(video);
    if (there.length > 1) return;
    const file = there.length ? path.join(path.dirname(video), there[0]!) : nfoPathOf(video);
    const data = there.length ? await contentOf(file) : undefined;
    const digest = data && nfoDigest(data);
    const over = digest && written(db, file).has(digest) ? digest : undefined;
    const item = placed.get(video);
    const entries = nfoOperationsAt(db, file).filter((o) => o.jobId === jobId);
    /** Its content is noted in the job, or the job wrote it: it can be made again. */
    const held = () => info.before[video] === data?.toString("utf8") || entries.some((o) => o.digest === digest);
    const left = items.find((i) => i.sourcePath === video) ?? items.find((i) => i.targetPath === video);
    const itemId = item?.id ?? entries[0]?.jobItemId ?? left?.id;
    const owner = itemId ? { jobId, jobItemId: itemId } : undefined;
    const change = async (content: string | undefined, keep = true) => {
      if (content !== undefined && over === nfoDigest(content)) return;
      if (content === undefined && !over) return;
      await resolveInRoots(path.dirname(video), roots);
      const next = content === undefined ? { over: over!, keep } : { content, over };
      const problem = await apply(db, file, next, owner);
      if (problem && itemId) notes.set(itemId, problem);
    };
    if (!(await exists(video))) {
      // Another video of the same name keeps it
      if (over && !(await hasTwin(video))) await change(undefined, !held() || lost.has(left?.id ?? 0));
      return;
    }
    if (!item) {
      // Not touched by this job: none of its business. Else as it was before it
      if (!entries.length || (there.length && !over)) return;
      return change(info.before[video] ?? undefined, !held());
    }
    const wanted = placedContent(db, job, item, video, over ? data!.toString("utf8") : undefined);
    if (there.length && !over) {
      const series = item.matchJson?.best?.kind === "series";
      const note = data && foreignNote(video, data.toString("utf8"), Boolean(getSettings(db).episodeNfo && series));
      if (note) notes.set(item.id, note);
      return;
    }
    if (wanted.note) {
      notes.set(item.id, wanted.note);
      lost.add(item.id);
    }
    const old = info.before[item.sourcePath];
    // Once: a settle that is repeated finds its entry
    if (wanted.note === msg("nfo_error_setAside") && old && !entries.some((o) => o.action === "nfo-remove" && o.backupPath))
      await setAside(db, file, old, { jobId, jobItemId: item.id });
    if (!wanted.leave) await change(wanted.content);
  };
  // Where a video is, before where one left
  for (const video of [...videos].sort((a, b) => Number(placed.has(b)) - Number(placed.has(a)))) {
    try {
      await settle(video);
    } catch (err) {
      log.error({ err: err as Error }, "Info file could not be written");
      const item = placed.get(video);
      if (item) notes.set(item.id, (err as Error).message);
      done = false;
    }
  }
  if (!done) return notes;
  // What was undone leaves nothing to take back, and nothing to remember
  const still = new Set([...placed.values()].map((i) => i.id));
  const before = { ...info.before };
  for (const item of items) {
    if (still.has(item.id)) continue;
    const moved = ops.some((o) => o.jobItemId === item.id && !isNfoWrite(o.action));
    if (moved) continue;
    const entries = listOperations(db, { jobId, limit: 100_000 }).filter((o) => o.jobItemId === item.id && isNfoWrite(o.action));
    if (!entries.length) continue;
    markUndone(
      db,
      entries.map((o) => o.id),
    );
    delete before[item.sourcePath];
    // Not where that was the old place of another video: it still needs what lay there
    if (item.targetPath && !items.some((i) => i.sourcePath === item.targetPath)) delete before[item.targetPath];
  }
  updateJob(db, jobId, { config: { ...getJob(db, jobId)!.config, info: { before, pending: false } } });
  return notes;
}

/** An info file that is not ours lies next to the placed video: why that may not be what was meant. */
function foreignNote(video: string, text: string, wanted: boolean): string | undefined {
  const numbers = numbersInNfo(text);
  if (!numbers.length) return wanted ? msg("nfo_error_otherThere") : undefined;
  const name = parse(video);
  if (!name.episodes.length) return;
  // A number that is not there contradicts nothing
  const differs = numbers.some(
    (n) =>
      (Number.isFinite(n.episode) && !name.episodes.includes(n.episode)) ||
      (Number.isFinite(n.season) && name.season !== undefined && n.season !== name.season),
  );
  return differs ? msg("nfo_error_numbers") : undefined;
}

/** Whether the file that would take this place is a text a media server cannot read, and ours lies there. */
export async function keepsOurNfo(db: Db, from: string, to: string): Promise<boolean> {
  if (!/\.nfo$/i.test(to) || !(await isOwnNfo(db, to))) return false;
  const incoming = await contentOf(from);
  return !incoming || !numbersInNfo(incoming.toString("utf8")).length;
}
