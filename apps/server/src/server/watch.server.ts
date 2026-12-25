import * as fs from "node:fs/promises";
import * as path from "node:path";
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from "@namarr/core";
import {
  abandonedSources,
  type Db,
  getSettings,
  handledSince,
  isBeingHandled,
  knownSourcePaths,
  listWatchFolders,
  type MediaType,
  resolveTargets,
  restoredByUndo,
  unlistedSources,
  updateWatchFolder,
  type WatchFolder,
} from "@namarr/db";
import { type FSWatcher, watch } from "chokidar";
import { automaticConfig } from "./automation.server.ts";
import type { EventBus } from "./events.server.ts";
import type { JobService } from "./jobs.server.ts";

/** Endings of files still being written by a download client. */
export const TEMP_ENDINGS = [".part", ".!qb", ".tmp", ".crdownload", ".partial", ".aria2"];

/** `music`: audio files are what a watch folder waits for; `video` (default): video files. */
export function isCandidate(file: string, media: MediaType = "video"): boolean {
  const lower = file.toLowerCase();
  if (TEMP_ENDINGS.some((e) => lower.endsWith(e))) return false;
  if (/(^|[\\/])(sample|@eadir)([\\/]|$)/i.test(file) || path.basename(file).startsWith(".")) return false;
  return (media === "music" ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS).includes(path.extname(lower).slice(1));
}

type Deps = {
  db: Db;
  bus: EventBus;
  jobs: JobService;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
};

/**
 * Watches the enabled folders. A file counts as finished once size and mtime were stable
 * for `stableSeconds` (chokidar's awaitWriteFinish). Finished files are batched per folder
 * into one watch job, so a season pack becomes one job, not ten.
 */
export class WatchService {
  private watchers = new Map<number, FSWatcher>();
  private pollers = new Map<number, ReturnType<typeof setInterval>>();
  private pending = new Map<number, { files: Map<string, number>; timer: ReturnType<typeof setTimeout> }>();
  /** Bumped by stop(): a catch-up of an older generation gives up. */
  private generation = 0;

  constructor(
    private readonly deps: Deps,
    private readonly batchMs = 5_000,
    private readonly pollMs = 30_000,
    private readonly isNetwork: (dir: string) => Promise<boolean> = isNetworkFolder,
  ) {}

  private reloading: Promise<void> = Promise.resolve();

  /** One after another: two at once would both start the folders, and one set could never be stopped. */
  reload(): Promise<void> {
    const run = this.reloading.then(() => this.restart());
    this.reloading = run.catch(() => {});
    return run;
  }

  private async restart(): Promise<void> {
    await this.stop();
    const generation = this.generation;
    for (const folder of listWatchFolders(this.deps.db)) {
      if (generation !== this.generation) return;
      if (folder.enabled) await this.start(folder);
    }
  }

  private async start(folder: WatchFolder) {
    const generation = this.generation;
    const poll = folder.options.poll || (await this.isNetwork(folder.path));
    if (generation !== this.generation) return;
    this.deps.log.info({ folder: folder.path, poll }, "Watch folder active");
    if (poll) return this.startPolling(folder, generation);
    // Before the watcher starts: a drive mounted while it does is noticed in the next round
    const mounted = await folderId(folder.path);
    if (generation !== this.generation) return;
    this.startWatching(folder);
    this.watchMount(folder, generation, mounted);
    void this.catchUp(folder, generation).catch((err) => this.deps.log.error({ err, folder: folder.path }, "Catch-up failed"));
  }

