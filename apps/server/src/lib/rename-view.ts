import type { ConflictPolicy } from "@namarr/core/fileops";
import type { MatchResult } from "@namarr/core/matcher";
import type { JobItem } from "@namarr/db/types";
import { runsOf } from "./run-fingerprint";

/** What the rename page shows, computed from the files: no React, no requests. */

export type Way = "media" | "rules";
export type Media = "video" | "music";

export type Counts = { video: number; audio: number; other: number; archive: number };

/**
 * The way the chosen files suggest: films, series and music are looked up; photos and everything else are renamed by
 * a rule. Without anything counted the lookup: it shows its names before anything runs, like the rules.
 */
export function wayOf(entries: Partial<Counts>[]): { way: Way; media: Media } {
  let [video, audio, other] = [0, 0, 0];
  for (const e of entries) {
    // A packed download holds videos
    video += (e.video ?? 0) + (e.archive ?? 0);
    audio += e.audio ?? 0;
    other += e.other ?? 0;
  }
  return { way: other > video + audio ? "rules" : "media", media: audio > video ? "music" : "video" };
}

// ---------- ticks ----------

/** A ticked file or folder; the counts of what lies in it, as far as they are known. */
export type Picked = Partial<Counts> & { path: string; companion?: boolean };
export type Selection = ReadonlyMap<string, Picked>;

const inside = (path: string, folder: string) => path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

export const isPicked = (selection: Selection, path: string) =>
  selection.has(path) || [...selection.keys()].some((folder) => inside(path, folder));

/**
 * Ticks or unticks `entry`. A tick on a folder stands for all in it: taking one out turns it into ticks on everything
 * else, on each level down to the entry. `listings`: what lies in those folders.
 */
export function togglePick(selection: Selection, entry: Picked, listings: ReadonlyMap<string, Picked[]>): Selection {
  const next = new Map(selection);
  if (next.delete(entry.path)) return next;
  const folder = [...next.keys()].find((f) => inside(entry.path, f));
  if (folder === undefined) {
    // What was ticked inside goes with its folder
    for (const path of [...next.keys()]) if (inside(path, entry.path)) next.delete(path);
    next.set(entry.path, entry);
    return next;
  }
  next.delete(folder);
  // Subtitles named like the file that is taken out go with it
  const stem = `${entry.path.replace(/\.[^./]+$/, "")}.`;
  for (let at: string | undefined = folder; at !== undefined; ) {
    const children: Picked[] = listings.get(at) ?? [];
    const down = children.find((c) => inside(entry.path, c.path));
    for (const child of children)
      if (child !== down && child.path !== entry.path && !(child.companion && child.path.startsWith(stem))) next.set(child.path, child);
    at = down?.path;
  }
  return next;
}

// ---------- the files of a job ----------

export type RowState = "ready" | "waiting" | "exists" | "skipped" | "done" | "failed";

export function stateOf(i: JobItem): RowState {
  if (i.state === "done") return "done";
  if (i.excluded || i.state === "skipped") return "skipped";
  if (i.state === "failed") return "failed";
  if (!i.targetPath || i.state !== "ready") return "waiting";
  return i.conflict === "exists" ? "exists" : "ready";
}

/** What the button runs: the ready files, without those the policy leaves alone and, by rules, without unchanged ones. */
export function runnable(items: JobItem[], way: Way, conflictPolicy: ConflictPolicy): JobItem[] {
  return runsOf(items).filter(
    (i) => !(i.conflict === "exists" && conflictPolicy === "skip") && (way === "media" || i.targetPath !== i.sourcePath),
  );
}

export const matchOf = (i: JobItem) => i.matchJson as MatchResult | null | undefined;

export const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A file that comes along, as it is called; one of an album with its folder in it ("CD1/cover.jpg"). */
export function companionName(item: Pick<JobItem, "parsedJson">, c: JobItem["companions"][number]) {
  const folder = c.album ? item.parsedJson?.music?.folder : undefined;
  return folder === undefined ? fileOf(c.to || c.from) : c.from.slice(folder.length + 1);
}

const DOUBT = /"(jobs_doubt_season\w+|jobs_doubt_numbered|jobs_doubt_unread)"/;
/** What a test run found for the file; gone with the next change of the names. */
export const testNote = (i: JobItem) => i.reasons.find((r) => r.includes('"jobs_test_'));

