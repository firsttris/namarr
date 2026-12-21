import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createSession,
  createUser,
  deleteSession,
  deleteSessions,
  getSettings,
  getUser,
  openDatabase,
  schema,
  sessionValid,
  setPasswordHash,
  setSettings,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

describe("Benutzer und Sessions", () => {
  it("genau ein Benutzer: eine zweite Einrichtung legt keinen an", () => {
    const db = openDatabase(":memory:");
    expect(getUser(db)).toBeUndefined();
    const user = createUser(db, "tristan", "hash-1");
    expect(user).toMatchObject({ name: "tristan", passwordHash: "hash-1" });
    expect(createUser(db, "mallory", "hash-2")).toBeUndefined();
    expect(getUser(db)?.name).toBe("tristan");
    setPasswordHash(db, user!.id, "hash-3");
    expect(getUser(db)?.passwordHash).toBe("hash-3");
  });

  it("Sessions laufen ab, abgelaufene werden beim nächsten Login gelöscht", () => {
    const db = openDatabase(":memory:");
    const now = new Date("2026-12-20T12:00:00Z");
    const later = (ms: number) => new Date(now.getTime() + ms);
    createSession(db, "a", later(1000), now);
    expect(sessionValid(db, "a", now)).toBe(true);
    expect(sessionValid(db, "a", later(1000))).toBe(false);
    expect(sessionValid(db, "unbekannt", now)).toBe(false);
    createSession(db, "b", later(10_000), later(2000));
    expect(
      db
        .select()
        .from(schema.sessions)
        .all()
        .map((s) => s.tokenHash),
    ).toEqual(["b"]);
  });

  it("Abmelden löscht eine Session, Passwortwechsel alle anderen", () => {
    const db = openDatabase(":memory:");
    const now = new Date();
    const until = new Date(now.getTime() + 60_000);
    for (const t of ["a", "b", "c"]) createSession(db, t, until, now);
    deleteSession(db, "a");
    expect(sessionValid(db, "a", now)).toBe(false);
    expect(sessionValid(db, "b", now)).toBe(true);
    deleteSessions(db, "b");
    expect(sessionValid(db, "b", now)).toBe(true);
    expect(sessionValid(db, "c", now)).toBe(false);
    deleteSessions(db);
    expect(sessionValid(db, "b", now)).toBe(false);
  });

  it("Migration räumt den alten Schnitt der signierten Sessions weg", () => {
    // A database of 0.2.x (migrations up to 0005) with the setting its logout wrote
    const dir = mkdtempSync(path.join(os.tmpdir(), "namarr-db-"));
    try {
      const old = path.join(dir, "drizzle");
      cpSync(MIGRATIONS, old, { recursive: true });
      const journal = JSON.parse(readFileSync(path.join(old, "meta/_journal.json"), "utf8"));
      journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0006");
      writeFileSync(path.join(old, "meta/_journal.json"), JSON.stringify(journal));
      const file = path.join(dir, "namarr.sqlite");
      const before = openDatabase(file, { migrationsFolder: old });
      setSettings(before, { language: "en-US" });
      before.insert(schema.settings).values({ key: "sessionsValidAfter", valueJson: 1 }).run();
      before.$client.close();

      const after = openDatabase(file, { migrationsFolder: MIGRATIONS });
      expect("sessionsValidAfter" in getSettings(after)).toBe(false);
      expect(getSettings(after).language).toBe("en-US");
      expect(getUser(after)).toBeUndefined();
      after.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
