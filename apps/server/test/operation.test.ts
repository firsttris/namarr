import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addToInbox, backupDatabase, backupDir, createJob, dailyBackup, deleteOverride, getJob, insertApiToken, insertItems, insertOperation,
  listOverrides, openDatabase, pruneJobs, saveOverride, touchApiToken,
  updateJob,
} from "@namarr/db"; // biome-ignore format: short
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authMethod, isAuthenticated, isHookRequest, mayManageTokens, mayUseHook, newApiToken } from "../src/server/auth.server.ts";
import { readEnv } from "../src/server/env.server.ts";
import { hideTokens, restoreToken, STORED } from "../src/server/secrets.server.ts";

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-op-"));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe("Sicherung der Datenbank", () => {
  it("einmal am Tag eine vollständige Kopie, nur für den Besitzer lesbar; alte gehen", async () => {
    const file = path.join(tmp, "namarr.sqlite");
    const db = openDatabase(file);
    saveOverride(db, { pattern: "Dark", provider: "tmdb", externalId: "1" });
    const day = (n: number) => new Date(Date.UTC(2026, 0, n, 3));
    for (let n = 1; n <= 10; n++) expect(dailyBackup(db.$client, file, day(n))).toBeDefined();
    expect(dailyBackup(db.$client, file, day(10))).toBeUndefined();
    const names = (await fs.readdir(backupDir(file))).sort();
    expect(names).toHaveLength(7);
    expect(names[0]).toBe("namarr-daily-20260104-030000.db");
    const copy = path.join(backupDir(file), names[6]!);
    expect((await fs.stat(copy)).mode & 0o777).toBe(0o600);
    expect(listOverrides(openDatabase(copy))).toMatchObject([{ pattern: "Dark" }]);
  });

  it("scheitert die Kopie, bleibt nichts Halbes liegen und die alten bleiben", async () => {
    const file = path.join(tmp, "namarr.sqlite");
    const db = openDatabase(file);
    backupDatabase(db.$client, file, "daily", new Date(0));
    db.$client.exec("BEGIN");
    expect(() => backupDatabase(db.$client, file, "daily")).toThrow();
    db.$client.exec("ROLLBACK");
    expect(await fs.readdir(backupDir(file))).toEqual(["namarr-daily-19700101-000000.db"]);
  });

  it("vor einer Änderung der Datenbank durch ein Update, nicht bei jedem Start", async () => {
    const file = path.join(tmp, "namarr.sqlite");
    const old = openDatabase(file);
    old.$client.exec("DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)");
    // As before the newest migration
    old.$client.exec("ALTER TABLE operations DROP COLUMN restore_json");
    old.$client.exec("DROP TABLE library_keeps");
    old.$client.exec("DROP TABLE library_choices");
    old.$client.exec("DROP TABLE imdb_ratings");
    for (const column of ["genres_json", "overview", "info_at"]) old.$client.exec(`ALTER TABLE library_titles DROP COLUMN ${column}`);
    old.$client.close();
    openDatabase(file).$client.close();
    openDatabase(file).$client.close();
    expect((await fs.readdir(backupDir(file))).filter((n) => n.startsWith("namarr-update-"))).toHaveLength(1);
  });
});

it("räumt alte Prüfungen und liegen gelassene Vorschauen auf, aber nichts, woran noch etwas hängt", () => {
  const db = openDatabase(":memory:");
  const job = (check?: string, status = "ready", kind: "manual" | "watch" = "manual") => {
    const config = { mode: "media", action: "test", conflictPolicy: "skip", check } as const;
    const { id } = createJob(db, { kind, sourcePaths: ["/x"], config });
    updateJob(db, id, { status: status as "ready" });
    return id;
  };
  const item = (jobId: number, state = "ready") => {
    insertItems(db, [{ jobId, sourcePath: `/x/${jobId}`, state: state as "ready" }]);
    return db.$client.query("SELECT max(id) AS id FROM job_items").get() as { id: number };
  };
  const [c1, c2, other, running] = [job("/a"), job("/a"), job("/b"), job("/a", "scanning")];
  const c3 = job("/a");
  const [left, inInbox, done, recorded, watch, failed] = [
    job(),
    job(),
    job(),
    job(),
    job(undefined, "ready", "watch"),
    job(undefined, "failed"),
  ];
  item(left);
  addToInbox(db, item(inInbox).id, "?");
  item(done, "done");
  insertOperation(db, { jobId: recorded, action: "move", fromPath: "/a", toPath: "/b", size: 1, inode: 1 });
  const there = () => [c1, c2, other, running, c3, left, inInbox, done, recorded, watch, failed].map((id) => Boolean(getJob(db, id)));
  const T = true;
  const F = false;
  expect(pruneJobs(db, new Date(Date.now() - 86_400_000))).toBe(2);
  expect(there()).toEqual([F, F, T, T, T, T, T, T, T, T, T]);
  expect(pruneJobs(db, new Date(Date.now() + 1000))).toBe(1);
  expect(there()).toEqual([F, F, T, T, T, F, T, T, T, T, T]);
});

