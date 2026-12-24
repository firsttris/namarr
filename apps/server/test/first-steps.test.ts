import { createJob, createWatchFolder, type Db, getSettings, type JobItem, openDatabase, setSettings } from "@namarr/db";
import { MemoryCache } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRows } from "~/components/PreviewTable";
import { firstSteps } from "~/server/first-steps.server";
import { testSource } from "~/server/source-test.server";

let db: Db;
beforeEach(() => {
  db = openDatabase(":memory:");
});
const env = { demo: false };

describe("Erste Schritte", () => {
  it("nennt, was noch fehlt: Quelle, Mediathek, überwachter Ordner", () => {
    expect(firstSteps({ db, env })).toEqual({ source: false, library: false, watch: false });
    setSettings(db, { tmdbApiKey: "k", folders: [{ path: "/dl", name: "dl", kind: "folder" }] });
    expect(firstSteps({ db, env })).toEqual({ source: true, library: false, watch: false });
    setSettings(db, { folders: [{ path: "/tv", name: "tv", kind: "series", default: true }] });
    createWatchFolder(db, { name: "dl", path: "/dl", options: {}, targets: {} });
    expect(firstSteps({ db, env })).toEqual({ source: true, library: true, watch: true });
  });

  it("die Quelle ist erst fertig, wenn auch die für Filme einen Zugang hat", () => {
    setSettings(db, { seriesProvider: "tvmaze" });
    expect(firstSteps({ db, env })!.source).toBe(false);
  });

  it("eine Prüfung der Mediathek beendet sie nicht", () => {
    createJob(db, { sourcePaths: ["/tv"], config: { mode: "media", action: "test", conflictPolicy: "skip", check: "/tv" } });
    expect(firstSteps({ db, env })).not.toBeNull();
  });

  it("bleiben weg, sobald ein Job lief oder sie ausgeblendet sind", () => {
    setSettings(db, { firstStepsHidden: true });
    expect(firstSteps({ db, env })).toBeNull();
    setSettings(db, { firstStepsHidden: false });
    createJob(db, { sourcePaths: ["/dl"], config: { mode: "media", action: "test", conflictPolicy: "skip" } });
    expect(firstSteps({ db, env })).toBeNull();
  });
});

describe("Zugang testen", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) => {
    const fetch = vi.fn(async (_url: string | URL | Request) => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const rt = () => ({ db, env, cache: new MemoryCache() });

  it("fragt die Quelle mit dem eingegebenen Schlüssel, ohne ihn zu speichern", async () => {
    setSettings(db, { tmdbApiKey: "gespeichert" });
    const fetch = answer(200, { results: [] });
    expect(await testSource(rt(), { source: "tmdb", tmdbApiKey: "neu" })).toEqual({ ok: true });
    expect(String(fetch.mock.calls[0]![0])).toContain("api_key=neu");
    expect(getSettings(db).tmdbApiKey).toBe("gespeichert");
  });

  it("ohne Eingabe gilt der gespeicherte Schlüssel; ein alter Treffer im Cache zählt nicht als Antwort", async () => {
    setSettings(db, { tmdbApiKey: "gespeichert" });
    const shared = rt();
    answer(200, { results: [] });
    await testSource(shared, { source: "tmdb" });
    const fetch = answer(401, {});
    expect(await testSource(shared, { source: "tmdb" })).toEqual({
      ok: false,
      reason: expect.stringContaining("providers_tmdb_invalidKey"),
    });
    expect(fetch).toHaveBeenCalled();
  });

  it("ohne Zugang sagt er, was fehlt", async () => {
    expect(await testSource(rt(), { source: "tvdb" })).toEqual({ ok: false, reason: expect.stringContaining("settings_missing_tvdb") });
    expect(await testSource(rt(), { source: "anidb" })).toEqual({ ok: false, reason: expect.stringContaining("settings_missing_anidb") });
  });
});

describe("Werkbank: Freigabe pro Gruppe", () => {
  const item = (id: number, state: string, title = "Dark") =>
    ({
      id,
      state,
      targetPath: "/tv/x.mkv",
      sourcePath: `/dl/${id}.mkv`,
      companions: [],
      matchJson: { best: { kind: "series", id: title, title }, episodes: [{ season: 1 }] },
    }) as unknown as JobItem;

  it("sammelt die wartenden Dateien einer Staffel; eine einzelne behält ihren eigenen Knopf", () => {
    const rows = buildRows([item(1, "needs_review"), item(2, "ready"), item(3, "needs_review"), item(4, "needs_review", "Severance")]);
    expect(rows.flatMap((r) => (r.kind === "group" ? [r.waiting] : []))).toEqual([[1, 3], [4]]);
    expect(rows.flatMap((r) => (r.kind === "item" && r.shared ? [r.item.id] : []))).toEqual([1, 3]);
  });
});
