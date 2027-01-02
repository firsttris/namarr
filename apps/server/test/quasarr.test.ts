import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createJob, isQuasarrManagedPath, openDatabase, setSettings, upsertLibraryTitle } from "@namarr/db";
import { describe, expect, it } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
import { evaluateRelease, fileContradictsHint, QuasarrClient, QuasarrService, sortReleases } from "../src/server/quasarr.server.ts";

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

describe("Stufen 3 & 4: Quasarr-Suche, Polling mit ETag und Import", () => {
  it("bewertet Releases mit dem namarr-Parser, markiert Abweichungen und sortiert passende nach oben", () => {
    const ctx = { kind: "series" as const, title: "Breaking Bad", imdbId: "tt0903747", season: 1, episode: 2, preferredLanguage: "de" };
    const items = [
      evaluateRelease({ id: "r1", title: "Better.Call.Saul.S01E02.German.1080p.WEB-DL.x264-GRP", size_bytes: 2_000_000_000 }, ctx),
      evaluateRelease({ id: "r2", title: "Breaking.Bad.S01E02.German.720p.WEB-DL.x264-GRP", size_bytes: 900_000_000 }, ctx),
      evaluateRelease({ id: "r3", title: "Breaking.Bad.S01E02.German.1080p.BluRay.x265-GRP", size_bytes: 1_800_000_000 }, ctx),
      evaluateRelease({ id: "r4", title: "Breaking.Bad.S01E05.German.1080p.WEB-DL.x264-GRP", size_bytes: 1_500_000_000 }, ctx),
    ];

    expect(items[0]!.mismatch).toBe("wrong_title");
    expect(items[1]!.mismatch).toBeUndefined();
    expect(items[2]!.mismatch).toBeUndefined();
    expect(items[2]!.resolution).toBe("1080p");
    expect(items[3]!.mismatch).toBe("wrong_episode");

    const sorted = sortReleases(items, "de");
    expect(sorted[0]!.id).toBe("r3");
    expect(sorted[1]!.id).toBe("r2");
    expect(sorted[2]!.mismatch).toBeDefined();
  });

  it("erkennt widersprechende Dateinamen beim Quasarr-Import-Hint für die Inbox", () => {
    const hint = {
      kind: "series" as const,
      provider: "tmdb" as const,
      externalId: "1396",
      title: "Breaking Bad",
      season: 1,
      episode: 2,
    };
    expect(fileContradictsHint("/downloads/Breaking.Bad.S01E02.1080p.mkv", hint)).toBe(false);
    expect(fileContradictsHint("/downloads/completely_random_S01E02.mkv", hint)).toBe(true);
    expect(fileContradictsHint("/downloads/Breaking.Bad.S02E01.1080p.mkv", hint)).toBe(true);
    expect(fileContradictsHint("/downloads/Breaking.Bad.S01E09.1080p.mkv", hint)).toBe(true);
  });

  it("sagt bei der Verbindungsprüfung nichts über eine Kategorie, die Quasarr nicht aufführt", async () => {
    // native-api.md: only categories at least one source supports are listed, so a missing one says nothing of Radarr
    const answer = (async (url: string) =>
      Response.json(
        url.endsWith("/categories")
          ? { search: [{ id: 5000, name: "TV", search: { available: false } }] }
          : { api_version: "1", server: { name: "Quasarr" } },
      )) as unknown as typeof fetch;
    const result = await new QuasarrClient({ url: "http://quasarr.local:8080", apiKey: "k" }, answer).testConnection();
    expect(result.ok).toBe(true);
    expect(result.searchAvailable).toEqual({ movies: undefined, tv: false });
  });

  it("pollt Downloads mit ETag, behandelt CAPTCHA/offline, startet Import mit Pfad-Mapping und sperrt Watch-Folder", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-quasarr-"));
    const dlDir = path.join(tmp, "downloads", "Breaking.Bad.S01E02");
    const targetDir = path.join(tmp, "series");
    await fs.mkdir(dlDir, { recursive: true });
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(path.join(dlDir, "Breaking.Bad.S01E02.mkv"), "video");

    const db = openDatabase(":memory:");
    setSettings(db, {
      folders: [
        { path: path.join(tmp, "downloads"), name: "Downloads", kind: "folder" },
        { path: targetDir, name: "Series", kind: "series", default: true },
      ],
      quasarr: {
        url: "http://quasarr.local:8080",
        apiKey: "secret-key",
        pathMap: [["/remote-dl", path.join(tmp, "downloads")]],
        afterImport: "remove",
      },
    });

    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1396",
      kind: "series",
      title: "Breaking Bad",
      year: 2008,
      imdbId: "tt0903747",
      rootFolder: targetDir,
    });

    let pollStep = 0;
    const seenIfNoneMatch: (string | null)[] = [];
    const deletedUrls: string[] = [];

    const fakeFetch: typeof fetch = (async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith("/api/v1/downloads") && init?.method === "POST") {
        return Response.json(
          {
            download: {
              id: "Quasarr_tv_abc123",
              title: "Breaking.Bad.S01E02.1080p",
              category: "tv",
              state: "awaiting_interaction",
              interaction_required: true,
              interaction: { type: "captcha", url: "http://quasarr.local:8080/captcha" },
              import_ready: false,
              output_path: null,
            },
            created: true,
          },
          { status: 201 },
        );
      }
      if (url.includes("/api/v1/downloads?")) {
        seenIfNoneMatch.push(headers.get("if-none-match"));
        pollStep++;
        if (pollStep === 1) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: "Quasarr_tv_abc123",
                  title: "Breaking.Bad.S01E02.1080p",
                  category: "tv",
                  state: "downloading",
                  progress: { percent: 50 },
                  import_ready: false,
                  output_path: "/remote-dl/Breaking.Bad.S01E02",
                },
              ],
              downloader_connected: false,
            }),
            { status: 200, headers: { "content-type": "application/json", etag: '"v1"' } },
          );
        }
        if (pollStep === 2) {
          return new Response(null, { status: 304, headers: { etag: '"v1"' } });
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "Quasarr_tv_abc123",
                title: "Breaking.Bad.S01E02.1080p",
                category: "tv",
                state: "completed",
                progress: { percent: 100 },
                import_ready: true,
                output_path: "/remote-dl/Breaking.Bad.S01E02",
              },
            ],
            downloader_connected: true,
          }),
          { status: 200, headers: { "content-type": "application/json", etag: '"v2"' } },
        );
      }
      if (url.endsWith("/retry") && init?.method === "POST") {
        return Response.json({
          download: {
            id: "Quasarr_tv_abc123",
            title: "Breaking.Bad.S01E02.1080p",
            category: "tv",
            state: "queued",
            stage: "link_collection",
            import_ready: false,
          },
        });
      }
      if (init?.method === "DELETE") {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const createdJobs: { paths: string[]; kind?: string; config: unknown }[] = [];
    const service = new QuasarrService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async (input) => {
          createdJobs.push(input);
          return createJob(db, {
            kind: input.kind ?? "quasarr",
            sourcePaths: input.paths,
            config: input.config,
          });
        },
      },
      envPathMap: [],
      fetch: fakeFetch,
      log: silentLog,
    });

    // 1. Grab returns awaiting_interaction with CAPTCHA link (no error)
    const grabbed = await service.grab({
      releaseId: "r1.test",
      title: "Breaking.Bad.S01E02.1080p",
      category: "tv",
      titleId: title.id,
      season: 1,
      episode: 2,
    });
    expect(grabbed.state).toBe("awaiting_interaction");
    expect(grabbed.interactionUrl).toBe("http://quasarr.local:8080/captcha");

    // 2. First poll: downloader_connected false + ETag captured + watch folder guard active
    const p1 = await service.poll();
    expect(p1.downloaderConnected).toBe(false);
    expect(isQuasarrManagedPath(db, path.join(dlDir, "Breaking.Bad.S01E02.mkv"), (p) => service.mapOutputPath(p))).toBe(true);

    // 3. Second poll sends If-None-Match: "v1" and receives 304
    await service.poll();
    expect(seenIfNoneMatch[1]).toBe('"v1"');

    // 4. Third poll: import_ready true -> creates quasarr job with mapped path, unpack: true, and hint
    const p3 = await service.poll();
    expect(p3.downloaderConnected).toBe(true);
    expect(createdJobs).toHaveLength(1);
    expect(createdJobs[0]!.kind).toBe("quasarr");
    expect(createdJobs[0]!.paths).toEqual([dlDir]);
    const jobCfg = createdJobs[0]!.config as { unpack?: boolean; hint?: { externalId: string; season: number; episode: number } };
    expect(jobCfg.unpack).toBe(true);
    expect(jobCfg.hint).toMatchObject({
      externalId: "1396",
      season: 1,
      episode: 2,
    });

    // 5. Retry failed download via POST /api/v1/downloads/{id}/retry
    const retried = await service.retry("Quasarr_tv_abc123");
    expect(retried.state).toBe("queued");

    // 6. After import with afterImport: "remove" -> calls DELETE with delete_data=false
    await service.onJobCompleted("Quasarr_tv_abc123");
    expect(deletedUrls).toEqual(["http://quasarr.local:8080/api/v1/downloads/Quasarr_tv_abc123?delete_data=false"]);

    await fs.rm(tmp, { recursive: true, force: true });
  });
});
