import { and, asc, desc, eq, gt, isNotNull, isNull, lt, notInArray, or } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { oauthClients, oauthGrants, oauthRefreshTokens } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type OAuthClientRow = typeof oauthClients.$inferSelect;
export type OAuthGrantRow = typeof oauthGrants.$inferSelect;
export type OAuthGrantWrite = Omit<typeof oauthGrants.$inferInsert, "id" | "createdAt" | "lastUsedAt" | "revokedReason">;

export const oauthClient = (db: AnyDb, id: string): OAuthClientRow | undefined =>
  db.select().from(oauthClients).where(eq(oauthClients.id, id)).get();

export function addOAuthClient(db: AnyDb, client: OAuthClientRow): void {
  db.insert(oauthClients).values(client).run();
}

export function removeOAuthClient(db: AnyDb, id: string): void {
  db.delete(oauthClients).where(eq(oauthClients.id, id)).run();
}

/** A connection that lives: its code was exchanged, and it is neither revoked nor expired. */
const live = (now: number) => and(isNotNull(oauthGrants.accessHash), isNull(oauthGrants.revokedReason), gt(oauthGrants.expiresAt, now));

/** Clients without a connection, oldest first. */
export function unusedOAuthClients(db: AnyDb, now = Date.now()): string[] {
  const used = db.select({ id: oauthGrants.clientId }).from(oauthGrants).where(live(now));
  return db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(notInArray(oauthClients.id, used))
    .orderBy(asc(oauthClients.createdAt), asc(oauthClients.id))
    .all()
    .map((c) => c.id);
}

export const oauthGrant = (db: AnyDb, codeHash: string): OAuthGrantRow | undefined =>
  db.select().from(oauthGrants).where(eq(oauthGrants.codeHash, codeHash)).get();

/** Inserts or replaces a grant and indexes its refresh digest; also drops the grants that are over. */
export function saveOAuthGrant(db: AnyDb, grant: OAuthGrantWrite, now = Date.now()): void {
  db.insert(oauthGrants)
    .values({ ...grant, createdAt: now })
    .onConflictDoUpdate({ target: oauthGrants.codeHash, set: grant })
    .run();
  if (grant.refreshHash)
    db.insert(oauthRefreshTokens).values({ hash: grant.refreshHash, codeHash: grant.codeHash }).onConflictDoNothing().run();
  db.delete(oauthGrants)
    .where(or(lt(oauthGrants.expiresAt, now), and(isNull(oauthGrants.accessHash), lt(oauthGrants.codeExpiresAt, now))))
    .run();
}

export const oauthCodeForRefresh = (db: AnyDb, hash: string): string | undefined =>
  db.select({ codeHash: oauthRefreshTokens.codeHash }).from(oauthRefreshTokens).where(eq(oauthRefreshTokens.hash, hash)).get()?.codeHash;

export function revokeOAuthGrant(db: AnyDb, codeHash: string, reason: string): void {
  db.update(oauthGrants).set({ revokedReason: reason }).where(eq(oauthGrants.codeHash, codeHash)).run();
}

/** "Last used" is written at most this often. */
const LAST_USED_STEP_MS = 60_000;

/** The grant whose current access token has this hash, if it lives and is for this resource; notes the use. */
export function touchOAuthAccessToken(db: AnyDb, accessHash: string, resource: string, now = Date.now()): OAuthGrantRow | undefined {
  const grant = db
    .select()
    .from(oauthGrants)
    .where(and(eq(oauthGrants.accessHash, accessHash), eq(oauthGrants.resource, resource), gt(oauthGrants.accessExpiresAt, now), live(now)))
    .get();
  if (grant && (!grant.lastUsedAt || now - grant.lastUsedAt >= LAST_USED_STEP_MS))
    db.update(oauthGrants).set({ lastUsedAt: now }).where(eq(oauthGrants.id, grant.id)).run();
  return grant;
}

export type OAuthConnection = { id: number; name: string; connectedAt: number; lastUsedAt: number | null };

export function listOAuthConnections(db: AnyDb, now = Date.now()): OAuthConnection[] {
  return db
    .select({ id: oauthGrants.id, name: oauthClients.name, connectedAt: oauthGrants.createdAt, lastUsedAt: oauthGrants.lastUsedAt })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(live(now))
    .orderBy(desc(oauthGrants.id))
    .all();
}

export function deleteOAuthConnection(db: AnyDb, id: number): void {
  db.delete(oauthGrants).where(eq(oauthGrants.id, id)).run();
}

/** Every connection and every code that waits for its exchange. */
export function deleteOAuthGrants(db: AnyDb): void {
  db.delete(oauthGrants).run();
}