  /**
   * A drive mounted after the start covers the folder being watched, and the watcher goes on looking at the
   * empty one below. So check now and then whether another folder is at the path, and start anew if it is.
   */
  private watchMount(folder: WatchFolder, generation: number, mounted: string | undefined) {
    let busy = false;
    const look = async () => {
      if (busy) return; // a dead mount: the last round still waits
      busy = true;
      try {
        // In this order: a dead network mount answers the first question late, but it does
        const network = await this.isNetwork(folder.path);
        const now = network ? undefined : await folderId(folder.path);
        if (generation !== this.generation) return;
        if (!network && (now === undefined || now === mounted)) return;
        clearInterval(timer);
        const watcher = this.watchers.get(folder.id);
        this.watchers.delete(folder.id);
        await watcher?.close();
        if (generation === this.generation) await this.start(folder);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(
      () => void look().catch((err) => this.deps.log.error({ err, folder: folder.path }, "Watch folder error")),
      this.pollMs,
    );
    this.pollers.set(folder.id, timer);
  }

  /**
   * Network drives (NFS, SMB) do not report what another computer writes, so namarr looks itself. New is
   * what no job knows and what appeared after the watch folder was created, as in `catchUp`; it is taken
   * once its size and mtime stayed put. A file that was gone counts as new only if it changed: a drive
   * that was not mounted for a while must not turn everything on it into new downloads.
   */
  private startPolling(folder: WatchFolder, generation: number) {
    /**
     * `since`: unchanged since then; null: dealt with (taken, known or older than the watch folder).
     * `again`: the name was dealt with before, and now there is another file.
     */
    const seen = new Map<string, { size: number; mtime: number; since: number | null; gone: boolean; again: boolean }>();
    const created = folder.createdAt.getTime() - 2_000;
    let busy = false;
    const look = async () => {
      if (busy) return; // a slow drive: the last round is still running
      busy = true;
      try {
        const files = new Set((await listFiles(folder.path)).filter((f) => isCandidate(f, folder.options.media)));
        const known = [...files].some((f) => !seen.has(f)) ? knownSourcePaths(this.deps.db, folder.path) : undefined;
        const unlisted = unlistedSources(this.deps.db);
        const abandoned = abandonedSources(this.deps.db);
        for (const file of files) {
          const before = seen.get(file);
          // A job is about to look there: decide in a later round, when it is clear what it took.
          if (!before && isBelow(unlisted, file, folder.path)) continue;
          if (before && before.since === null && !before.gone) continue;
          const st = await fs.stat(file).catch(() => undefined);
          if (generation !== this.generation) return;
          if (!st) continue;
          const again = Boolean(before && (before.again || before.since === null));
          const now = { size: st.size, mtime: st.mtimeMs, gone: false, again };
          const same = before?.size === now.size && before.mtime === now.mtime;
          if (!before)
            seen.set(file, {
              ...now,
              since: known?.has(file) || isAbandoned(abandoned, file, folder.path, st) || st.ctimeMs < created ? null : Date.now(),
            });
          else if (!same) seen.set(file, { ...now, since: Date.now() });
          else if (before.since === null) before.gone = false;
          else if (Date.now() - before.since >= folder.stableSeconds * 1000) {
            before.since = null;
            // Renamed in the workbench while it waited here
            if (before.again || !knownSourcePaths(this.deps.db, folder.path).has(file)) this.detected(folder, file);
          }
        }
        for (const [file, state] of seen) {
          if (files.has(file)) continue;
          if (state.since === null) state.gone = true;
          else seen.delete(file);
        }
      } finally {
        busy = false;
      }
    };
    const round = () => void look().catch((err) => this.deps.log.error({ err, folder: folder.path }, "Watch folder error"));
    round();
    this.pollers.set(folder.id, setInterval(round, this.pollMs));
  }

  private startWatching(folder: WatchFolder) {
    const watcher = watch(folder.path, {
      ignoreInitial: true,
      ignored: (p, stats) => Boolean(stats?.isFile() && !isCandidate(p, folder.options.media)),
      awaitWriteFinish: { stabilityThreshold: folder.stableSeconds * 1000, pollInterval: 1000 },
      depth: 10,
    });
    watcher.on("add", (file) => this.detected(folder, file));
    watcher.on("error", (err) => this.deps.log.error({ err, folder: folder.path }, "Watch folder error"));
    this.watchers.set(folder.id, watcher);
  }

  /**
   * Files that arrived while the server was down: chokidar only reports changes from now on.
   * Taken are video files that no job knows yet and that appeared after the watch folder was
   * created (ctime), so an old backlog is left alone; that is what the workbench is for.
   * Files still being written are waited for until size and mtime stay put.
   */
  async catchUp(folder: WatchFolder, generation = this.generation): Promise<string[]> {
    const known = knownSourcePaths(this.deps.db, folder.path);
    const abandoned = abandonedSources(this.deps.db);
    // Some slack: file systems stamp ctime from a coarser clock than Date.now().
    const since = folder.createdAt.getTime() - 2_000;
    const candidates: { file: string; size: number; mtime: number }[] = [];
    for (const file of await listFiles(folder.path)) {
      if (!isCandidate(file, folder.options.media) || known.has(file)) continue;
      const st = await fs.stat(file).catch(() => undefined);
      if (st?.isFile() && st.ctimeMs >= since && !isAbandoned(abandoned, file, folder.path, st))
        candidates.push({ file, size: st.size, mtime: st.mtimeMs });
    }
    if (!candidates.length) return [];
    this.deps.log.info({ folder: folder.path, files: candidates.length }, "Watch folder: missed files found");

    const taken: string[] = [];
    let waiting = candidates;
    while (waiting.length && generation === this.generation) {
      await new Promise((r) => setTimeout(r, folder.stableSeconds * 1000));
      if (generation !== this.generation) break;
      const still: typeof waiting = [];
      const unlisted = unlistedSources(this.deps.db);
      const listed = knownSourcePaths(this.deps.db, folder.path);
      for (const c of waiting) {
        if (listed.has(c.file)) continue;
        if (isBelow(unlisted, c.file, folder.path)) {
          still.push(c);
          continue;
        }
        const st = await fs.stat(c.file).catch(() => undefined);
        if (!st) continue; // moved away meanwhile
        if (st.size === c.size && st.mtimeMs === c.mtime) {
          this.detected(folder, c.file);
          taken.push(c.file);
        } else still.push({ file: c.file, size: st.size, mtime: st.mtimeMs });
      }
      waiting = still;
    }
    return taken;
  }

  private detected(folder: WatchFolder, file: string) {
    if (!isCandidate(file, folder.options.media)) return;
    this.collect(folder.id, file, Date.now());
    this.deps.bus.emit({ type: "watch.detected", watchFolderId: folder.id, path: file });
    updateWatchFolder(this.deps.db, folder.id, { lastEventAt: new Date() });
  }

  private collect(folderId: number, file: string, since: number) {
    let batch = this.pending.get(folderId);
    if (!batch) {
      batch = { files: new Map(), timer: setTimeout(() => this.flush(folderId), this.batchMs) };
      this.pending.set(folderId, batch);
    }
    batch.files.set(file, since);
  }

  /** Creates the watch job for everything collected in this folder. */
  async flush(folderId: number): Promise<void> {
    const batch = this.pending.get(folderId);
    this.pending.delete(folderId);
    if (!batch?.files.size) return;
    clearTimeout(batch.timer);
    const folder = listWatchFolders(this.deps.db).find((f) => f.id === folderId);
    if (!folder) return;
    const settings = getSettings(this.deps.db);
    const generation = this.generation;
    for (const [file, since] of batch.files) {
      // Meanwhile a job that a restart interrupted has gone on with it: wait for what becomes of it.
      if (isBeingHandled(this.deps.db, file)) {
        batch.files.delete(file);
        // After a stop, the catch-up of the next start finds it
        if (generation === this.generation) this.collect(folderId, file, since);
        continue;
      }
      if (handledSince(this.deps.db, file, since)) {
        batch.files.delete(file);
        continue;
      }
      // Put back by an undo: not a new download.
      const st = await fs.stat(file).catch(() => undefined);
      if (st && restoredByUndo(this.deps.db, file, st)) batch.files.delete(file);
    }
    // One job per release folder (or per loose file), so folder context stays intact.
    const roots = new Set([...batch.files.keys()].map((f) => (path.dirname(f) === folder.path ? f : topFolder(folder.path, f))));
    for (const root of roots) {
      try {
        await this.deps.jobs.create({
          paths: [root],
          kind: "watch",
          watchFolderId: folder.id,
          config: automaticConfig(settings, folder, {
            // The watch folder's own folders first, then the default libraries.
            targets: resolveTargets(settings, folder.targets),
            autoThreshold: folder.autoThreshold,
          }),
        });
      } catch (err) {
        this.deps.log.error({ err, root }, "Could not create watch job");
      }
    }
  }

  async stop(): Promise<void> {
    this.generation++;
    await Promise.all([...this.watchers.values()].map((w) => w.close()));
    this.watchers.clear();
    for (const poller of this.pollers.values()) clearInterval(poller);
    this.pollers.clear();
    for (const b of this.pending.values()) clearTimeout(b.timer);
    this.pending.clear();
  }
}

/** Which folder is at the path right now; another one after a mount or when it was made anew. */
const folderId = (dir: string): Promise<string | undefined> =>
  fs.stat(dir).then(
    (st) => `${st.dev}:${st.ino}`,
    () => undefined,
  );

/** File systems of another machine (statfs `f_type`, linux/magic.h): NFS, SMB, CIFS, SMB2, 9p, Ceph. */
const NETWORK_TYPES = new Set([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x01021997, 0x00c36400]);
/** Some runtimes hand out the 32-bit type signed. */
export const isNetworkType = (type: number): boolean => NETWORK_TYPES.has(type >>> 0);

async function isNetworkFolder(dir: string): Promise<boolean> {
  if (process.platform !== "linux") return false;
  // A dead network mount does not answer at all: that is one, too.
  const late = new Promise<true>((resolve) => setTimeout(resolve, 2_000, true).unref());
  const type = fs.statfs(dir).then(
    (st) => isNetworkType(Number(st.type)),
    () => false,
  );
  return Promise.race([type, late]);
}

/** All files below `dir`, without hidden folders and Synology's @eaDir. */
async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "@eaDir") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full)));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/** Itself, or below the release folder of a job that has not listed its files yet. */
function isBelow(sources: Set<string>, file: string, root: string): boolean {
  for (let p = file; p !== root && p !== path.dirname(p); p = path.dirname(p)) if (sources.has(p)) return true;
  return false;
}

/** Below a job that was given up, and there before that. */
function isAbandoned(sources: Map<string, number>, file: string, root: string, st: { ctimeMs: number }): boolean {
  return isBelow(new Set([...sources].filter(([, until]) => st.ctimeMs <= until).map(([source]) => source)), file, root);
}

/** What lay in a watch folder before it was one, and no job has taken yet: new files only, says `catchUp`. */
export async function existingFiles(db: Db, folder: WatchFolder): Promise<string[]> {
  const known = knownSourcePaths(db, folder.path);
  return (await listFiles(folder.path)).filter((f) => isCandidate(f, folder.options.media) && !known.has(f));
}

function topFolder(root: string, file: string): string {
  const first = path.relative(root, file).split(path.sep)[0]!;
  return path.join(root, first);
}
