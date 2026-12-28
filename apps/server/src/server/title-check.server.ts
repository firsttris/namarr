import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isInside, isPartFolder, type Parsed, parse, realpathOrName, scan, titleSimilarity } from "@namarr/core";
import {
  allItems,
  type Db,
  getJob,
  getLibraryFileByPath,
  getLibraryTitle,
  getSettings,
  type Job,
  type JobItem,
  type LibraryFileRow,
  type LibraryTitleRow,
  lastCheck,
  listLibraryFiles,
  moveLibraryFilePath,
  removeLibraryFileByPath,
  setFileSize,
} from "@namarr/db";
import type { EventBus } from "./events.server.ts";
import { BUSY, driveThere, isFilledFolder } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { addFromCheck, isSureItem, libraryFolders } from "./library.server.ts";
import { checkConfig } from "./library-check.server.ts";

/** What reading a title's files again came to, in numbers of files. */
export type TitleCheckOutcome = {
  added: number;
  renamed: number;
  removed: number;
  /** Same name, another size. */
  changed: number;
  /** New files here that belong to another title. */
  elsewhere: number;
  /** New files that nothing sure was found for. */
  unrecognized: number;
  /** Not to be seen, but the drive or folder may just be away: they stay. */
  unreachable: number;
  /** The source did not answer for a new file: nothing was removed. */
  noSource: boolean;
};

export type TitleCheckState =
  | { status: "idle" }
  | { status: "running" }
  /** A check of the whole folder is running and will see these files. */
  | { status: "folderBusy" }
  | { status: "done"; at: number; outcome: TitleCheckOutcome }
  | { status: "failed"; at: number; error: string };

