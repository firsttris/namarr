import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type ConflictPolicy,
  exists,
  isInside,
  isUnchanged,
  type MatchResult,
  type MetadataProvider,
  msg,
  type OperationRecord,
  type ProbeInfo,
  pathKey,
  type RecordedAction,
  realpathOrName,
  subtitleLanguage,
  type Unpacker,
  VIDEO_EXTENSIONS,
} from "@namarr/core";
import type { restoreTags, writeTags } from "@namarr/core/tags";
import {
  allowedRoots,
  type Db,
  downloadOf,
  insertOperation,
  type Job,
  type JobConfig,
  type JobItem,
  type LibraryRestore,
  type Operation,
  type Replacement,
  type Settings,
  type SubtitleSettings,
  setStep,
} from "@namarr/db";
import type { AcoustId, AcoustIdOptions, CoverArtProvider, OpenSubtitles } from "@namarr/providers";
import type { EventBus } from "./events.server.ts";
import type { InboxEntry, InboxSummary, JobSummary } from "./notify.server.ts";
import type { ProviderChoice } from "./providers.server.ts";

// What the parts of the job service share.

export type JobServiceDeps = {
  db: Db;
  bus: EventBus;
  /** `series` is the job's series source (unset uses the setting); `media: "music"` the music source. */
  provider: (settings: Settings, choice?: ProviderChoice) => MetadataProvider | undefined;
  log: { info: (o: object | string, msg?: string) => void; error: (o: object | string, msg?: string) => void };
  notify?: (settings: Settings, summary: JobSummary) => Promise<void>;
  /** Files of a watch or hook job went into the inbox. */
  notifyInbox?: (settings: Settings, summary: InboxSummary) => Promise<void>;
  /** Files of a job are renamed. */
  renamed?: (itemIds: number[]) => void;
  /** A library check job finished analysis. */
  onCheckDone?: (jobId: number) => void;
  /** Operations were undone. */
  onUndone?: (
    ops: {
      fromPath: string;
      toPath: string;
      restore?: LibraryRestore | null;
      converted?: boolean;
      restored?: string;
      entry?: Replacement["entry"];
    }[],
  ) => void;
  /** Undo brought back the old version of videos whose tracks were removed. */
  onVersionsRestored?: (files: string[]) => void;
  /** Music: the source of covers, and how tags are written (tests stop it in the middle). */
  coverArt?: Pick<CoverArtProvider, "front">;
  writeTags?: typeof writeTags;
  restoreTags?: typeof restoreTags;
  /** A Quasarr import job finished renaming. */
  /** Quasarr's paths as namarr sees them. */
  mapQuasarrPath?: (file: string) => string;
  onQuasarrJobDone?: (quasarrDownloadId: string) => void;
  /** Container metadata (ffprobe); undefined when unavailable. */
  probe?: (file: string) => Promise<ProbeInfo | undefined>;
  /** OpenSubtitles, for videos whose name does not do. */
  identify?: (access: SubtitleSettings) => Pick<OpenSubtitles, "identify">;
  /** AcoustID, for music that neither tags nor names tell. */
  acoustId?: AcoustIdSource;
  /** 7-Zip, for jobs that look into archives. */
  unpacker?: Pick<Unpacker, "list" | "source" | "compare">;
  /** After this time a watch job whose files could not be read is tried again, then after twice as long and so on. */
  retryAfterMs?: number;
};

export type AcoustIdSource = (access: Pick<AcoustIdOptions, "apiKey" | "userKey" | "signal">) => Pick<AcoustId, "identify">;

export const JOB_BUSY = msg("jobs_error_running");
export const JOB_WAITS = msg("jobs_error_waitingForDrive");
export const JOB_NOT_FOUND = msg("jobs_error_notFound");
export const NO_PROVIDER = msg("jobs_error_noProvider");
export const CHOSEN = msg("jobs_reason_chosenManually");
export const ALWAYS_REVIEW = msg("jobs_reason_alwaysReview");
/** Names the file at the target: an approval counts for that one only. */
export const otherPart = (file: string) => msg("jobs_reason_otherPart", { file });
export const isOtherPartReason = (reason: string) => reason.includes('"jobs_reason_otherPart"');

/** Its season or running time is in doubt (`job-doubts.server.ts`): only the user lets it go. */
export const isDoubtReason = (reason: string) => reason.includes('"jobs_doubt_');

