import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { backupDatabase } from "./backup.ts";
import * as schema from "./schema.ts";

export * from "./api-tokens.ts";
export * from "./auth.ts";
export * from "./backup.ts";
export * from "./checksums.ts";
export * from "./dashboard.ts";
export * from "./folders.ts";
export * from "./formats.ts";
export * from "./history.ts";
export * from "./job-type.ts";
export * from "./library.ts";
export * from "./music-library.ts";
export * from "./oauth.ts";
export * from "./repo.ts";
export * from "./rule-sets.ts";
export * from "./schema.ts";
export * from "./subtitles.ts";
export * from "./watch-progress.ts";
export { schema };

export type Db = BunSQLiteDatabase<typeof schema> & { $client: Database };

/** Next to the sources (packages/db/drizzle) or next to the server bundle (dist/drizzle). */
function defaultMigrations(): string {
  if (process.env.NAMARR_MIGRATIONS_DIR) return process.env.NAMARR_MIGRATIONS_DIR;
  const candidates = [new URL("../drizzle", import.meta.url), new URL("./drizzle", import.meta.url)].map((u) => fileURLToPath(u));
  return candidates.find((dir) => existsSync(`${dir}/meta/_journal.json`)) ?? candidates[0]!;
}

/** Whether this is a used database that misses migrations. */
function isOutdated(sqlite: Database, folder: string): boolean {
  const table = sqlite.query("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get();
  if (!table) return false;
  const last = sqlite.query("SELECT max(created_at) AS at FROM __drizzle_migrations").get() as { at: number | null };
  const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, "utf8")) as { entries: { when: number }[] };
  return last.at !== null && journal.entries.some((e) => e.when > last.at!);
}

/**
 * Opens (or creates) the SQLite file in WAL mode and runs pending migrations.
 * `:memory:` works for tests.
 */
export function openDatabase(file: string, options: { migrationsFolder?: string; onBackupError?: (err: unknown) => void } = {}): Db {
  const sqlite = new Database(file, { create: true });
  // First of all: another process that is just closing the file holds it for a moment, and WAL needs it alone
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA journal_mode = WAL;");
  // With WAL, NORMAL stays consistent after a crash and saves an fsync per write (a preview
  // writes thousands of items); 64 MB page cache, temporary tables in memory.
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA cache_size = -64000;");
  sqlite.exec("PRAGMA temp_store = MEMORY;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  // Drizzle compiles every statement anew; `query` keeps the compiled ones
  const { prepare } = sqlite;
  let inQuery = false;
  sqlite.prepare = ((text: string, params?: never) => {
    if (params === undefined && !inQuery) {
      inQuery = true;
      try {
        return sqlite.query(text);
      } finally {
        inQuery = false;
      }
    }
    return prepare.call(sqlite, text, params);
  }) as typeof prepare;
  const db = drizzle({ client: sqlite, schema }) as Db;
  const migrationsFolder = options.migrationsFolder ?? defaultMigrations();
  // An update that changes the database: the state before it stays, in case one has to go back
  if (file !== ":memory:" && isOutdated(sqlite, migrationsFolder)) {
    try {
      backupDatabase(sqlite, file, "update");
    } catch (err) {
      // A missing copy is no reason not to start
      options.onBackupError?.(err);
    }
  }
  migrate(db, { migrationsFolder });
  return db;
}
export * from "./conversions.ts";
