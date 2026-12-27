import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MatchResult, Parsed } from "@namarr/core";
import {
  createJob,
  getLibraryTitle,
  insertItems,
  isQuasarrManagedPath,
  listActiveQuasarrDownloads,
  listLibraryFiles,
  openDatabase,
  pruneLibraryFolder,
  setSettings,
  syncLibraryEpisodes,
  updateItem,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { evaluateRelease, QuasarrService } from "../src/server/quasarr.server.ts";

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

describe("TDD-Review-Regressionstests für Bibliothek und Quasarr", () => {
  it("importiert einen fertigen Download nach 304 Not Modified, sobald der Pfad auf der Platte erscheint", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rev-304-"));
    const dlDir = path.join(tmp, "downloads", "Show.S01E01");
    const targetDir = path.join(tmp, "series");
    await fs.mkdir(path.join(tmp, "downloads"), { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });

    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [
        { path: path.join(tmp, "downloads"), name: "Downloads", kind: "folder" },
        { path: targetDir, name: "Series", kind: "series", default: true },
      ],
      quasarr: { url: "http://quasarr.local:8080", apiKey: "secret", afterImport: "keep" },
    });

    let polls = 0;
    const fakeFetch: typeof fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/downloads") && init?.method === "POST") {
        return Response.json(
          { download: { id: "dl-1", title: "Show.S01E01", category: "tv", state: "downloading", import_ready: false } },
          { status: 201 },
        );
      }
      if (url.includes("/api/v1/downloads?")) {
        polls++;
        if (polls === 1) {
          return new Response(
            JSON.stringify({
              items: [{ id: "dl-1", title: "Show.S01E01", category: "tv", state: "completed", import_ready: true, output_path: dlDir }],
              downloader_connected: true,
            }),
            { status: 200, headers: { "content-type": "application/json", etag: '"v1"' } },
          );
        }
        return new Response(null, { status: 304, headers: { etag: '"v1"' } });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const createdJobs: string[][] = [];
    const service = new QuasarrService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async (input) => {
          createdJobs.push(input.paths);
          return createJob(db, { kind: "quasarr", sourcePaths: input.paths, config: input.config });
        },
      },
      envPathMap: [],
      fetch: fakeFetch,
      log: silentLog,
    });

    await service.grab({ releaseId: "r1", title: "Show.S01E01", category: "tv" });
    await service.poll();
    expect(createdJobs).toHaveLength(0);
    db.$client.query("UPDATE quasarr_downloads SET error = 'stale error' WHERE id = 'dl-1'").run();

    await fs.mkdir(dlDir, { recursive: true });
    await fs.writeFile(path.join(dlDir, "Show.S01E01.mkv"), "video");

    await service.poll();
    expect(createdJobs).toHaveLength(1);
    const saved = db.$client.query("SELECT error FROM quasarr_downloads WHERE id = 'dl-1'").get() as { error: string | null };
    expect(saved.error).toBeNull();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("legt bei überlappenden poll()-Aufrufen keinen doppelten Import-Job an", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rev-race-"));
    const dlDir = path.join(tmp, "downloads", "Show.S01E01");
    const targetDir = path.join(tmp, "series");
    await fs.mkdir(dlDir, { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(path.join(dlDir, "Show.S01E01.mkv"), "video");

    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [
        { path: path.join(tmp, "downloads"), name: "Downloads", kind: "folder" },
        { path: targetDir, name: "Series", kind: "series", default: true },
      ],
      quasarr: { url: "http://quasarr.local:8080", apiKey: "secret", afterImport: "keep" },
    });

    const fakeFetch: typeof fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/downloads") && init?.method === "POST") {
        return Response.json(
          { download: { id: "dl-race", title: "Show.S01E01", category: "tv", state: "downloading", import_ready: false } },
          { status: 201 },
        );
      }
      if (url.includes("/api/v1/downloads?")) {
        await new Promise((r) => setTimeout(r, 15));
        return Response.json({
          items: [{ id: "dl-race", title: "Show.S01E01", category: "tv", state: "completed", import_ready: true, output_path: dlDir }],
          downloader_connected: true,
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const createdJobs: string[][] = [];
    const service = new QuasarrService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async (input) => {
          await new Promise((r) => setTimeout(r, 15));
          createdJobs.push(input.paths);
          return createJob(db, { kind: "quasarr", sourcePaths: input.paths, config: input.config });
        },
      },
      envPathMap: [],
      fetch: fakeFetch,
      log: silentLog,
    });

    await service.grab({ releaseId: "r1", title: "Show.S01E01", category: "tv" });
    await Promise.all([service.poll(), service.poll()]);
    expect(createdJobs).toHaveLength(1);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("behält Titel-ID, Episoden und Ignorier-Flags beim Umbenennen einer Einzeldatei in der Bibliothek", async () => {
    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [{ path: "/media/series", name: "Series", kind: "series", default: true }],
    });

    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => undefined,
      log: silentLog,
    });

    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1396",
      kind: "series",
      title: "Breaking Bad",
      year: 2008,
      imdbId: "tt0903747",
      rootFolder: "/media/series",
    });
    syncLibraryEpisodes(db, title.id, [
      { season: 1, episode: 1, title: "Pilot", airDate: "2008-01-20" },
      { season: 1, episode: 2, title: "Cat's in the Bag", airDate: "2008-01-27" },
    ]);
    service.setSeasonIgnored(title.id, 2, true);
    service.setEpisodeIgnored(title.id, 1, 2, true);
    upsertLibraryFile(db, {
      titleId: title.id,
      path: "/media/series/Breaking Bad/S01E01.bad.mkv",
      size: 1000,
      season: 1,
      episode: 1,
    });

    const job = createJob(db, {
      kind: "manual",
      sourcePaths: ["/media/series"],
      config: { mode: "media", action: "rename", conflictPolicy: "skip" },
    });
    const [item] = insertItems(db, [
      {
        jobId: job.id,
        sourcePath: "/media/series/Breaking Bad/S01E01.bad.mkv",
        size: 1000,
        parsedJson: { title: "Breaking Bad", season: 1, episodes: [1], release: { languages: [] } } as unknown as Parsed,
      },
    ]);
    const matchJson: MatchResult = {
      best: { provider: "tmdb", id: "1396", kind: "series", title: "Breaking Bad", year: 2008 },
      episodes: [{ season: 1, episode: 1, title: "Pilot" }],
      alternatives: [],
      confidence: 1,
      reasons: [],
    };
    updateItem(db, item!.id, {
      state: "done",
      targetPath: "/media/series/Breaking Bad/Season 01/Breaking Bad - S01E01.mkv",
      matchJson,
    });

    await service.syncRenamedItems([item!.id]);

    const after = getLibraryTitle(db, title.id);
    expect(after).toBeDefined();
    expect(after?.ignoredSeasons).toEqual([2]);
    expect(after?.imdbId).toBe("tt0903747");
    const detail = service.getTitleDetail(title.id, new Date("2026-12-27T00:00:00Z"));
    expect(detail?.seasons[0]?.episodes.find((e) => e.episode === 2)?.ignored).toBe(true);
  });

  it("löscht beim Aufräumen eines Bibliotheksordners keine Dateien desselben Titels aus anderen Ordnern", () => {
    const db = openDatabase(":memory:");
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1396",
      kind: "series",
      title: "Breaking Bad",
      rootFolder: "/media/series-1",
    });
    upsertLibraryFile(db, {
      titleId: title.id,
      path: "/media/series-1/Breaking Bad/Season 01/S01E01.mkv",
      size: 1000,
      season: 1,
      episode: 1,
    });

    upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1396",
      kind: "series",
      title: "Breaking Bad",
      rootFolder: "/media/series-2",
    });
    upsertLibraryFile(db, {
      titleId: title.id,
      path: "/media/series-2/Breaking Bad/Season 02/S02E01.mkv",
      size: 1000,
      season: 2,
      episode: 1,
    });

    pruneLibraryFolder(db, "/media/series-2", new Set(["/media/series-2/Breaking Bad/Season 02/S02E01.mkv"]));

    const paths = listLibraryFiles(db, title.id).map((f) => f.path);
    expect(paths).toContain("/media/series-1/Breaking Bad/Season 01/S01E01.mkv");
    expect(paths).toContain("/media/series-2/Breaking Bad/Season 02/S02E01.mkv");
  });

  it("übergibt quasarrDownloadId auch ohne titleId an den Import-Job", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rev-notitle-"));
    const dlDir = path.join(tmp, "downloads", "Movie.2024");
    const targetDir = path.join(tmp, "movies");
    await fs.mkdir(dlDir, { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(path.join(dlDir, "Movie.2024.mkv"), "video");

    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [
        { path: path.join(tmp, "downloads"), name: "Downloads", kind: "folder" },
        { path: targetDir, name: "Movies", kind: "movies", default: true },
      ],
      quasarr: { url: "http://quasarr.local:8080", apiKey: "secret", afterImport: "remove" },
    });

    const fakeFetch: typeof fetch = (async () =>
      Response.json(
        {
          download: {
            id: "dl-notitle",
            title: "Movie.2024",
            category: "movies",
            state: "completed",
            import_ready: true,
            output_path: dlDir,
          },
        },
        { status: 201 },
      )) as unknown as typeof fetch;

    const createdConfigs: Record<string, unknown>[] = [];
    const service = new QuasarrService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async (input) => {
          createdConfigs.push(input.config as Record<string, unknown>);
          return createJob(db, { kind: "quasarr", sourcePaths: input.paths, config: input.config });
        },
      },
      envPathMap: [],
      fetch: fakeFetch,
      log: silentLog,
    });

    const dl = await service.grab({ releaseId: "r1", title: "Movie.2024", category: "movies" });
    await service.importDownload(dl);

    expect(createdConfigs).toHaveLength(1);
    const cfg = createdConfigs[0] as { quasarrDownloadId?: string };
    expect(cfg.quasarrDownloadId).toBe("dl-notitle");
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("sperrt Watch-Folder nicht mehr, nachdem ein Quasarr-Download bereits importiert wurde", () => {
    const db = openDatabase(":memory:");
    const job = createJob(db, {
      kind: "quasarr",
      sourcePaths: ["/downloads"],
      config: { mode: "media", action: "move", conflictPolicy: "skip" },
    });
    db.$client
      .query(
        "INSERT INTO quasarr_downloads (id, release_id, title, category, state, output_path, import_ready, imported_job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run("dl-done", "r1", "Movie", "movies", "completed", "/downloads", 1, job.id);

    expect(isQuasarrManagedPath(db, "/downloads/OtherMovie.mkv")).toBe(false);
  });

  it("setzt importedJobId bei retry() zurück, damit der Download wieder gepollt wird", async () => {
    const db = openDatabase(":memory:");
    setSettings(db, { quasarr: { url: "http://quasarr.local:8080", apiKey: "secret" } });
    const job = createJob(db, {
      kind: "quasarr",
      sourcePaths: ["/downloads/x"],
      config: { mode: "media", action: "move", conflictPolicy: "skip" },
    });
    db.$client
      .query(
        "INSERT INTO quasarr_downloads (id, release_id, title, category, state, output_path, import_ready, imported_job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run("dl-retry", "r1", "Show", "tv", "failed", "/downloads/x", 0, job.id);

    const fakeFetch: typeof fetch = (async () =>
      Response.json({
        download: { id: "dl-retry", title: "Show", category: "tv", state: "queued", import_ready: false },
      })) as unknown as typeof fetch;

    const service = new QuasarrService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      envPathMap: [],
      fetch: fakeFetch,
      log: silentLog,
    });

    const retried = await service.retry("dl-retry");
    expect(retried.importedJobId).toBeNull();
    expect(listActiveQuasarrDownloads(db).map((d) => d.id)).toContain("dl-retry");
  });

  it("löscht bei einer abgebrochenen Bibliotheksprüfung keine unberührten Dateien aus der Datenbank", async () => {
    const db = openDatabase(":memory:");
    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => undefined,
      log: silentLog,
    });

    const t1 = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Movie A", rootFolder: "/media/movies" });
    const t2 = upsertLibraryTitle(db, { provider: "tmdb", externalId: "2", kind: "movie", title: "Movie B", rootFolder: "/media/movies" });
    upsertLibraryFile(db, { titleId: t1.id, path: "/media/movies/Movie A.mkv", size: 100 });
    upsertLibraryFile(db, { titleId: t2.id, path: "/media/movies/Movie B.mkv", size: 100 });

    const job = createJob(db, {
      kind: "manual",
      sourcePaths: ["/media/movies"],
      config: { mode: "media", action: "test", conflictPolicy: "skip", check: "/media/movies" },
    });
    const [i1] = insertItems(db, [
      { jobId: job.id, sourcePath: "/media/movies/Movie A.mkv", size: 100 },
      { jobId: job.id, sourcePath: "/media/movies/Movie B.mkv", size: 100 },
    ]);
    updateItem(db, i1!.id, {
      confidence: 1,
      matchJson: {
        best: { provider: "tmdb", id: "1", kind: "movie", title: "Movie A" },
        episodes: [],
        alternatives: [],
        confidence: 1,
        reasons: [],
      },
    });
    updateJob(db, job.id, { status: "cancelled" });

    await service.syncFromCheckJob(job.id);
    expect(listLibraryFiles(db).map((f) => f.path)).toContain("/media/movies/Movie B.mkv");
  });

  it("prüft absoluteEpisode bei Anime-Releases in evaluateRelease", () => {
    const ctx = { kind: "series" as const, title: "Frieren", imdbId: "tt22248376", absoluteEpisode: 29, preferredLanguage: "de" };
    const wrongEp = evaluateRelease({ id: "r1", title: "[SubsPlease] Frieren - 12 (1080p)" }, ctx);
    const rightEp = evaluateRelease({ id: "r2", title: "[SubsPlease] Frieren - 29 (1080p)" }, ctx);
    expect(wrongEp.mismatch).toBe("wrong_episode");
    expect(rightEp.mismatch).toBeUndefined();
  });

  it("behält Titel und Datei beim Rückgängigmachen einer Umbenennung innerhalb der Bibliothek", () => {
    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [{ path: "/media/movies", name: "Movies", kind: "movies", default: true }],
    });
    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => undefined,
      log: silentLog,
    });

    const movie = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "27205",
      kind: "movie",
      title: "Inception",
      year: 2010,
      rootFolder: "/media/movies",
    });
    upsertLibraryFile(db, {
      titleId: movie.id,
      path: "/media/movies/Inception (2010)/Inception (2010).mkv",
      size: 2_000_000,
    });

    service.syncUndoneOperations([
      {
        fromPath: "/media/movies/Inception (2010)/Inception.mkv",
        toPath: "/media/movies/Inception (2010)/Inception (2010).mkv",
      },
    ]);

    expect(getLibraryTitle(db, movie.id)).toBeDefined();
    expect(listLibraryFiles(db, movie.id).map((f) => f.path)).toEqual(["/media/movies/Inception (2010)/Inception.mkv"]);
  });
});
