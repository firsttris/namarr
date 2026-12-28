import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type EpisodeInfo,
  episodeNfo,
  exists,
  isNfoWrite,
  msg,
  type NfoEpisode,
  numbersInNfo,
  parse,
  partialOf,
  removeNfo,
  renumberNfo,
  resolveInRoots,
  splitExtension,
  writeNfo,
} from "@namarr/core";
import {
  allowedRoots,
  type Db,
  dropOperation,
  getItem,
  getLibraryTitle,
  getSettings,
  hasNfoWrites,
  insertOperation,
  isBeingHandled,
  type Job,
  type JobItem,
  type LibraryFileRow,
  listLibraryFiles,
  OPEN,
  openNfoOperations,
  operationsTo,
  type SeriesProvider,
  setOperation,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import type { JobServiceDeps } from "./job-common.server.ts";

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

/** Every content namarr wrote for the file that lies here now, followed through the moves and copies since. */
function written(db: Db, file: string): Set<string> {
  const digests = new Set<string>();
  let at = file;
  let before = Number.POSITIVE_INFINITY;
  for (;;) {
    const op = operationsTo(db, at).find((o) => o.id < before && (isNfoWrite(o.action) || ["move", "rename", "copy"].includes(o.action)));
    if (!op) return digests;
    before = op.id;
    if (isNfoWrite(op.action)) digests.add(op.digest ?? "");
    else at = op.fromPath;
  }
}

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
    const done = op.action === "nfo-remove" ? !(await exists(file)) && backup : data && nfoDigest(data) === op.digest;
    if (done) {
      const st = await fs.lstat(op.action === "nfo-remove" ? backup! : file);
      setOperation(db, op.id, { inode: st.ino, size: st.size, mtime: Math.floor(st.mtimeMs), undoneAt: null });
      continue;
    }
    if (backup && !(await exists(file))) await fs.rename(backup, file);
    else if (backup && data?.equals(await fs.readFile(backup))) await fs.rm(backup);
    await fs.rm(partialOf(file), { force: true });
    dropOperation(db, op.id);
  }
}

type Change = { content: string; over?: string } | { content?: undefined; over: string };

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
  const done = content === undefined ? await removeNfo(file, over, note) : await writeNfo(file, content, over, note);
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

  async preview(titleId: number): Promise<NfoPreview> {
    // Only after a stop is there anything to settle
    if (openNfoOperations(this.deps.db).length) await this.deps.inFileQueue(() => settleNfo(this.deps.db));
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

/**
 * After a job placed these files: namarr's own info files say what the video is now called, and with the setting on
 * an episode that has none gets one. Never fails the job; what did not work is noted at the file.
 */
export async function nfoAfterRename(deps: JobServiceDeps, job: Job, itemIds: number[]): Promise<Map<number, string>> {
  const failed = new Map<number, string>();
  // Who never used info files pays nothing for them
  if (job.config.media === "music" || !(getSettings(deps.db).episodeNfo || hasNfoWrites(deps.db))) return failed;
  const inFolder = folders(list);
  await settleNfo(deps.db);
  for (const id of itemIds) {
    const item = getItem(deps.db, id);
    if (!item?.targetPath) continue;
    try {
      const problem = await followItem(deps, job, item, inFolder);
      if (problem) failed.set(id, problem);
    } catch (err) {
      deps.log.error({ err: err as Error }, "Info file could not be written");
      failed.set(id, (err as Error).message);
    }
  }
  return failed;
}

async function followItem(deps: JobServiceDeps, job: Job, item: JobItem, inFolder: Folders): Promise<string | undefined> {
  const { db } = deps;
  const settings = getSettings(db);
  const video = item.targetPath!;
  const there = await nfoNames(video, inFolder);
  if (there.length > 1) return;
  const target = there.length ? path.join(path.dirname(video), there[0]!) : nfoPathOf(video);
  const data = there.length ? await contentOf(target) : undefined;
  const over = data && written(db, target).has(nfoDigest(data)) ? nfoDigest(data) : undefined;
  const best = item.matchJson?.best;
  const series = best?.kind === "series" && !isExtra(video) ? best : undefined;
  const order = job.config.order ?? "aired";
  const wanted = Boolean(settings.episodeNfo && series && mayDiffer(series.provider, order));
  // Somebody else's stays as it is; what it keeps from being right is said
  if (there.length && !over) return data && foreignNote(video, data.toString("utf8"), wanted);
  if (!over && !wanted) return;

  let built: Built | undefined;
  if (series) {
    const season = series.seasonsAsEntries ? (item.parsedJson?.season ?? 1) : undefined;
    const source = item.matchJson!.episodes;
    const keys = source.map((e) => ({ season: season ?? e.season, episode: e.episode }));
    // What the source said when the file was matched
    built = build(video, keys, source, series.provider as SeriesProvider, Boolean(series.seasonsAsEntries), Boolean(over));
  }
  let content = built && "content" in built ? built.content : undefined;
  // Renamed by rules: the episode is the same, only ours must not say other numbers than the name does
  if (content === undefined && data && !best) {
    content = renumbered(video, data.toString("utf8"));
    if (content === undefined && !parse(video).episodes.length) return;
  }
  if (content === undefined && !over) return built && "reason" in built ? built.reason : undefined;
  if (content !== undefined && over && nfoDigest(content) === over) return;
  await resolveInRoots(path.dirname(video), allowedRoots(settings));
  // Ours that cannot say what the video is now goes into the backup: a film now, or no number in the name
  const change = content === undefined ? { over: over! } : { content, over };
  const problem = await apply(db, target, change, { jobId: job.id, jobItemId: item.id });
  // One written where there was none is the only one of its video
  if (!problem && !there.length) (await inFolder(path.dirname(video))).set(path.basename(target).toLowerCase(), [path.basename(target)]);
  return problem ?? (content === undefined ? msg("nfo_error_setAside") : undefined);
}

/** An info file that is not ours lies next to the placed video: why that may not be what was meant. */
function foreignNote(video: string, text: string, wanted: boolean): string | undefined {
  const numbers = numbersInNfo(text);
  if (!numbers.length) return wanted ? msg("nfo_error_otherThere") : undefined;
  const name = parse(video);
  if (!name.episodes.length) return;
  const fits = numbers.every((n) => name.episodes.includes(n.episode) && (name.season === undefined || n.season === name.season));
  return fits ? undefined : msg("nfo_error_numbers");
}

/** Whether the file that would take this place is a text a media server cannot read, and ours lies there. */
export async function keepsOurNfo(db: Db, from: string, to: string): Promise<boolean> {
  if (!/\.nfo$/i.test(to) || !(await isOwnNfo(db, to))) return false;
  const incoming = await contentOf(from);
  return !incoming || !numbersInNfo(incoming.toString("utf8")).length;
}