it("vergisst einen gemerkten Treffer", () => {
  const db = openDatabase(":memory:");
  const { id } = saveOverride(db, { pattern: "Dark", provider: "tmdb", externalId: "1" })!;
  deleteOverride(db, id);
  expect(listOverrides(db)).toEqual([]);
});

describe("Token nur für den Hook", () => {
  const ctx = () => ({ db: openDatabase(":memory:"), env: readEnv({}) });
  const bearer = (t: string) => new Headers({ authorization: `Bearer ${t}` });

  it("übergibt Downloads und fragt den Job ab, sonst nichts", () => {
    const c = ctx();
    const h = bearer(newApiToken(c.db, "qBittorrent", "jobs").token);
    expect(mayUseHook(c, h)).toBe(true);
    expect(isAuthenticated(c, h)).toBe(false);
    expect(authMethod(c, h)).toBeUndefined();
    expect(mayManageTokens(c, h)).toBe(false);
    const basic = new Headers({ authorization: `Basic ${btoa(`x:${h.get("authorization")!.slice(7)}`)}` });
    expect([mayUseHook(c, basic), isAuthenticated(c, basic)]).toEqual([true, false]);
  });

  it("die Anfragen, die dazu zählen", () => {
    expect(isHookRequest("POST", "/api/jobs")).toBe(true);
    expect(isHookRequest("GET", "/api/jobs/12")).toBe(true);
    for (const [
      method,
      p,
    ] of [["GET", "/api/jobs"], ["POST", "/api/jobs/12"], ["POST", "/api/mcp"], ["GET", "/api/events"], ["GET", "/api/jobs/12/x"], ["GET", "/jobs/12"], ["POST", "/_serverFn/x"]]) // biome-ignore format: a table
      expect(isHookRequest(method!, p!)).toBe(false);
  });

  it("ein Token von vorher darf weiter alles", () => {
    const c = ctx();
    insertApiToken(c.db, { name: "alt", tokenHash: "h", display: "nmr" });
    expect(touchApiToken(c.db, "h")).toBe("all");
    expect(isAuthenticated(c, bearer(newApiToken(c.db, "MCP").token))).toBe(true);
  });
});

describe("Gespeicherte Token in den Einstellungen", () => {
  const stored = [
    { kind: "plex" as const, url: "http://plex:32400", token: "geheim" },
    { kind: "jellyfin" as const, url: "http://jf:8096", token: "auch" },
  ];

  it("gehen nicht an den Browser und kommen beim Speichern zurück", () => {
    const shown = hideTokens(stored);
    expect(JSON.stringify(shown)).not.toMatch(/geheim|auch/);
    expect(shown.map((t) => restoreToken(t, stored))).toEqual(stored);
    expect(restoreToken({ ...shown[0]!, url: "http://plex:32400/web" }, stored).token).toBe("geheim");
    expect(restoreToken({ ...shown[0]!, token: "neu" }, stored).token).toBe("neu");
  });

  it("gehen nie an eine andere Adresse oder einen anderen Dienst", () => {
    for (const change of [{ url: "http://evil:32400" }, { url: "https://plex:32400" }, { url: "plex" }, { kind: "emby" as const }])
      expect(() => restoreToken({ ...stored[0]!, token: STORED, ...change }, stored)).toThrow("settings_error_tokenAgain");
  });
});
