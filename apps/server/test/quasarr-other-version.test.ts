import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  type Db,
  getJob,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
import { JobService } from "../src/server/jobs.server.ts";
import { QuasarrService } from "../src/server/quasarr.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };
const OLD = "Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv";

let tmp: string;
let db: Db;
let jobs: JobService;
let quasarr: QuasarrService;
let cleaned: string[];

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-other-version-")));
  await fs.mkdir(path.join(tmp, "dl"), { recursive: true });
  await fs.mkdir(path.dirname(path.join(tmp, "tv", OLD)), { recursive: true });
  await fs.writeFile(path.join(tmp, "tv", OLD), "alt");
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: path.join(tmp, "dl"), name: "dl", kind: "folder" },
      { path: path.join(tmp, "tv"), name: "tv", kind: "series", default: true },
    ],
    quasarr: { url: "http://quasarr.test", apiKey: "k", afterImport: "delete" },
  });
  cleaned = [];
  const bus = new EventBus();
  const provider = () => new DemoProvider();
  jobs = new JobService({ db, bus, provider, log: log as never, notify: async () => {}, onQuasarrJobDone: (id) => cleaned.push(id) });
  quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function importIt(files: string[], about: { titleId?: number; season?: number; episode?: number } = {}) {
  for (const f of files) await fs.writeFile(path.join(tmp, "dl", f), "neu");
  const row = { id: "d1", releaseId: "r1", title: "Dark", category: "tv", state: "completed", importReady: true, ...about };
  const id = (await quasarr.importDownload(upsertQuasarrDownload(db, { ...row, outputPath: path.join(tmp, "dl") })))!;
  await expect.poll(() => getJob(db, id)?.status, { timeout: 10_000 }).toMatch(/^(?:done|ready|failed)$/);
  return id;
}

const own = () => {
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "70523",
    kind: "series",
    title: "Dark",
    year: 2017,
    rootFolder: path.join(tmp, "tv"),
  });
  upsertLibraryFile(db, { titleId: title.id, path: path.join(tmp, "tv", OLD), size: 3, season: 1, episode: 1 });
  return title.id;
};
const inSeason = () => fs.readdir(path.dirname(path.join(tmp, "tv", OLD)));

describe("Andere Version über Quasarr", () => {
  it("gibt den Download nicht zum Löschen frei, wenn eine Datei übersprungen wurde", async () => {
    await importIt(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv", "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv"]);
    expect(await inSeason()).toHaveLength(2);
    expect(await fs.readdir(path.join(tmp, "dl"))).toEqual(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv"]);
    expect(cleaned).toEqual([]);
  });

  it("gibt ihn frei, sobald alles in der Mediathek ist", async () => {
    await importIt(["Dark.S01E02.German.1080p.WEB.h264-GRP.mkv"]);
    expect(cleaned).toEqual(["d1"]);
  });

  it("legt eine gezielt gesuchte Folge neben die vorhandene und lässt diese unangetastet", async () => {
    await importIt(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv"], { titleId: own(), season: 1, episode: 1 });
    expect(await inSeason()).toHaveLength(2);
    expect(await fs.readFile(path.join(tmp, "tv", OLD), "utf8")).toBe("alt");
    expect(cleaned).toEqual(["d1"]);
  });

  it("legt bei der Suche nach einer ganzen Staffel keine zweite Datei neben vorhandene Folgen", async () => {
    await importIt(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv"], { titleId: own(), season: 1 });
    expect(await inSeason()).toHaveLength(1);
    expect(cleaned).toEqual([]);
  });
});

describe("Aufräumen nach dem Import: Grenzfälle", () => {
  it("behält den Download, wenn sein Untertitel nicht mitkam", async () => {
    await fs.writeFile(path.join(path.dirname(path.join(tmp, "tv", OLD)), "Dark (2017) - S01E02 - Lügen.de.srt"), "vorhanden");
    await importIt(["Dark.S01E02.German.1080p.WEB.h264-GRP.mkv", "Dark.S01E02.German.1080p.WEB.h264-GRP.de.srt"]);
    expect(await fs.readdir(path.join(tmp, "dl"))).toEqual(["Dark.S01E02.German.1080p.WEB.h264-GRP.de.srt"]);
    expect(cleaned).toEqual([]);
  });

  it("ein übersprungenes Sample hält den Download nicht auf", async () => {
    await importIt(["Dark.S01E02.German.1080p.WEB.h264-GRP.mkv", "Dark.S01E02.German.1080p.WEB.h264-GRP.sample.mkv"]);
    expect(await fs.readdir(path.join(tmp, "dl"))).toEqual(["Dark.S01E02.German.1080p.WEB.h264-GRP.sample.mkv"]);
    expect(cleaned).toEqual(["d1"]);
  });

  it("legt eine andere Version eines Films neben die vorhandene", async () => {
    const old = path.join(tmp, "mv/Dune (2021)/Dune (2021).mkv");
    await fs.mkdir(path.dirname(old), { recursive: true });
    await fs.writeFile(old, "alt");
    setSettings(db, {
      folders: [
        { path: path.join(tmp, "dl"), name: "dl", kind: "folder" },
        { path: path.join(tmp, "mv"), name: "mv", kind: "movies", default: true },
      ],
    });
    const { id } = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "438631",
      kind: "movie",
      title: "Dune",
      year: 2021,
      rootFolder: path.join(tmp, "mv"),
    });
    upsertLibraryFile(db, { titleId: id, path: old, size: 3 });
    await importIt(["Dune.2021.German.1080p.WEB.h264-GRP.mkv"], { titleId: id });
    expect(await fs.readdir(path.dirname(old))).toHaveLength(2);
    expect(await fs.readFile(old, "utf8")).toBe("alt");
  });
});

describe("Im Download-Ordner umbenannt", () => {
  const renameInPlace = async (id: number) => {
    await jobs.idle();
    await jobs.recompute(id, { targets: null, targetRoot: null });
    await jobs.executeNow(id, { action: "rename" });
    expect(allItems(db, id)).toMatchObject([{ state: "done", targetPath: expect.stringContaining(path.join(tmp, "dl")) }]);
  };

  it("gibt den Download nicht zum Löschen frei: die einzige Kopie liegt noch darin", async () => {
    const id = await importIt(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv"]);
    await renameInPlace(id);
    expect(cleaned).toEqual([]);
  });

  it("auch nicht, wenn der Download eine einzelne Datei ist", async () => {
    const file = path.join(tmp, "dl", "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv");
    await fs.writeFile(file, "neu");
    const row = { id: "d1", releaseId: "r1", title: "Dark", category: "tv", state: "completed", importReady: true };
    const id = (await quasarr.importDownload(upsertQuasarrDownload(db, { ...row, outputPath: file })))!;
    await expect.poll(() => getJob(db, id)?.status, { timeout: 10_000 }).toMatch(/^(?:done|ready|failed)$/);
    await renameInPlace(id);
    expect(cleaned).toEqual([]);
  });

  it("gibt ihn frei, wenn die übersprungene Datei danach doch in die Mediathek kommt", async () => {
    const id = await importIt(["Dark.S01E01.German.1080p.WEB.h264-GRP.mkv"]);
    await jobs.idle();
    await fs.rm(path.join(tmp, "tv", OLD));
    await jobs.recompute(id, {});
    await jobs.executeNow(id, { action: "move" });
    expect(await inSeason()).toHaveLength(1);
    expect(cleaned).toEqual(["d1"]);
  });
});
