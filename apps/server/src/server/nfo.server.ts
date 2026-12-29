import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type EpisodeInfo,
  episodeNfo,
  exists,
  msg,
  type NfoEpisode,
  numbersInNfo,
  parse,
  partialOf,
  resolveInRoots,
  splitExtension,
  titlesInNfo,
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
  type LibraryFileRow,
  listLibraryEpisodes,
  listLibraryFiles,
  nfoWritingsAt,
  OPEN,
  openNfoOperations,
  type SeriesProvider,
  setOperation,
  wroteNfo,
  wroteNfoAt,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { isDoubtReason } from "./job-common.server.ts";
import { doubtfulFiles } from "./library-health.server.ts";

/**
 * Info files (`<video>.nfo`) for the episodes of a series, so that a media server shows the titles namarr filed them
 * under. They are written on request only; a rename takes them along like any other file. namarr's own are told by
 * their content, which the history knows; every other one is left alone.
 */

export const nfoDigest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Info files are small; a larger one is not one of ours. */
const MAX_BYTES = 256 * 1024;

const list = (dir: string) => fs.readdir(dir).catch(() => [] as string[]);

const folded = (name: string) => name.normalize("NFC").toLowerCase();

/** Reads each folder once: a season of a thousand episodes in one folder is not listed a thousand times. */
function folders(read: typeof list) {
  const seen = new Map<string, Promise<Map<string, string[]>>>();
  return (dir: string) => {
    let folder = seen.get(dir);
    if (!folder) {
      folder = read(dir).then((names) => {
        const byName = new Map<string, string[]>();
        for (const name of names.sort()) byName.set(folded(name), [...(byName.get(folded(name)) ?? []), name]);
        return byName;
      });
      seen.set(dir, folder);
    }
    return folder;
  };
}

/** The info files of this video, whatever the case of their name. */
const namesIn = (folder: Map<string, string[]>, video: string) =>
  folder.get(folded(`${splitExtension(path.basename(video)).stem}.nfo`)) ?? [];

const nfoPathOf = (video: string) => path.join(path.dirname(video), `${splitExtension(path.basename(video)).stem}.nfo`);

/** The bytes of a real, small file; undefined for links, folders and what cannot be read. */
async function contentOf(file: string): Promise<Buffer | undefined> {
  const st = await fs.lstat(file).catch(() => undefined);
  if (!st?.isFile() || st.size > MAX_BYTES) return undefined;
  return fs.readFile(file).catch(() => undefined);
}

/**
 * What was noted and then stopped: it is in the history if the disk has it, else the note goes. A stop inside a
 * replacement can leave the old file in the backup and nothing at its name: it goes back. In the file queue only, where
 * nothing is being written.
 */
export async function settleNfo(db: Db): Promise<void> {
  for (const op of openNfoOperations(db)) {
    const file = op.toPath;
    // Perhaps the drive is not there: asked again later
    if (!(await exists(path.dirname(file)))) continue;
    const backup = op.backupPath && (await exists(op.backupPath)) ? op.backupPath : undefined;
    const data = await contentOf(file);
    await fs.rm(partialOf(file), { force: true });
    if (data && nfoDigest(data) === op.digest) {
      const st = await fs.lstat(file);
      setOperation(db, op.id, { inode: st.ino, size: st.size, mtime: Math.floor(st.mtimeMs), undoneAt: null });
      continue;
    }
    if (backup && !(await exists(file))) await fs.rename(backup, file);
    else if (backup && data?.equals(await fs.readFile(backup))) await fs.rm(backup);
    dropOperation(db, op.id);
  }
}

/**
 * Writes an info file. The history knows of it before the disk changes, so that a stop in between leaves no file that
 * nobody owns. Returns why it did not work.
 */
