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
import { episodesOf } from "~/lib/library-copies";
import type { EventBus } from "./events.server.ts";
import { BUSY, driveThere, isFilledFolder } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { addFromCheck, isSureItem, libraryFolders, proposedName } from "./library.server.ts";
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

/** A link whose target is not there counts as unreadable: its drive may be away, and the link is still there. */
const statOf = (file: string): Promise<Stats | "missing" | "unreadable"> =>
  fs.stat(file).catch(async (e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") return "unreadable" as const;
    const link = await fs.lstat(file).then(
      (s) => s.isSymbolicLink(),
      () => false,
    );
    return link ? ("unreadable" as const) : ("missing" as const);
  });

/** The folder that stands for a film or show: the one of the file, or above its season or disc folders. */
function homeOf(root: string, file: string): string {
  let dir = path.dirname(file);
  while (dir !== root && isPartFolder(path.basename(dir))) dir = path.dirname(dir);
  return dir;
}

/** How many library files each folder below `root` holds, and how many of them are the title's. */
function countByFolder(root: string, files: LibraryFileRow[], titleId: number) {
  const counts = new Map<string, { all: number; mine: number }>();
  for (const file of files) {
    if (!isInside(file.path, root)) continue;
    for (let dir = path.dirname(file.path); ; dir = path.dirname(dir)) {
      const count = counts.get(dir) ?? { all: 0, mine: 0 };
      count.all++;
      if (file.titleId === titleId) count.mine++;
      counts.set(dir, count);
      if (dir === root || dir === path.dirname(dir)) break;
    }
  }
  return counts;
}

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

/**
 * The item as one of this title, if it reads like the title's files in the same folder and like no other title's there.
 * So a new episode goes where the user put its neighbours, also by hand. Undefined: the match decides.
 */
function asNeighbour(item: JobItem, title: LibraryTitleRow, root: string, all: LibraryFileRow[]): JobItem | undefined {
  const parsed = item.parsedJson as Parsed;
  const name = parsed.title?.toLowerCase();
  if (!name) return undefined;
  const home = homeOf(root, item.sourcePath);
  const owners = new Set<number>();
  for (const file of all) {
    if (!isInside(file.path, home) || homeOf(root, file.path) !== home) continue;
    const other = parsedUnder(root, file.path);
    if (other.title?.toLowerCase() === name && (!other.year || !parsed.year || other.year === parsed.year)) owners.add(file.titleId);
  }
  if (owners.size !== 1 || !owners.has(title.id)) return undefined;

  const match = item.matchJson;
  const numbered = parsed.season !== undefined && parsed.episodes.length > 0;
  if (title.kind === "series" ? !numbered : parsed.episodes.length > 0) return undefined;
  const episodes = match?.episodes.length ? match.episodes : parsed.episodes.map((episode) => ({ season: parsed.season!, episode }));
  return {
    ...item,
    // The name it would get was made for another title
    targetPath: null,
    matchJson: {
      alternatives: [],
      confidence: 1,
      reasons: [],
      ...match,
      episodes: title.kind === "series" ? episodes : [],
      best: {
        provider: title.provider,
        id: title.externalId,
        kind: title.kind,
        title: title.title,
        year: title.year ?? undefined,
        seasonsAsEntries: title.seasonsAsEntries,
      },
    },
  };
}

/** Whether a name reads episodes, and not the very ones of the entry. A name without a season agrees with any. */
function namesOtherEpisodes(parsed: Parsed, file: LibraryFileRow): boolean {
  const held = episodesOf(file);
  if (!parsed.episodes.length || !held.length) return false;
  const named = new Set(parsed.episodes.map((e) => `${parsed.season ?? file.season}x${e}`));
  return named.size !== held.length || !held.every((key) => named.has(key));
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

  /** Whether an entry that was missing still is: its file away, its drive there, and nobody else at its path. */
  private async stillGone(file: LibraryFileRow): Promise<boolean> {
    const { db } = this.deps;
    const missing = (await statOf(file.path)) === "missing" && (await driveThere(getSettings(db), file.path));
    // Looked up last: nothing comes between this answer and the change
    return missing && getLibraryFileByPath(db, file.path)?.id === file.id;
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
    // One pass over the library, however many files and folders it has
    const counts = countByFolder(root.real, all, title.id);
    for (const file of files) {
      const dir = homeOf(root.real, file.path);
      const held = counts.get(dir)!;
      (dir !== root.real && held.mine > held.all - held.mine ? own : shared).add(dir);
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
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "@eaDir" && !counts.has(sub)) await take(sub, true, false);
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

    const library = listLibraryFiles(db);
    for (const { found: f, items, job } of jobs) {
      for (const item of items) {
        const parsed = item.parsedJson as Parsed | null;
        // Gone again meanwhile, or somebody else put it into the library
        if (!parsed || getLibraryFileByPath(db, item.sourcePath) || typeof (await statOf(item.sourcePath)) === "string") continue;
        // Written differently on a drive that does not tell the two apart: the old name still answers
        const twin = await sameFileAs(library, item.sourcePath);
        if (twin) {
          moveLibraryFilePath(db, twin.path, item.sourcePath, twin.wrongTarget);
          if (twin.titleId === title.id) outcome.renamed++;
          continue;
        }

        const match = item.matchJson?.best;
        const sure = isSureItem(item);
        const ours = sure && match?.provider === title.provider && match.id === title.externalId;
        const sameSize = [...gone.values()].filter((g) => g.size === item.size);
        const before = sameSize.find((g) => readAlike(parsedUnder(f.root.real, g.path), parsed));
        if (before && (await this.stillGone(before))) {
          // Only the name or place changed: the entry goes with it, with all that was decided about it
          const owner = getLibraryTitle(db, before.titleId)!;
          const right = sure && match?.id === owner.externalId;
          const proposed = right ? proposedName(item) : null;
          moveLibraryFilePath(db, before.path, item.sourcePath, proposed !== item.sourcePath ? proposed : null);
          gone.delete(before.id);
          if (before.titleId === title.id) outcome.renamed++;
          continue;
        }

        const neighbour = ours ? undefined : asNeighbour(item, title, f.root.real, library);
        // The same size as the one file of this title that is missing: this one, under a name that says nothing
        const mine = sameSize.filter((g) => g.titleId === title.id);
        // Unless the new name says other episodes: the old numbers would stay with the file
        const other = mine[0] !== undefined && namesOtherEpisodes(parsed, mine[0]);
        if (!sure && !neighbour && !other && mine.length === 1 && (await this.stillGone(mine[0]!))) {
          moveLibraryFilePath(db, mine[0]!.path, item.sourcePath, null);
          gone.delete(mine[0]!.id);
          outcome.renamed++;
          continue;
        }

        const added = sure || neighbour ? addFromCheck(db, job, neighbour ?? item, f.root.real, now, true) : undefined;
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
        const renamed = mine[0];
        if (renamed && !outcome.noSource && (await this.stillGone(renamed))) {
          removeLibraryFileByPath(db, renamed.path);
          gone.delete(renamed.id);
          outcome.renamed++;
        } else outcome.added++;
      }
    }

    // A new file nothing could be asked about may be one of these under another name
    if (!outcome.noSource) {
      for (const file of gone.values()) {
        // Asked again: recognizing the new files can take minutes, and it may be back
        if (file.titleId !== title.id || !(await this.stillGone(file))) continue;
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
