import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createJob,
  type Db,
  insertItems,
  openDatabase,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatFiles, ownFormatFile } from "~/server/format-files.server";
import type { Runtime } from "~/server/runtime.server";

let tmp: string;
let db: Db;
let online: boolean;
const rt = () =>
  ({
    db,
    env: { ffprobe: "/no/ffprobe" },
    log: { warn: () => {}, error: () => {}, info: () => {} },
    provider: () => (online ? new DemoProvider() : undefined),
  }) as unknown as Runtime;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-formats-")));
  db = openDatabase(":memory:");
  online = true;
  setSettings(db, { folders: [{ path: tmp, name: "data", kind: "folder" }] });
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

type Release = { resolution?: string; group?: string; languages: string[] };
const item = (jobId: number, name: string, episodes: number[], release: Release, show = "1") => ({
  jobId,
  sourcePath: `/in/${name}`,
  state: "done" as const,
  parsedJson: { kind: { value: "episode" as const, confidence: 1 }, title: "Show", season: 1, episodes, release },
  matchJson: {
    best: { provider: "tmdb", id: show, kind: "series" as const, title: `Show ${show}`, details: {}, detailsLoaded: true },
    episodes: episodes.map((episode) => ({ season: 1, episode, title: `Folge ${episode}` })),
    alternatives: [],
    confidence: 1,
    reasons: [],
  },
});
const job = () => createJob(db, { sourcePaths: ["/in"], config: { mode: "media", action: "move", conflictPolicy: "skip" } }).id;

describe("Testdateien der Formatseite", () => {
  it("ohne Mediathek gibt es keine", async () => {
    expect(await formatFiles(rt(), "series")).toEqual([]);
    expect(await formatFiles(rt(), "album")).toEqual([]);
  });

  it("aus umbenannten Dateien: eine mit vielen Werten, eine mit wenigen, eine Doppelfolge", async () => {
    const id = job();
    insertItems(db, [
      item(id, "rich.mkv", [1], { resolution: "1080p", group: "GRP", languages: ["de"] }, "1"),
      item(id, "plain.mkv", [2], { languages: [] }, "2"),
      item(id, "double.mkv", [3, 4], { resolution: "720p", languages: [] }, "3"),
      item(id, "middle.mkv", [5], { resolution: "720p", languages: [] }, "4"),
    ]);
    const files = await formatFiles(rt(), "series");
    expect(files.map((f) => f.input.original)).toEqual(["rich.mkv", "plain.mkv", "double.mkv"]);
    expect(files[0]!.input).toMatchObject({ match: { title: "Show 1" }, episodes: [{ episode: 1 }] });
    expect(await formatFiles(rt(), "movie")).toEqual([]);
  });

  it("aus einer nur gelesenen Mediathek, mit den Folgen aus der Datenbank", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "95396",
      kind: "series",
      title: "Severance",
      year: 2022,
      rootFolder: tmp,
    });
    syncLibraryEpisodes(db, title.id, [
      { season: 2, episode: 1, title: "Hallo" },
      { season: 2, episode: 2, title: "Zwei" },
    ]);
    upsertLibraryFile(db, { titleId: title.id, path: `${tmp}/Severance/S02E01.1080p.mkv`, size: 1, season: 2, episode: 1 });
    upsertLibraryFile(db, { titleId: title.id, path: `${tmp}/Severance/S02E01E02.mkv`, size: 1, season: 2, episode: 1, episodeEnd: 2 });
    const files = await formatFiles(rt(), "series");
    expect(files.map((f) => f.input.original)).toEqual(["S02E01.1080p.mkv", "S02E01E02.mkv"]);
    expect(files[1]!.input.episodes?.map((e) => e.title)).toEqual(["Hallo", "Zwei"]);
  });

  it("holt, was nur die Details wissen, und sagt, was nicht geladen werden konnte", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "603",
      kind: "movie",
      title: "The Matrix",
      year: 1999,
      rootFolder: tmp,
    });
    upsertLibraryFile(db, { titleId: title.id, path: `${tmp}/Matrix.1999.mkv`, size: 1 });
    const [loaded] = await formatFiles(rt(), "movie");
    expect(loaded!.input.match?.details).toBeDefined();
    expect(loaded!.unloaded).not.toContain("genre");
    online = false;
    const [offline] = await formatFiles(rt(), "movie");
    expect(offline!.unloaded).toEqual(expect.arrayContaining(["genre", "collection", "imdb"]));
  });

  it("bleibt schnell bei 50.000 Dateien", async () => {
    const id = job();
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Viel", rootFolder: tmp });
    db.transaction(() => {
      for (let i = 0; i < 50_000; i += 1000)
        insertItems(
          db,
          Array.from({ length: 1000 }, (_, k) => item(id, `v${i + k}.mkv`, [1], { languages: [] })),
        );
      for (let i = 0; i < 50_000; i++)
        upsertLibraryFile(db, { titleId: title.id, path: `${tmp}/Viel/${i}.mkv`, size: 1, season: 1, episode: i });
    });
    for (const kind of ["series", "movie", "album"] as const) {
      const started = performance.now();
      await formatFiles(rt(), kind);
      expect(performance.now() - started, kind).toBeLessThan(2000);
    }
  }, 120_000);

  it("erkennt eine eigene Datei wie die Werkbank", async () => {
    const file = path.join(tmp, "Severance.S02E01.German.1080p.mkv");
    await fs.writeFile(file, "x");
    const own = await ownFormatFile(rt(), "series", file);
    expect(own).toMatchObject({ recognised: true, input: { original: path.basename(file), episodes: [{ season: 2, episode: 1 }] } });
    await expect(ownFormatFile(rt(), "movie", file)).rejects.toThrow(/formats_error_not_movie/);
    await expect(ownFormatFile(rt(), "album", file)).rejects.toThrow(/formats_error_notAudio/);
  });

  it("nimmt keine Datei außerhalb der erlaubten Ordner", async () => {
    await expect(ownFormatFile(rt(), "series", "/etc/passwd")).rejects.toThrow();
  });
});