async function apply(db: Db, file: string, content: string, over?: string): Promise<string | undefined> {
  let noted: number | undefined;
  const done = await writeNfo(file, content, over, (backup) => {
    noted = insertOperation(db, {
      action: over ? "nfo-renew" : "nfo",
      fromPath: file,
      toPath: file,
      size: Buffer.byteLength(content),
      inode: 0,
      backupPath: backup ?? null,
      createdDirs: [],
      digest: nfoDigest(content),
      executedAt: new Date(),
      undoneAt: OPEN,
    }).id;
  });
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
 * video's name, which have to fit them, and every episode needs a title.
 */
function build(video: string, keys: Keys, source: EpisodeInfo[], idType: SeriesProvider, entriesAsSeasons: boolean): Built {
  const name = parse(video);
  const numbers = name.episodes.length ? name.episodes : name.absolute === undefined ? [] : [name.absolute];
  if (!numbers.length || !keys.length) return { reason: msg("nfo_reason_noNumber") };
  const found = keys.map((k) =>
    source.find((e) => e.episode === k.episode && (entriesAsSeasons ? (e.season === 0) === (k.season === 0) : e.season === k.season)),
  );
  if (found.some((e) => !e?.title)) return { reason: msg("nfo_reason_unknown") };
  const sorted = [...numbers].sort((a, b) => a - b);
  const same = (other: (number | undefined)[]) =>
    other.length === sorted.length && [...other].sort((a, b) => a! - b!).every((n, i) => n === sorted[i]);
  const bySeason = same(keys.map((k) => k.episode)) && (name.season === undefined || keys.every((k) => k.season === name.season));
  const absolute = !bySeason && same(found.map((e) => e?.absolute));
  if (!bySeason && !absolute) return { reason: msg("nfo_reason_nameDiffers") };
  // "Show - 014" is S02E01 to the source: there is no episode 14 of that season. A name that says another season means it
  const counted = absolute && (name.season === undefined || keys.every((k) => k.season === name.season));
  const order = keys.map((_, i) => i).sort((a, b) => keys[a]!.season - keys[b]!.season || keys[a]!.episode - keys[b]!.episode);
  const entries = order.map((at, i): NfoEpisode => {
    const e = found[at]!;
    return {
      title: e.title!,
      season: counted ? keys[at]!.season : (name.season ?? keys[at]!.season),
      episode: counted ? keys[at]!.episode : sorted[i]!,
      aired: e.airDate,
      plot: e.overview,
      ...(e.id ? { id: { type: idType, value: e.id } } : {}),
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

/**
 * The files whose number is not sure: by their running time, or because a check holds them back for a doubt until the
 * user has said so. No info file is offered for them.
 */
function doubtsOf(db: Db, titleId: number): Set<number> {
  const files = listLibraryFiles(db, titleId);
  const long = doubtfulFiles(files, listLibraryEpisodes(db, titleId));
  const held = files.filter((f) => {
    const item = f.jobItemId === null ? undefined : getItem(db, f.jobItemId);
    return item && item.state !== "done" && !item.approved && item.reasons.some(isDoubtReason);
  });
  return new Set([...long, ...held].map((f) => f.id));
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
/** The videos (library file IDs) whose info file of namarr's no longer fits, and those without one. */
export type NfoCheck = { wrong: number[]; missing: number[] };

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

  private filesOf(titleId: number, wanted: (file: LibraryFileRow) => boolean = () => true) {
    return listLibraryFiles(this.deps.db, titleId)
      .filter(wanted)
      .sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.path.localeCompare(b.path));
  }

  private async plan(titleId: number, source: EpisodeInfo[], wanted?: (file: LibraryFileRow) => boolean): Promise<Planned[]> {
    const { db } = this.deps;
    const title = this.titleOf(titleId);
    const roots = allowedRoots(getSettings(db));
    const taken = new Set<string>();
    const inFolder = folders(this.listing);
    const doubts = doubtsOf(db, titleId);
    const rows: Planned[] = [];
    for (const file of this.filesOf(titleId, wanted)) {
      const there = namesIn(await inFolder(path.dirname(file.path)), file.path);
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
      if (doubts.has(file.id)) {
        stop(there.length ? "kept" : "skip", msg("nfo_reason_doubt"));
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
      if (there.length === 1 && digest === row.digest) row.state = "same";
      else if (there.length === 1 && digest && wroteNfo(db, digest)) Object.assign(row, { state: "renew", over: digest });
      else stop("kept", wroteNfoAt(db, target) ? msg("nfo_reason_edited") : msg("nfo_reason_foreign"));
    }
    return rows;
  }

  /** Looks only: nothing on the disk changes. */
  async preview(titleId: number): Promise<NfoPreview> {
    const rows = await this.plan(titleId, await this.episodesOf(titleId));
    return { rows: rows.map(({ target: _, over: __, ...row }) => row) };
  }

  /**
   * For a series namarr has written info files of: what no longer fits or is missing, after a rename for example. By
   * the episode list the library keeps, so the source is not asked. Undefined: nothing to say.
   */
  async check(titleId: number): Promise<NfoCheck | undefined> {
    const { db } = this.deps;
    const title = getLibraryTitle(db, titleId);
    if (title?.kind !== "series" || !hasNfoWrites(db)) return undefined;
    const source = listLibraryEpisodes(db, titleId).map((e) => ({
      season: e.season,
      episode: e.episode,
      absolute: e.absolute ?? undefined,
      title: e.title ?? undefined,
    }));
    const inFolder = folders(this.listing);
    const found: NfoCheck = { wrong: [], missing: [] };
    let own = 0;
    const doubts = doubtsOf(db, titleId);
    for (const file of this.filesOf(titleId, (f) => !isExtra(f.path) && !doubts.has(f.id))) {
      const folder = await inFolder(path.dirname(file.path));
      if (!folder.has(folded(path.basename(file.path)))) continue;
      const there = namesIn(folder, file.path);
      if (there.length > 1) continue;
      const built = build(file.path, keysOf(file), source, title.provider, title.seasonsAsEntries);
      if (!there.length) {
        if ("content" in built) found.missing.push(file.id);
        continue;
      }
      const info = path.join(path.dirname(file.path), there[0]!);
      const data = await contentOf(info);
      if (!data || !wroteNfo(db, nfoDigest(data))) continue;
      own++;
      const text = data.toString("utf8");
      const numbers = (of: string) => JSON.stringify(numbersInNfo(of));
      // What was written for this very name fits it, whatever titles the library has by now. One that came along from
      // another name is judged by the library's titles
      const writtenHere = nfoWritingsAt(db, info)[0]?.digest === nfoDigest(data);
      const fits =
        "content" in built &&
        numbers(built.content) === numbers(text) &&
        (writtenHere || JSON.stringify(titlesInNfo(built.content)) === JSON.stringify(titlesInNfo(text)));
      if (!fits) found.wrong.push(file.id);
    }
    return own && (found.wrong.length || found.missing.length) ? found : undefined;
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
        const problem = await apply(db, row.target, row.content!, row.over);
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
