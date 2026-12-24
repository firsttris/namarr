import { type Db, openDatabase, setSettings } from "@namarr/db";
import { MemoryCache } from "@namarr/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testSource } from "~/server/source-test.server";

let db: Db;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => vi.unstubAllGlobals());

it("AniDB: zwei Klicks auf „Zugang testen“ halten die zwei Sekunden Abstand, sonst sperrt AniDB den Client", async () => {
  setSettings(db, { anidbClient: "namarr", anidbClientVersion: "1" });
  const at: number[] = [];
  vi.stubGlobal("fetch", async () => {
    at.push(Date.now());
    return new Response(`<anime id="1"><titles><title xml:lang="x-jat" type="main">Seikai no Monshou</title></titles></anime>`);
  });
  const rt = { db, env: { demo: false }, cache: new MemoryCache() };
  expect(await testSource(rt, { source: "anidb" })).toEqual({ ok: true });
  expect(await testSource(rt, { source: "anidb" })).toEqual({ ok: true });
  // Either no second request at all, or one that waited
  if (at.length > 1) expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(2000);
});
