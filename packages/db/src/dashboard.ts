import { and, count, eq, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { inbox, jobItems, jobs, operations } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

/** How many days the start page draws a bar for (today the last one). */
export const RENAMED_DAYS = 14;

export type DashboardStats = {
  renamedToday: number;
  /** Files renamed per day, the oldest first and today last: the date (YYYY-MM-DD, the server's time zone) and the count. */
  renamedByDay: { day: string; files: number }[];
  inboxOpen: number;
  autoRate: number | null;
  /** The files of the last 7 days behind `autoRate`: sure by their job's threshold, and all of them. */
  autoFiles: { auto: number; total: number };
  undoable: number;
};

const DAY = 24 * 3600 * 1000;

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Files renamed per day of the last `days` days. Files, like a job counts them: a subtitle moved
 * along with its episode is no file of its own (operations of one item count once; operations
 * without an item each count). Undone ones no longer count, and a new version of a file is no renaming.
 */
function renamedByDay(db: AnyDb, now: Date, days: number) {
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const rows = db
    .select({ id: operations.id, item: operations.jobItemId, at: operations.executedAt })
    .from(operations)
    // A removed track, a new chapter, new subtitle times or a deletion rename nothing
    .where(
      and(
        gte(operations.executedAt, first),
        isNull(operations.undoneAt),
        notInArray(operations.action, ["tracks", "chapters", "convert", "delete", "retime", "nfo", "nfo-renew", "tags", "cover"]),
      ),
    )
    .all();
  const files = new Map<string, Set<number>>();
  for (const r of rows) {
    const day = isoDay(r.at);
    files.set(day, (files.get(day) ?? new Set()).add(r.item ?? -r.id));
  }
  return Array.from({ length: days }, (_, i) => {
    const day = isoDay(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    return { day, files: files.get(day)?.size ?? 0 };
  });
}

export function dashboardStats(db: AnyDb, now = new Date()): DashboardStats {
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const byDay = renamedByDay(db, now, RENAMED_DAYS);
  const inboxOpen = db.select({ n: count() }).from(inbox).get()?.n ?? 0;
  const undoable = db.select({ n: count() }).from(operations).where(isNull(operations.undoneAt)).get()?.n ?? 0;
  const recent = db
    // Sure by the job's own threshold (a watch folder can set 0.8 or 0.95), 0.9 where it has none.
    .select({
      auto: sql<number>`sum(case when ${jobItems.confidence} >= coalesce(json_extract(${jobs.config}, '$.autoThreshold'), 0.9) then 1 else 0 end)`,
      n: count(),
    })
    .from(jobItems)
    .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
    .where(and(gte(jobs.createdAt, weekAgo), inArray(jobItems.state, ["done", "ready", "needs_review"])))
    .get();
  const autoFiles = { auto: recent?.auto ?? 0, total: recent?.n ?? 0 };
  const autoRate = autoFiles.total > 0 ? autoFiles.auto / autoFiles.total : null;
  return { renamedToday: byDay.at(-1)?.files ?? 0, renamedByDay: byDay, inboxOpen, autoRate, autoFiles, undoable };
}

/**
 * The open inbox in three parts: sure (a target and at least `minConfidence`, no doubtful season, approved together
 * on the start page), to check (a target, less sure) and without a match (no target yet).
 */
export function inboxShares(db: AnyDb, minConfidence: number) {
  const row = db
    .select({
      sure: sql<number>`coalesce(sum(case when ${jobItems.targetPath} is not null and ${jobItems.confidence} >= ${minConfidence} and ${jobItems.reasons} not like '%jobs_doubt_%' then 1 else 0 end), 0)`,
      matched: count(jobItems.targetPath),
      n: count(),
    })
    .from(inbox)
    .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
    .get();
  const sure = row?.sure ?? 0;
  const matched = row?.matched ?? 0;
  return { sure, check: matched - sure, unmatched: (row?.n ?? 0) - matched };
}
