import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { MAX_PAUSE_MS } from "./repo.ts";
import type * as schema from "./schema.ts";
import { jobItems, subtitleWishes } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type SubtitleWish = typeof subtitleWishes.$inferSelect;
export type WishChange = Partial<Pick<SubtitleWish, "state" | "reason" | "tries" | "nextAt" | "saving">>;

const { jobItemId, language, state, nextAt, saving } = subtitleWishes;

/** Puts subtitles on the list, or back to its start. In one statement: a job may have ten thousands of files. */
export function wishSubtitles(db: AnyDb, itemIds: number[], languages: string[], now = new Date()): void {
  db.run(sql`
    insert into ${subtitleWishes} (job_item_id, language, state, tries, next_at)
    select i.value, l.value, 'open', 0, ${now.getTime()}
    from json_each(${JSON.stringify(itemIds)}) i, json_each(${JSON.stringify(languages)}) l
    where true
    on conflict do update set state = 'open', reason = null, tries = 0, next_at = excluded.next_at`);
}

/** Where these files are supposed to lie by now. */
export const targetsOf = (db: AnyDb, itemIds: number[]): { id: number; file: string | null }[] =>
  db
    .select({ id: jobItems.id, file: jobItems.targetPath })
    .from(jobItems)
    .where(sql`${jobItems.id} in (select value from json_each(${JSON.stringify(itemIds)}))`)
    .all();

/** What is due for the next video: what has waited longest, then in the order the videos were renamed. */
export function dueWishes(db: AnyDb, now = new Date()): SubtitleWish[] {
  const first = db
    .select({ id: jobItemId })
    .from(subtitleWishes)
    .where(lte(nextAt, now))
    .orderBy(asc(nextAt), asc(jobItemId))
    .limit(1)
    .get();
  if (!first) return [];
  return db
    .select()
    .from(subtitleWishes)
    .where(and(eq(jobItemId, first.id), lte(nextAt, now)))
    .all();
}

export function updateWishes(db: AnyDb, itemId: number, languages: string[], change: WishChange): void {
  db.update(subtitleWishes)
    .set(change)
    .where(and(eq(jobItemId, itemId), inArray(language, languages)))
    .run();
}

export function dropWishes(db: AnyDb, itemId: number, languages: string[]): void {
  db.delete(subtitleWishes)
    .where(and(eq(jobItemId, itemId), inArray(language, languages)))
    .run();
}

/** Interrupted by a crash while the file was written. */
export const savingWishes = (db: AnyDb): SubtitleWish[] => db.select().from(subtitleWishes).where(isNotNull(saving)).all();

/** Everything that is due waits with the source. Returns the files concerned. */
export function holdWishes(db: AnyDb, change: WishChange, now = new Date()): number[] {
  const held = db.update(subtitleWishes).set(change).where(lte(nextAt, now)).returning({ id: jobItemId }).all();
  return [...new Set(held.map((h) => h.id))];
}

/** Asks again right away where the source had refused; `limits`: also where its limit was reached (another account). */
export function releaseWishes(db: AnyDb, { limits }: { limits: boolean }, now = new Date()): void {
  db.update(subtitleWishes)
    .set({ state: "open", reason: null, nextAt: now })
    .where(inArray(state, limits ? ["waiting", "limit"] : ["waiting"]))
    .run();
}

/** What waits with a pause that does not count (see `MAX_PAUSE_MS`). */
export function releaseStale(db: AnyDb, now: Date): void {
  db.update(subtitleWishes)
    .set({ state: "open", reason: null, nextAt: now })
    .where(and(inArray(state, ["waiting", "limit"]), gt(nextAt, new Date(now.getTime() + MAX_PAUSE_MS))))
    .run();
}

export const jobWishes = (db: AnyDb, jobId: number) =>
  db
    .select({ wish: subtitleWishes, file: jobItems.targetPath })
    .from(subtitleWishes)
    .innerJoin(jobItems, eq(jobItems.id, jobItemId))
    .where(and(eq(jobItems.jobId, jobId), eq(jobItems.state, "done")))
    .orderBy(asc(jobItemId), asc(language))
    .all();

/** The jobs of these files. */
export const jobsOfItems = (db: AnyDb, itemIds: number[]): Map<number, number[]> => {
  const jobs = new Map<number, number[]>();
  for (let i = 0; i < itemIds.length; i += 500)
    for (const row of db
      .select({ id: jobItems.id, jobId: jobItems.jobId })
      .from(jobItems)
      .where(inArray(jobItems.id, itemIds.slice(i, i + 500)))
      .all())
      if (!jobs.get(row.jobId)?.push(row.id)) jobs.set(row.jobId, [row.id]);
  return jobs;
};
