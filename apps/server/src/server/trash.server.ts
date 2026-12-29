import * as path from "node:path";
import { isNewVersion, isNfoWrite, parse } from "@namarr/core";
import { type Db, getItem, listOperations, type Operation, operationsSetAside, operationsWithBackup } from "@namarr/db";
import { type Backup, listBackups } from "./backups.server.ts";
import { isVideo } from "./job-common.server.ts";
import type { Runtime } from "./runtime.server.ts";

/** What happened to the files of an entry. */
export type TrashWhy = "deleted" | "replaced" | "duplicate" | "tracks" | "chapters" | "converted" | "retimed" | "info" | "subtitle";

export type TrashFile = {
  operationId: number;
  /** Where it lies now, and the name it had. */
  path: string;
  name: string;
  size: number;
  /** May be the last copy: namarr does not delete it. */
  protected: boolean;
};

/** One thing the user did: a deleted film with everything that went with it, or the episodes of a season. */
export type TrashEntry = {
  id: number;
  title: string;
  year: number | null;
  series: boolean;
  season: number | null;
  episodes: number[];
  poster: string | null;
  videos: number;
  others: number;
  /** Of the video that was set aside, where its name says one. */
  quality: string | null;
  why: TrashWhy;
  /** Replaced: what the name of the new file says about it. */
  by: string | null;
  removed: { audio: number; subtitles: number } | null;
  /** Converted: how large the new file is. */
  now: number | null;
  at: number;
  size: number;
  files: TrashFile[];
};

/** Files of one deletion are noted right after each other. */
const SAME_ACTION_MS = 2 * 60_000;

function whyOf(op: Operation, backup: Backup): TrashWhy {
  if (backup.aside) return backup.deleted ? "subtitle" : "duplicate";
  if (op.action === "delete") return "deleted";
  if (op.action === "tracks") return "tracks";
  if (op.action === "chapters") return "chapters";
  if (op.action === "convert") return "converted";
  if (op.action === "retime") return "retimed";
  return isNfoWrite(op.action) ? "info" : "replaced";
}

type Named = Pick<TrashEntry, "title" | "year" | "series" | "season" | "episodes" | "poster">;

/** The title as the library or the job knew it; else what the name of the file says. */
function namedBy(db: Db, op: Operation, name: string): Named {
  const restore = op.restore;
  const item = op.jobItemId === null ? undefined : getItem(db, op.jobItemId);
  const best = item?.matchJson?.best;
  const parsed = parse(name);
  if (restore) {
    const { title, file } = restore;
    const numbers = file.episodes?.length ? file.episodes.map((e) => Number(e.split("x")[1])) : file.episode === null ? [] : [file.episode];
    return {
      title: title.title,
      year: title.year,
      series: title.kind === "series",
      season: file.season,
      episodes: numbers,
      poster: title.poster,
    };
  }
  if (best) {
    const episodes = item.matchJson?.episodes ?? [];
    return {
      title: best.title,
      year: best.year ?? null,
      series: best.kind === "series",
      season: episodes[0]?.season ?? null,
      episodes: episodes.map((e) => e.episode),
      poster: best.poster ?? null,
    };
  }
  return {
    title: parsed.title || path.basename(name),
    year: parsed.year ?? null,
    series: parsed.season !== undefined,
    season: parsed.season ?? null,
    episodes: parsed.episodes ?? [],
    poster: null,
  };
}

type One = { op: Operation; backup: Backup; why: TrashWhy; named: Named; video: boolean };

const titleKey = (o: One) => `${o.named.title}|${o.named.year}|${o.named.series ? o.named.season : ""}`;

/**
 * The files of one deletion: namarr notes those of a film or season one after the other, the videos last. A video of
 * another title, a new file after a video, or a pause starts the next one.
 */
function deletions(all: One[]): One[][] {
  const out: One[][] = [];
  let group: One[] = [];
  for (const one of [...all].sort((a, b) => a.op.id - b.op.id)) {
    const last = group.at(-1);
    const videos = group.filter((o) => o.video);
    const next =
      last &&
      (Math.abs(one.op.executedAt.getTime() - last.op.executedAt.getTime()) > SAME_ACTION_MS ||
        (last.video && !one.video) ||
        (one.video && videos.some((v) => v.op.restore && one.op.restore && titleKey(v) !== titleKey(one))));
    if (next) {
      out.push(group);
      group = [];
    }
    group.push(one);
  }
  if (group.length) out.push(group);
  return out;
}