export const NO_MATCH = msg("matcher_reason_noMatch");
/** What AcoustID says beside the match: on its own no reason to wait. */
export const isNoteReason = (reason: string) => reason.includes('"matcher_reason_heardToo"') || reason.includes('"providers_acoustid_');

/** Whether the policy puts a file in the place of an existing one. */
export const replacesFiles = (policy: ConflictPolicy) => policy === "overwrite" || policy === "keep-better";

/** Thrown for user errors; the message is shown in the UI. */
export class JobError extends Error {
  override name = "JobError";
}

export type StoredMatch = MatchResult;

/** "The Matrix (1999)" */
export const titleOf = ({ title, year }: { title: string; year?: number }) => (year ? `${title} (${year})` : title);

/**
 * An archive that could not be read, or whose video lies unpacked next to it: noted in the job so that the user
 * sees it and nobody looks at it again and again, but there is nothing to rename. It has no parsed name.
 */
export const isNote = (item: Pick<JobItem, "parsedJson">): boolean => !item.parsedJson;

/** The job is being analysed or run: nothing about it may change. */
export const BUSY: Job["status"][] = ["pending", "scanning", "matching", "previewing", "executing"];

/** File system calls at once over all items: 50 000 at the same time would choke NFS and SMB. */
export const FS_CONCURRENCY = 32;

/**
 * Up to where emptied folders go after a move (exclusive). A folder chosen in the workbench stays; a
 * release folder from a watch folder or a download client goes too, or it would stay in the
 * downloads forever. A folder from the settings never goes. Per file: a job can have several sources.
 */
export async function cleanupStop(
  job: Pick<Job, "kind" | "sourcePaths">,
  file: string,
  settings: Pick<Settings, "folders">,
): Promise<string> {
  const source = job.sourcePaths.find((p) => file === p || file.startsWith(p + path.sep));
  if (!source || source === file) return path.dirname(file);
  // By real path, not by name: source paths have their symlinks resolved, the settings keep the name
  // the user gave. On Fedora Atomic /home is a symlink to /var/home, so one folder has two names.
  const roots = await Promise.all(allowedRoots(settings).map(realpathOrName));
  const stop = job.kind === "manual" || roots.includes(await realpathOrName(source)) ? source : path.dirname(source);
  // A folder from the settings between the file and the stop would be emptied and removed too.
  const inner = roots.filter((r) => r !== stop && isInside(r, stop) && isInside(file, r));
  return inner.reduce((deepest, r) => (r.length > deepest.length ? r : deepest), stop);
}

/** A folder with something in it: a drive that is not mounted leaves an empty one, or none. */
export async function isFilledFolder(folder: string): Promise<boolean> {
  try {
    const dir = await fs.opendir(folder);
    try {
      return (await dir.read()) !== null;
    } finally {
      await dir.close();
    }
  } catch {
    return false;
  }
}

/**
 * Whether a file that is not to be seen is gone, and not just its drive: its library folder is there, and so is the
 * nearest folder below it that still exists. A drive mounted in a subfolder is told by the empty folder it leaves; if
 * that goes too, it looks like a deleted title.
 */
export async function driveThere(settings: Pick<Settings, "folders">, file: string): Promise<boolean> {
  const roots = allowedRoots(settings);
  const deepest = (names: string[]) => names.filter((r) => isInside(file, r)).sort((a, b) => b.length - a.length)[0];
  // Jobs know their files by the real path, the settings the name the user gave. Asked only if needed: a drive may hang
  const root = deepest(roots) ?? deepest(await Promise.all(roots.map((r) => realpathOrName(r))));
  let folder = path.dirname(file);
  // No library folder, or a link to a drive that is away: only its own folder can tell
  if (!root) return isFilledFolder(folder);
  if (!(await isFilledFolder(root))) return false;
  while (folder !== root && isInside(folder, root) && !(await exists(folder).catch(() => true))) folder = path.dirname(folder);
  return isFilledFolder(folder);
}

export const movesOf = (i: { source: string; target?: string; companions: { from: string; to: string }[] }) => [
  ...(i.target ? [{ from: i.source, to: i.target }] : []),
  ...i.companions.filter((c) => c.to),
];

/** Names that files of a job give up. On most drives of a NAS or a Mac, `e01.mkv` and `E01.mkv` are the same one. */
export class Leaving {
  private readonly names = new Map<string, string[]>();

  add(file: string) {
    this.names.set(pathKey(file), [...(this.names.get(pathKey(file)) ?? []), file]);
  }

