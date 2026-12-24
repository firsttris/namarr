import { desc, eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { apiTokens } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

/** A token as the settings list it: never its hash. */
export type ApiTokenInfo = Omit<typeof apiTokens.$inferSelect, "tokenHash">;

const info = {
  id: apiTokens.id,
  name: apiTokens.name,
  display: apiTokens.display,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
};

/** "Last used" is written at most this often: a client that asks every second must not write every second. */
const LAST_USED_STEP_MS = 60_000;

export function listApiTokens(db: AnyDb): ApiTokenInfo[] {
  return db.select(info).from(apiTokens).orderBy(desc(apiTokens.id)).all();
}

export function insertApiToken(db: AnyDb, token: { name: string; tokenHash: string; display: string }): ApiTokenInfo {
  return db.insert(apiTokens).values(token).returning(info).get();
}

/** Whether a token with this hash exists; notes when it was used. */
export function touchApiToken(db: AnyDb, tokenHash: string, now = new Date()): boolean {
  const row = db.select(info).from(apiTokens).where(eq(apiTokens.tokenHash, tokenHash)).get();
  if (!row) return false;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_STEP_MS)
    db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id)).run();
  return true;
}

export function deleteApiToken(db: AnyDb, id: number): void {
  db.delete(apiTokens).where(eq(apiTokens.id, id)).run();
}
