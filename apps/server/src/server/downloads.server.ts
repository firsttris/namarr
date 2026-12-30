/** The downloads in the inbox: which of them need the user, what became of the finished ones, and clearing those. */
import { parse } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  type Db,
  getLibraryTitle,
  inboxJobIds,
  type JobListRow,
  jobOutcomes,
  listQuasarrDownloads,
  type QuasarrDownloadRow,
} from "@namarr/db";
import type { Runtime } from "./runtime.server.ts";

/** The order of the list: what needs the user first, then what loads, what waits, and what is here. */
export const DOWNLOAD_GROUPS = ["attention", "loading", "queued", "finished"] as const;
export type DownloadGroup = (typeof DOWNLOAD_GROUPS)[number];
/** What became of a finished download. */
export type DownloadResult = "renaming" | "review" | "renamed" | "failed" | "undone" | "cancelled" | "compare" | "skipped";

/** Loaded, but namarr could not take it in (no target folder, a path it may not read): no job, and why. */
const notImported = (d: QuasarrDownloadRow) =>
  !d.importedJobId && Boolean(d.error) && d.state !== "removed" && (d.importReady || d.state === "completed");

const needsUser = (d: QuasarrDownloadRow) => d.state === "failed" || d.state === "awaiting_interaction" || notImported(d);

function groupOf(d: QuasarrDownloadRow): DownloadGroup {
  if (needsUser(d)) return "attention";
  if (d.importedJobId || d.importReady || d.state === "completed" || d.state === "removed") return "finished";
  return d.state === "queued" ? "queued" : "loading";
}

/** namarr's own complaints about an import are stored in English; the rest is Quasarr's, `code: message`. */
function reasonOf(error: string): string {
  const outside = /^Path is outside configured folders: (.*)$/s.exec(error)?.[1];
  if (outside !== undefined) return msg("quasarr_error_outsideFolders", { path: outside });
  if (error === "No movie or series target folder configured") return msg("quasarr_error_noTarget");
  return error.replace(/^[a-z0-9_]+: (?=.)/i, "");
}

function resultOf(d: QuasarrDownloadRow, job: JobListRow | undefined): DownloadResult | undefined {
  if (!job) return d.error ? "failed" : d.state === "removed" ? undefined : "renaming";
  if (job.outcome === "idle") return d.wish ? "compare" : "skipped";
  const results = {
    review: "review",
    running: "renaming",
    failed: "failed",
    undone: "undone",
    cancelled: "cancelled",
    done: "renamed",
  } as const;
  return results[job.outcome];
}

/** A readable name: the title it was searched for, else what the release name says. */
function nameOf(db: Db, d: QuasarrDownloadRow): string {
  const known = (d.titleId ? getLibraryTitle(db, d.titleId) : undefined) ?? d.wish ?? d.expected;
  const parsed = known ? undefined : parse(`${d.title}.mkv`);
  const title = known?.title ?? parsed?.title;
  if (!title) return d.title;
  const season = known ? d.season : parsed?.season;
  const episode = known ? d.episode : parsed?.episodes[0];
  const two = (n: number) => String(n).padStart(2, "0");
  if (season !== undefined && season !== null)
    return `${title} S${two(season)}${episode === undefined || episode === null ? "" : `E${two(episode)}`}`;
  const year = known ? known.year : parsed?.year;
  return year ? `${title} (${year})` : title;
}

export function describeDownloads(db: Db, downloads: QuasarrDownloadRow[]) {
  const jobs = jobOutcomes(
    db,
    downloads.flatMap((d) => d.importedJobId ?? []),
  );
  const rows = downloads.map((d) => {
    const group = groupOf(d);
    const job = d.importedJobId ? jobs.get(d.importedJobId) : undefined;
    const result = group === "finished" || notImported(d) ? resultOf(d, job?.row) : undefined;
    const reason =
      result === "failed" ? (job?.row.reasons[0]?.error ?? (d.error ? reasonOf(d.error) : null)) : d.error ? reasonOf(d.error) : null;
    return {
      ...d,
      name: nameOf(db, d),
      group,
      result,
      reason,
      /** Completely done: it can go off the list together with the others like it. */
      clearable: group === "finished" && Boolean(job?.complete),
    };
  });
  return rows.sort((a, b) => DOWNLOAD_GROUPS.indexOf(a.group) - DOWNLOAD_GROUPS.indexOf(b.group));
}

/**
 * The downloads that need the user: failed, waiting for a captcha, or loaded but not taken in. One whose files wait
 * in the inbox is counted there already.
 */
export function downloadsNeedingYou(rt: Pick<Runtime, "db" | "quasarr">): number {
  if (!rt.quasarr.isConfigured()) return 0;
  const open = listQuasarrDownloads(rt.db).filter(needsUser);
  const waiting = inboxJobIds(
    rt.db,
    open.flatMap((d) => d.importedJobId ?? []),
  );
  return open.filter((d) => !d.importedJobId || !waiting.has(d.importedJobId)).length;
}

/** Takes the completely finished ones off the list, as "remove from list" does one by one. */
export async function clearFinishedDownloads(rt: Pick<Runtime, "db" | "quasarr">): Promise<number> {
  const done = describeDownloads(rt.db, listQuasarrDownloads(rt.db)).filter((d) => d.clearable);
  for (const d of done) await rt.quasarr.removeTracked(d.id);
  return done.length;
}
