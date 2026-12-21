import { eq, lt, ne } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { sessions, users } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type User = typeof users.$inferSelect;

/** The one user of the installation, if it was set up. */
export function getUser(db: AnyDb): User | undefined {
  return db.select().from(users).orderBy(users.id).limit(1).get();
}

/**
 * Creates the user unless there is one already: `undefined` then. Check and insert run in one
 * transaction, so two setups at the same moment cannot both get through.
 */
export function createUser(db: AnyDb, name: string, passwordHash: string): User | undefined {
  return db.transaction((tx) => {
    if (tx.select({ id: users.id }).from(users).limit(1).get()) return undefined;
    return tx.insert(users).values({ name, passwordHash }).returning().get();
  });
}

export function setPasswordHash(db: AnyDb, userId: number, passwordHash: string): void {
  db.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
}

/** Stores a new session and drops the expired ones. */
export function createSession(db: AnyDb, tokenHash: string, expiresAt: Date, now = new Date()): void {
  db.transaction((tx) => {
    tx.delete(sessions).where(lt(sessions.expiresAt, now)).run();
    tx.insert(sessions).values({ tokenHash, expiresAt }).run();
  });
}

/** Whether the session exists and has not expired. */
export function sessionValid(db: AnyDb, tokenHash: string, now = new Date()): boolean {
  const row = db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
  return Boolean(row && row.expiresAt > now);
}

export function deleteSession(db: AnyDb, tokenHash: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
}

/** Ends every session, or every one but `keep` (after a password change: the other browsers). */
export function deleteSessions(db: AnyDb, keep?: string): void {
  if (keep) db.delete(sessions).where(ne(sessions.tokenHash, keep)).run();
  else db.delete(sessions).run();
}