  async has(target: string): Promise<boolean> {
    for (const file of this.names.get(pathKey(target)) ?? []) {
      if (file === target) return true;
      const [a, b] = await Promise.all([fs.lstat(file).catch(() => undefined), fs.lstat(target).catch(() => undefined)]);
      if (a && b && a.ino === b.ino && a.dev === b.dev) return true;
    }
    return false;
  }
}

export const toRecord = (o: Operation): OperationRecord => ({
  action: o.action as RecordedAction,
  from: o.fromPath,
  to: o.toPath,
  size: o.size,
  inode: o.inode,
  backup: o.backupPath ?? undefined,
  createdDirs: o.createdDirs,
  digest: o.digest ?? undefined,
  along: o.along ?? undefined,
  shift: o.shift ?? undefined,
  removed: o.removed ?? undefined,
});

/** What an inbox notification tells about one file: the match (title, year, episode) and why it waits. */
export function inboxEntry(item: Pick<JobItem, "id" | "sourcePath" | "matchJson" | "parsedJson">, reason: string): InboxEntry {
  const best = item.matchJson?.best;
  const episodes = item.matchJson?.episodes ?? [];
  const pad = (n: number) => String(n).padStart(2, "0");
  // Episode unknown at the provider: the numbers the name gives, like the formatter does.
  const season = episodes[0]?.season ?? item.parsedJson?.season;
  const numbers = episodes.length ? episodes.map((e) => e.episode) : (item.parsedJson?.episodes ?? []);
  const track = item.matchJson?.track;
  const episode =
    best?.kind === "series" && season !== undefined && numbers.length
      ? `S${pad(season)}${numbers.map((n) => `E${pad(n)}`).join("")}`
      : best?.kind === "album" && track
        ? `${(best.discCount ?? 1) > 1 ? `${track.disc}-` : ""}${pad(track.position)}`
        : undefined;
  return {
    itemId: item.id,
    file: path.basename(item.sourcePath),
    ...(best ? { title: best.title, ...(best.year ? { year: best.year } : {}) } : {}),
    ...(episode ? { episode } : {}),
    reason,
  };
}

/** Subtitles namarr downloaded for a video and nobody changed since; the user's own are not among them. */
export async function fetchedFor(db: Db, video: string): Promise<string[]> {
  const dir = path.dirname(video);
  const found: string[] = [];
  for (const name of await fs.readdir(dir)) {
    const file = path.join(dir, name);
    const digest = isSubtitleOf(video, file) ? downloadOf(db, file)?.digest : undefined;
    if (digest && (await isUnchanged(file, digest))) found.push(file);
  }
  return found;
}

export const isVideo = (file: string) => VIDEO_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase());

/** Whether another video of the same name lies next to this one (`Film.mp4` and `Film.mkv`). */
export async function hasTwin(video: string): Promise<boolean> {
  const stem = path.parse(video).name;
  const names = await fs.readdir(path.dirname(video)).catch(() => []);
  return names.some((n) => path.parse(n).name === stem && n !== path.basename(video) && isVideo(n));
}

/** By its name, with a language: `Film.de.srt` next to `Film.mkv`. */
export function isSubtitleOf(video: string, file: string): boolean {
  const stem = video.slice(0, video.length - path.extname(video).length);
  return path.dirname(file) === path.dirname(video) && file.startsWith(`${stem}.`) && Boolean(subtitleLanguage(file.slice(stem.length)));
}

export function recordOperation(deps: JobServiceDeps, jobId: number, jobItemId: number, r: OperationRecord) {
  const { db } = deps;
  db.transaction(() => {
    setStep(db, undefined);
    insertOperation(db, {
      jobId,
      jobItemId,
      action: r.action,
      fromPath: r.from,
      toPath: r.to,
      size: r.size,
      inode: r.inode,
      mtime: r.mtime === undefined ? null : Math.floor(r.mtime),
      backupPath: r.backup ?? null,
      createdDirs: r.createdDirs,
      digest: r.digest ?? null,
      along: r.along ?? null,
      shift: r.shift ?? null,
      // The default of the column knows only whole seconds
      executedAt: new Date(),
    });
  });
}

export type TargetPatch = Partial<Pick<JobConfig, "mode" | "preset" | "template" | "formats" | "rules">> & {
  /** One folder for every file; null: none. */
  targetRoot?: string | null;
  /** "library": the library folders by kind; null: none (renamed in place). */
  targets?: "library" | null;
};
