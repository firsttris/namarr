import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type EpisodeInfo,
  episodeNfo,
  isNfoWrite,
  msg,
  type NfoEpisode,
  numbersInNfo,
  type OperationRecord,
  parse,
  renumberNfo,
  resolveInRoots,
  splitExtension,
  writeNfo,
} from "@namarr/core";
import {
  allowedRoots,
  type Db,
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
  operationsTo,
  type SeriesProvider,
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

/** The info files of this video, whatever the case of their name. */
export async function nfoNames(video: string): Promise<string[]> {
  const wanted = `${splitExtension(path.basename(video)).stem}.nfo`.normalize("NFC").toLowerCase();
  const names = await fs.readdir(path.dirname(video)).catch(() => [] as string[]);
  return names.filter((n) => n.normalize("NFC").toLowerCase() === wanted).sort();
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
  if (!renewed && !bySeason && !same(found.map((e) => e?.absolute))) return { reason: msg("nfo_reason_nameDiffers") };
  const order = keys.map((_, i) => i).sort((a, b) => keys[a]!.season - keys[b]!.season || keys[a]!.episode - keys[b]!.episode);
  const entries = sorted.map((number, i): NfoEpisode => {
    // Where the name counts other episodes than the match, nobody knows which title is which
    const at = sorted.length === order.length ? order[i] : undefined;
    const e = at === undefined ? undefined : found[at];
    return {
      title: e?.title,
      season: name.season ?? keys[at ?? 0]!.season,
      episode: number,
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

  private async plan(titleId: number, season?: number): Promise<Planned[]> {
    const { db } = this.deps;
    const title = getLibraryTitle(db, titleId);
    if (title?.kind !== "series") throw new Error(msg("common_notFound"));
    const provider = this.deps.provider({ series: title.provider });
    if (!provider) throw new Error(msg("jobs_error_noProvider"));
    const files = listLibraryFiles(db, titleId)
      .filter((f) => season === undefined || f.season === season)
      .sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.path.localeCompare(b.path));
    const source = await provider.episodes(title.externalId, { language: getSettings(db).language, order: title.order });
    const roots = allowedRoots(getSettings(db));
    const taken = new Set<string>();
    const rows: Planned[] = [];
    for (const file of files) {
      const there = await nfoNames(file.path);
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

  async preview(titleId: number, season?: number): Promise<NfoPreview> {
    return { rows: (await this.plan(titleId, season)).map(({ target: _, over: __, ...row }) => row) };
  }

  /** Writes the picked files as they were shown; what changed since is said, not written. */
  async write(titleId: number, picks: NfoPick[]): Promise<NfoResult> {
    const { db, log } = this.deps;
    const result: NfoResult = { written: 0, failed: [] };
    await this.deps.inFileQueue(async () => {
      await this.deps.settleFirst?.();
      const rows = await this.plan(titleId);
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
        const done = await writeNfo(row.target, row.content!, row.over);
        if (done.status === "failed") {
          log.error({ file: row.target, reason: done.error }, "Info file could not be written");
          fail(done.error);
          continue;
        }
        remember(db, done.record);
        result.written++;
      }
    });
    if (result.written) void this.deps.refresh().catch((err) => log.error({ err }, "Refresh failed"));
    return result;
  }
}

/** Into the history. */
function remember(db: Db, r: OperationRecord, job?: { jobId: number; jobItemId: number }) {
  insertOperation(db, {
    ...job,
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
  });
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
  const sources = new Map<string, Promise<EpisodeInfo[] | undefined>>();
  // Who never used info files pays nothing for them
  if (job.config.media === "music" || !(getSettings(deps.db).episodeNfo || hasNfoWrites(deps.db))) return failed;
  for (const id of itemIds) {
    const item = getItem(deps.db, id);
    if (!item?.targetPath) continue;
    try {
      const problem = await followItem(deps, job, item, sources);
      if (problem) failed.set(id, problem);
    } catch (err) {
      deps.log.error({ err: err as Error }, "Info file could not be written");
      failed.set(id, (err as Error).message);
    }
  }
  return failed;
}

async function followItem(
  deps: JobServiceDeps,
  job: Job,
  item: JobItem,
  sources: Map<string, Promise<EpisodeInfo[] | undefined>>,
): Promise<string | undefined> {
  const { db } = deps;
  const settings = getSettings(db);
  const video = item.targetPath!;
  const there = await nfoNames(video);
  if (there.length > 1) return;
  const target = there.length ? path.join(path.dirname(video), there[0]!) : nfoPathOf(video);
  const data = there.length ? await contentOf(target) : undefined;
  const over = data && written(db, target).has(nfoDigest(data)) ? nfoDigest(data) : undefined;
  // Somebody else's: it stays as it is
  if (there.length && !over) return;
  const best = item.matchJson?.best;
  const series = best?.kind === "series" && !isExtra(video) ? best : undefined;
  const order = job.config.order ?? "aired";
  if (!over && !(settings.episodeNfo && series && mayDiffer(series.provider, order))) return;

  let built: Built | undefined;
  if (series) {
    const provider = series.provider as SeriesProvider;
    const key = `${provider}/${series.id}`;
    const source =
      sources.get(key) ??
      Promise.resolve(deps.provider(settings, { series: provider }))
        .then((p) => p?.episodes(series.id, { language: job.config.language ?? settings.language, order }))
        .catch((err: Error) => {
          deps.log.error({ err }, "Episodes for an info file could not be asked");
          return undefined;
        });
    sources.set(key, source);
    const episodes = await source;
    const season = series.seasonsAsEntries ? (item.parsedJson?.season ?? 1) : undefined;
    const keys = item.matchJson!.episodes.map((e) => ({ season: season ?? e.season, episode: e.episode }));
    // Without the source, what the match said of them
    built = build(video, keys, episodes ?? item.matchJson!.episodes, provider, Boolean(series.seasonsAsEntries), Boolean(over));
  }
  let content = built && "content" in built ? built.content : undefined;
  // Renamed by rules: the episode is the same, only ours must not say other numbers than the name does
  if (content === undefined && data && !series) content = renumbered(video, data.toString("utf8"));
  if (content === undefined) return built && "reason" in built && !over ? built.reason : undefined;
  if (over && nfoDigest(content) === over) return;
  await resolveInRoots(path.dirname(video), allowedRoots(settings));
  const done = await writeNfo(target, content, over);
  if (done.status === "failed") return done.error;
  remember(db, done.record, { jobId: job.id, jobItemId: item.id });
}

/**
 * namarr's own info file of a video that is replaced by one of another name: nothing would go with it any more, so it
 * goes into the backup along with the video. With the same name it stays and serves the new one.
 */
export async function orphanedNfo(db: Db, old: string, target: string): Promise<string[]> {
  if (splitExtension(old).stem.toLowerCase() === splitExtension(target).stem.toLowerCase()) return [];
  const out: string[] = [];
  for (const name of await nfoNames(old)) {
    const file = path.join(path.dirname(old), name);
    if (await isOwnNfo(db, file)) out.push(file);
  }
  return out;
}