type Deps = {
  db: Db;
  bus: EventBus;
  jobs: Pick<JobService, "create">;
  log: { warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  changed?: (titleIds: number[]) => void;
  refreshSeries: (titleId: number) => Promise<unknown>;
  /** How often it is looked whether the analysis of the new files is done. */
  pollMs?: number;
};

/** A library folder that holds files of the title. */
type Root = { folder: string; real: string };

type Found = {
  root: Root;
  /** New files, not in the library yet. */
  fresh: string[];
  /** Library files, of any title, that are not where they were. */
  gone: LibraryFileRow[];
};

const statOf = (file: string): Promise<Stats | "missing" | "unreadable"> =>
  fs.stat(file).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" || e.code === "ENOTDIR" ? "missing" : "unreadable"));

/** The same film or episodes by the name, whatever else the two names say. A year only one of them has is no difference. */
const readAlike = (a: Parsed, b: Parsed) =>
  JSON.stringify([a.title?.toLowerCase(), a.season, a.episodes, a.part, a.edition]) ===
    JSON.stringify([b.title?.toLowerCase(), b.season, b.episodes, b.part, b.edition]) &&
  (a.year === undefined || b.year === undefined || a.year === b.year);

/** The entry whose path differs from `file` only in capital letters and leads to the very same file. */
async function sameFileAs(rows: LibraryFileRow[], file: string): Promise<LibraryFileRow | undefined> {
  const row = rows.find((r) => r.path !== file && r.path.toLowerCase() === file.toLowerCase());
  if (!row) return undefined;
  const [a, b] = await Promise.all([statOf(row.path), statOf(file)]);
  return typeof a !== "string" && typeof b !== "string" && a.ino === b.ino && a.dev === b.dev ? row : undefined;
}

const parsedUnder = (root: string, file: string) => parse(path.join(path.basename(root), path.relative(root, file)));

/**
 * Reads the files of one title again: its folders are looked into, new files are recognized like in the check of the
 * library folder, and what is gone leaves the library. It moves nothing on the disk. A file that is still where it was
 * keeps its entry as it is, so what the user decided about the title stays.
 */
export class TitleChecks {
  private readonly states = new Map<number, TitleCheckState>();
  private readonly running = new Map<number, Promise<void>>();

  constructor(private readonly deps: Deps) {}

  state(titleId: number): TitleCheckState {
    return this.states.get(titleId) ?? { status: "idle" };
  }

  /** Starts in the background; a second call while it runs changes nothing. */
  async start(titleId: number): Promise<TitleCheckState> {
    if (this.running.has(titleId)) return this.state(titleId);
    if (!getLibraryTitle(this.deps.db, titleId)) throw new Error("Title not found");
    if (this.folderBusy(titleId)) {
      this.states.set(titleId, { status: "folderBusy" });
      return this.state(titleId);
    }
    this.states.set(titleId, { status: "running" });
    const work = this.run(titleId)
      .then((outcome) => void this.states.set(titleId, { status: "done", at: Date.now(), outcome }))
      .catch((err: Error) => {
        this.deps.log.error({ err, titleId }, "Reading the files of a title again failed");
        this.states.set(titleId, { status: "failed", at: Date.now(), error: err.message });
      })
      .finally(() => this.running.delete(titleId));
    this.running.set(titleId, work);
    return this.state(titleId);
  }

  /** Waits until everything that was started is done (tests). */
  async idle(): Promise<void> {
    await Promise.all(this.running.values());
  }

  private folderBusy(titleId: number): boolean {
    const { db } = this.deps;
    const files = listLibraryFiles(db, titleId);
    return libraryFolders(getSettings(db)).some((folder) => {
      const last = lastCheck(db, folder.path);
      return last && BUSY.includes(last.status) && files.some((f) => isInside(f.path, last.sourcePaths[0]!));
    });
  }

  private async run(titleId: number): Promise<TitleCheckOutcome> {
    const { db } = this.deps;
    const title = getLibraryTitle(db, titleId)!;
    const outcome: TitleCheckOutcome = {
      added: 0,
      renamed: 0,
      removed: 0,
      changed: 0,
      elsewhere: 0,
      unrecognized: 0,
      unreachable: 0,
      noSource: false,
    };
    const found = await this.look(title, outcome);
    const jobs: { found: Found; items: JobItem[]; job: Job }[] = [];
    for (const f of found) {
      if (!f.fresh.length) continue;
      const job = await this.analyze(title, f);
      jobs.push({ found: f, job, items: allItems(db, job.id) });
    }
    await this.apply(title, found, jobs, outcome);
    return outcome;
  }

  /** What the disk says about the title's folders. */
  private async look(title: LibraryTitleRow, outcome: TitleCheckOutcome): Promise<Found[]> {
    const { db } = this.deps;
    const settings = getSettings(db);
    const all = listLibraryFiles(db);
    const own = all.filter((f) => f.titleId === title.id);
    const folders = await Promise.all(libraryFolders(settings).map(async (f) => ({ folder: f.path, real: await realpathOrName(f.path) })));
    folders.sort((a, b) => b.real.length - a.real.length);
    const rootOf = (file: string) => folders.find((r) => isInside(file, r.real));
    const roots = new Map<string, { root: Root; files: LibraryFileRow[] }>();
    for (const file of own) {
      const root = rootOf(file.path);
      // Its library folder was taken out of the settings
      if (!root) outcome.unreachable++;
      else roots.set(root.real, { root, files: [...(roots.get(root.real)?.files ?? []), file] });
    }

    const found: Found[] = [];
    for (const { root, files } of roots.values()) {
      if (!(await isFilledFolder(root.real))) {
        outcome.unreachable += files.length;
        continue;
      }
      const gone: LibraryFileRow[] = [];
      for (const file of files) {
        const stat = await statOf(file.path);
        if (stat === "missing" && (await driveThere(settings, file.path))) gone.push(file);
        else if (typeof stat === "string") outcome.unreachable++;
        else if (stat.size !== file.size) {
          setFileSize(db, file.path, stat.size);
          outcome.changed++;
        }
      }
      const fresh = await this.newFiles(title, root, files, gone, all);
      // Of other titles only to know a renamed file from a new one: they are never removed here
      const places = new Set(fresh.map((f) => path.dirname(f)));
      for (const file of all) {
        if (file.titleId !== title.id && places.has(path.dirname(file.path)) && (await statOf(file.path)) === "missing") gone.push(file);
      }
      found.push({ root, fresh, gone });
    }
    return found;
  }

  /**
   * Video files the library does not know, where this title's files are. A folder that is mostly the title's own is
   * taken as a whole. In one it shares with others (the library folder itself) only what reads like this title counts.
   */
  private async newFiles(
    title: LibraryTitleRow,
    root: Root,
    files: LibraryFileRow[],
    gone: LibraryFileRow[],
    all: LibraryFileRow[],
  ): Promise<string[]> {
    const known = new Set(all.map((f) => f.path));
    const own = new Set<string>();
    const shared = new Set<string>();
    for (const file of files) {
      let dir = path.dirname(file.path);
      while (dir !== root.real && isPartFolder(path.basename(dir))) dir = path.dirname(dir);
      const below = all.filter((f) => isInside(f.path, dir));
      const mine = below.filter((f) => f.titleId === title.id).length;
      (dir !== root.real && mine > below.length - mine ? own : shared).add(dir);
    }
    // Something is missing: it may have gone to a new folder, or its folder may have another name now
    const searched = new Set(gone.length ? [...shared, root.real] : shared);

    const sizes = new Set(gone.map((f) => f.size));
    const names = [title.title, ...files.map((f) => parsedUnder(root.real, f.path).title ?? "")].filter(Boolean);
    const looksLike = (file: string) => {
      const parsed = parsedUnder(root.real, file);
      if (title.year && parsed.year && Math.abs(parsed.year - title.year) > 1) return false;
      return Boolean(parsed.title) && names.some((n) => titleSimilarity(n, parsed.title!) >= 0.85);
    };

    const fresh = new Set<string>();
    const take = async (dir: string, recursive: boolean, every: boolean) => {
      // A folder that is not there any more has nothing new
      if (typeof (await statOf(dir)) === "string") return;
      for (const f of (await scan(dir, { recursive })).files) {
        if (known.has(f.path) || !(every || sizes.has(f.size) || looksLike(f.path))) continue;
        fresh.add(f.path);
      }
    };
    for (const dir of own) await take(dir, true, true);
    for (const dir of searched) {
      await take(dir, false, false);
      if (!gone.length) continue;
      for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const sub = path.join(dir, entry.name);
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "@eaDir" && !all.some((f) => isInside(f.path, sub)))
          await take(sub, true, false);
      }
    }
    return [...fresh].sort();
  }

  /** Recognizes the new files like the check of their folder does, and waits for it. */
  private async analyze(title: LibraryTitleRow, { root, fresh }: Found): Promise<Job> {
    const { db, jobs, pollMs = 100 } = this.deps;
    const settings = getSettings(db);
    const created = await jobs.create({
      paths: fresh,
      config: {
        ...checkConfig(settings, root.real, root.folder),
        titleCheck: title.id,
        order: title.order,
        // The source the title is from, or new episodes would make a second entry of it
        ...(title.kind === "series" ? { provider: title.provider } : {}),
        language: settings.language,
      },
    });
    for (;;) {
      const job = getJob(db, created.id);
      if (!job) throw new Error("The check was deleted");
      if (job.status === "failed") throw new Error(job.error ?? "The check failed");
      if (job.status === "cancelled") throw new Error("The check was cancelled");
      if (!BUSY.includes(job.status)) return job;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  /** Writes what was found into the library: first what is new, so that no title is left without a file in between. */
  private async apply(
    title: LibraryTitleRow,
    found: Found[],
    jobs: { found: Found; items: JobItem[]; job: Job }[],
    outcome: TitleCheckOutcome,
  ): Promise<void> {
    const { db } = this.deps;
    const now = new Date();
    const gone = new Map(found.flatMap((f) => f.gone.map((file) => [file.id, file] as const)));
    outcome.noSource = jobs.some((j) => j.items.some((i) => i.matchJson?.sourceFailed));
    const touched = new Set<number>([title.id]);
    const series = new Set<number>();

    for (const { found: f, items, job } of jobs) {
      for (const item of items) {
        const parsed = item.parsedJson as Parsed | null;
        // Gone again meanwhile, or somebody else put it into the library
        if (!parsed || getLibraryFileByPath(db, item.sourcePath) || typeof (await statOf(item.sourcePath)) === "string") continue;
        const sure = isSureItem(item);
        // Written differently on a drive that does not tell the two apart: the old name still answers
        const twin = await sameFileAs(listLibraryFiles(db), item.sourcePath);
        if (twin) {
          moveLibraryFilePath(db, twin.path, item.sourcePath, twin.wrongTarget);
          if (twin.titleId === title.id) outcome.renamed++;
          continue;
        }

        const before = [...gone.values()].find((g) => g.size === item.size && readAlike(parsedUnder(f.root.real, g.path), parsed));
        if (before) {
          // Only the name or place changed: the entry goes with it, with all that was decided about it
          const owner = getLibraryTitle(db, before.titleId)!;
          const same = sure && item.matchJson?.best?.id === owner.externalId;
          moveLibraryFilePath(db, before.path, item.sourcePath, same && item.targetPath !== item.sourcePath ? item.targetPath : null);
          gone.delete(before.id);
          if (before.titleId === title.id) outcome.renamed++;
          continue;
        }

        const added = sure ? addFromCheck(db, job, item, f.root.real, now, true) : undefined;
        if (!added) {
          if (!sure) outcome.unrecognized++;
          continue;
        }
        touched.add(added.title.id);
        if (added.title.kind === "series") series.add(added.title.id);
        if (added.title.id !== title.id) {
          outcome.elsewhere++;
          continue;
        }
        // The same file under a name that says something else: renamed, not one more and one less
        const renamed = [...gone.values()].find((g) => g.titleId === title.id && g.size === item.size);
        if (renamed && !outcome.noSource) {
          removeLibraryFileByPath(db, renamed.path);
          gone.delete(renamed.id);
          outcome.renamed++;
        } else outcome.added++;
      }
    }

    // A new file nothing could be asked about may be one of these under another name
    if (!outcome.noSource) {
      for (const file of gone.values()) {
        if (file.titleId !== title.id) continue;
        removeLibraryFileByPath(db, file.path);
        outcome.removed++;
      }
    }

    const moved = outcome.added + outcome.renamed + outcome.removed + outcome.changed + outcome.elsewhere;
    if (!moved) return;
    this.deps.changed?.([...touched].filter((id) => getLibraryTitle(db, id)));
    this.deps.bus.emit({ type: "library.updated" });
    for (const id of series) {
      await this.deps.refreshSeries(id).catch((err) => this.deps.log.warn({ err, titleId: id }, "Library episode refresh failed"));
    }
    if (series.size) this.deps.bus.emit({ type: "library.updated" });
  }
}