/** A reason that is about the whole season: the card above the list says it, not every row again. */
export const isSeasonReason = (reason: string) => DOUBT.test(reason);
/** Why a season waits, for every reason the server gives for it. */
export const seasonDoubt = (i: JobItem) => (stateOf(i) === "waiting" ? i.reasons.find((r) => DOUBT.test(r)) : undefined);

/** A question of its own: no title at all, or a film that could be one of several. */
export function needsAnswer(i: JobItem): boolean {
  if (stateOf(i) !== "waiting" || seasonDoubt(i)) return false;
  // What a packed download says about itself is no question
  if (i.reasons.some((r) => r.includes('"unpack_'))) return false;
  if (!i.targetPath) return true;
  const match = matchOf(i);
  return match?.best?.kind === "movie" && !i.approved && match.alternatives.some((a) => a.candidate.id !== match.best!.id);
}

export type Group = {
  key: string;
  /** "title": one match; "folder": the files of a folder (rules); "open": no match. */
  kind: "title" | "folder" | "open";
  items: JobItem[];
  match?: MatchResult;
  season?: number;
};

/** One group per title (series and season, film, album); by rules one per source folder. In the order of the files. */
export function groupItems(items: JobItem[], way: Way): Group[] {
  const groups = new Map<string, Group>();
  for (const item of items) {
    const match = way === "media" ? matchOf(item) : undefined;
    const best = match?.best;
    const season = best?.kind === "series" ? match?.episodes[0]?.season : undefined;
    const kind = way === "rules" ? "folder" : best ? "title" : "open";
    const key = kind === "folder" ? `f:${dirOf(item.sourcePath)}` : best ? `t:${best.kind}|${best.id}|${season ?? ""}` : "open";
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { key, kind, items: [item], match: match ?? undefined, season });
  }
  // The files without a title last
  return [...groups.values()].sort((a, b) => Number(a.kind === "open") - Number(b.kind === "open"));
}

/**
 * Why a file is not at its place: it failed, something that goes with it stayed behind, it was skipped or its target
 * is taken, it has no name, its name is not approved, or it simply has not run.
 */
export const RESTS = ["failed", "partial", "skipped", "unmatched", "waiting", "open"] as const;
export type Rest = (typeof RESTS)[number];

// One answer for every state a file can be in: a new state does not compile until it says where its files are
const REST_OF: Record<RowState, (i: JobItem) => Rest | undefined> = {
  done: (i) => (i.error ? "partial" : undefined),
  failed: () => "failed",
  skipped: () => "skipped",
  exists: () => "skipped",
  waiting: (i) => (i.targetPath ? "waiting" : "unmatched"),
  // A file that keeps its name, and all that goes with it, is where it belongs without a run
  ready: (i) => (i.targetPath === i.sourcePath && i.companions.every((c) => !c.to || c.to === c.from) ? undefined : "open"),
};

/** Undefined only for a file that is at its place. */
export const restOf = (i: JobItem): Rest | undefined => REST_OF[stateOf(i)](i);

export const FILTERS = {
  media: ["all", "ready", "waiting", "exists", "skipped"],
  rules: ["all", "changed", "unchanged", "skipped"],
} as const;
export type Filter = "all" | "ready" | "waiting" | "exists" | "changed" | "unchanged" | "skipped";

export const isChanged = (i: JobItem) => stateOf(i) !== "skipped" && Boolean(i.targetPath) && i.targetPath !== i.sourcePath;

export function isShownBy(i: JobItem, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "changed") return isChanged(i);
  if (filter === "unchanged") return !isChanged(i);
  return stateOf(i) === filter;
}

/** By state and by words of the old or new path, in any order. */
export function filterRows(items: JobItem[], q: string, filter: Filter): JobItem[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length && filter === "all") return items;
  return items.filter((i) => {
    if (!isShownBy(i, filter)) return false;
    const text = `${i.sourcePath}\n${i.targetPath ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/**
 * Music: what a run does when every file it takes is in place already, so that the button does not speak of moving
 * them. Undefined: some file moves, or nothing is asked for.
 */
export function inPlaceWork(todo: JobItem[], tags: boolean, coverDue: ReadonlySet<number>): "tags" | "cover" | "both" | undefined {
  const stays = (i: JobItem) => i.targetPath === i.sourcePath && i.companions.every((c) => !c.to || c.to === c.from);
  if (!todo.length || !todo.every(stays)) return undefined;
  const cover = todo.some((i) => coverDue.has(i.id));
  if (tags) return cover ? "both" : "tags";
  return cover ? "cover" : undefined;
}