/** Episodes replaced by one job are one entry per season; so is a film with its subtitles. */
function together(all: One[]): One[][] {
  const groups = new Map<string, One[]>();
  for (const one of all) {
    const { op, why } = one;
    const key =
      why !== "duplicate" && why !== "subtitle" && why !== "deleted" && op.jobId !== null && op.jobItemId !== null
        ? `${why}|${op.jobId}|${titleKey(one)}`
        : `op:${op.id}`;
    if (!groups.get(key)?.push(one)) groups.set(key, [one]);
  }
  return [...groups.values()];
}

function entryOf(group: One[]): TrashEntry {
  // What the entry is about: its videos; without one, whatever it holds
  const videos = group.filter((o) => o.video);
  const main = videos[0] ?? group[0]!;
  const { op, why } = main;
  const resolution = parse(main.backup.file).release.resolution;
  const after = why === "replaced" && main.backup.replaced ? parse(op.toPath).release : undefined;
  return {
    id: Math.min(...group.map((o) => o.op.id)),
    ...main.named,
    episodes: [...new Set(videos.flatMap((o) => o.named.episodes))].sort((a, b) => a - b),
    videos: videos.length,
    others: group.reduce((n, o) => n + o.backup.along.length + (o.video ? 0 : 1), 0),
    quality: op.restore?.file.quality ?? resolution ?? null,
    why,
    by: [after?.resolution, after?.source].filter(Boolean).join(" ") || null,
    removed: op.removed ? { audio: op.removed.audio, subtitles: op.removed.subtitles } : null,
    now: why === "converted" ? op.size : null,
    at: Math.max(...group.map((o) => o.backup.at.getTime())),
    size: group.reduce((n, o) => n + o.backup.size, 0),
    files: group.map((o) => ({
      operationId: o.backup.operationId,
      path: o.backup.path,
      name: o.backup.file,
      size: o.backup.size,
      protected: !o.backup.replaced,
    })),
  };
}

/** The trash: what namarr set aside and is still on disk, one entry for each thing that was done. Newest first. */
export async function listTrash(db: Db, backups?: Backup[]): Promise<TrashEntry[]> {
  const all = backups ?? (await listBackups(db));
  const ops = new Map([...operationsWithBackup(db), ...operationsSetAside(db)].map((o) => [o.id, o]));
  const ones: One[] = all.flatMap((backup) => {
    const op = ops.get(backup.operationId);
    if (!op) return [];
    const why = whyOf(op, backup);
    const named = namedBy(db, op, backup.file);
    // Of a deletion, the videos are those of the library; a trailer or sample went along with them
    const video =
      isVideo(backup.file) && !isNfoWrite(op.action) && op.action !== "retime" && (op.action !== "delete" || Boolean(op.restore));
    return [{ op, backup, why, named, video }];
  });
  const deleted = ones.filter((o) => o.op.action === "delete");
  const rest = ones.filter((o) => o.op.action !== "delete");
  const entries = [...deletions(deleted), ...together(rest)].map(entryOf);
  return entries.sort((a, b) => b.at - a.at || b.id - a.id);
}

const RENAMING = (action: string) => !isNewVersion(action) && !isNfoWrite(action) && action !== "retime" && action !== "delete";

/**
 * Brings an entry back: the ordinary undo, with all its checks. What a renaming moved along with a replacing file
 * goes back with it.
 */
export async function restoreTrash(rt: Pick<Runtime, "db" | "jobs">, operationIds: number[]) {
  const chosen = new Set(operationIds);
  // Only a video takes companions along: a replaced subtitle goes back alone, the film stays
  const held = operationsWithBackup(rt.db).filter((o) => chosen.has(o.id) && RENAMING(o.action) && isVideo(o.toPath));
  const items = new Set(held.flatMap((o) => (o.jobId !== null && o.jobItemId !== null ? [`${o.jobId}:${o.jobItemId}`] : [])));
  for (const jobId of new Set(held.flatMap((o) => (o.jobId === null ? [] : [o.jobId])))) {
    for (const o of listOperations(rt.db, { jobId, limit: 100_000 }))
      if (RENAMING(o.action) && items.has(`${o.jobId}:${o.jobItemId}`)) chosen.add(o.id);
  }
  const { undone, failed } = await rt.jobs.undo({ operationIds: [...chosen] });
  return { total: chosen.size, undone, failed: failed.map((f) => f.reason) };
}
