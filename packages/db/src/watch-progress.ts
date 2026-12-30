import { and, desc, eq, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { libraryTitles, watchProgress } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type WatchProgressRow = typeof watchProgress.$inferSelect;

const { titleId, season, episode, at } = watchProgress;

/** Stores these states; one that was watched later than the new one stays. */
export function saveProgress(db: AnyDb, rows: WatchProgressRow[]): void {
  db.transaction((tx) => {
    for (const row of rows)
      tx.insert(watchProgress)
        .values(row)
        .onConflictDoUpdate({ target: [titleId, season, episode], set: row, setWhere: lte(at, row.at) })
        .run();
  });
}

export const titleProgress = (db: AnyDb, id: number): WatchProgressRow[] => db.select().from(watchProgress).where(eq(titleId, id)).all();

/** All states of titles the user does not ignore, the last watched first. */
export const listProgress = (db: AnyDb): WatchProgressRow[] =>
  db
    .select({ row: watchProgress })
    .from(watchProgress)
    .innerJoin(libraryTitles, and(eq(libraryTitles.id, titleId), eq(libraryTitles.ignored, false)))
    .orderBy(desc(at), titleId, season, episode)
    .all()
    .map((r) => r.row);

/** Two titles turn out to be one: of each film or episode the state watched last stays. */
export function moveProgress(db: AnyDb, from: number, to: number): void {
  saveProgress(
    db,
    titleProgress(db, from).map((row) => ({ ...row, titleId: to })),
  );
  db.run(sql`delete from ${watchProgress} where ${titleId} = ${from}`);
}
