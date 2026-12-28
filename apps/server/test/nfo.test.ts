import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MediaCandidate, type MetadataProvider, scan } from "@namarr/core";
import {
  allItems,
  type Db,
  listLibraryTitles,
  listOperations,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { isOwnNfo, NfoService, orphanedNfo } from "~/server/nfo.server";
import { filesOf } from "~/server/watched-files.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let nfo: NfoService;
let refreshed: number;

const show = (provider: "tvdb" | "tmdb"): MediaCandidate => ({ provider, id: "7", kind: "series", title: "Show", year: 2001 });
const provider = (name: "tvdb" | "tmdb"): MetadataProvider => ({
  name,
  searchMovie: async () => [],
  searchSeries: async () => [show(name)],
  details: async () => show(name),
  episodes: async () => [
    { season: 0, episode: 1, title: "Special" },
    { season: 1, episode: 1, title: 'Tom & "Jerry" <1>', airDate: "2001-02-03", overview: "see imdb.com/title/tt0000001", id: "101" },
    { season: 1, episode: 2, title: "Second", id: "102" },
    { season: 1, episode: 3, title: "Third", id: "103" },
  ],
});
let source: "tvdb" | "tmdb";
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-nfo-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  source = "tvdb";
  refreshed = 0;
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider(source), log });
  nfo = new NfoService({
    db,
    log,
    provider: () => provider(source),
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: async () => void refreshed++,
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const at = (rel: string) => path.join(tmp, rel);
const put = async (rel: string, content = rel) => {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true });
  await fs.writeFile(at(rel), content);
};
const read = (rel: string) => fs.readFile(at(rel), "utf8");
const names = async (rel: string) => (await fs.readdir(at(rel))).sort();

const video = (n: number) => `Show/Season 01/Show - S01E0${n}.mkv`;
const info = (n: number) => `Show/Season 01/Show - S01E0${n}.nfo`;

/** A library with these episodes of the series. */
async function library(episodes: number[] = [1], rel = video) {
  const title = upsertLibraryTitle(db, { provider: source, externalId: "7", kind: "series", title: "Show", rootFolder: tmp });
  for (const n of episodes) {
    await put(rel(n));
    upsertLibraryFile(db, { titleId: title.id, path: at(rel(n)), size: 1, season: 1, episode: n });
  }
  return title.id;
}

async function writeAll(titleId: number) {
  const { rows } = await nfo.preview(titleId);
  return nfo.write(
    titleId,
    rows.flatMap((r) => (r.state === "write" || r.state === "renew" ? [{ fileId: r.fileId, digest: r.digest! }] : [])),
  );
}

const undoAll = () => jobs.undo({ operationIds: listOperations(db, { limit: 100 }).map((o) => o.id) });

async function rename(from: string, episode: number, action: "move" | "copy" = "move") {
  const job = await jobs.create({
    paths: [at(from)],
    config: {
      mode: "media",
      action,
      conflictPolicy: "skip",
      targetRoot: tmp,
      template: { episode: "Show/Season {s00}/Show - S{s00}E{e00}" },
      decided: { [at(from)]: { provider: source, kind: "series", id: "7", episodes: [{ season: 1, episode }] } },
    },
  });
  await jobs.idle();
  jobs.executeNow(job.id);
  await jobs.idle();
  return { job, items: allItems(db, job.id) };
}

describe("Infodateien schreiben", () => {
  it("zeigt vorher, was drinsteht, schreibt genau das, steht im Verlauf und lässt sich zurücknehmen", async () => {
    const titleId = await library();
    const [row] = (await nfo.preview(titleId)).rows;
    expect(row).toMatchObject({ state: "write", name: "Show - S01E01.nfo" });
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv"]);

    expect(await writeAll(titleId)).toMatchObject({ written: 1, failed: [] });
    const text = await read(info(1));
    expect(text).toBe(row!.content);
    expect(text).toContain("<title>Tom &amp; &quot;Jerry&quot; &lt;1&gt;</title>");
    expect(text).toContain("<season>1</season>");
    expect(text).toContain("<episode>1</episode>");
    expect(text).toContain("<aired>2001-02-03</aired>");
    expect(text).toContain('<uniqueid type="tvdb" default="true">101</uniqueid>');
    expect(text).not.toContain("lockdata");
    expect(listOperations(db).map((o) => o.action)).toEqual(["nfo"]);
    expect(refreshed).toBe(1);
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("same");

    expect((await undoAll()).failed).toEqual([]);
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv"]);
  });

  it("schreibt für eine Doppelfolge zwei Blöcke", async () => {
    const titleId = upsertLibraryTitle(db, { provider: "tvdb", externalId: "7", kind: "series", title: "Show", rootFolder: tmp }).id;
    const file = "Show/Season 01/Show - S01E02E03.mkv";
    await put(file);
    upsertLibraryFile(db, { titleId, path: at(file), size: 1, season: 1, episode: 2, episodeEnd: 3 });
    await writeAll(titleId);
    const text = await read("Show/Season 01/Show - S01E02E03.nfo");
    expect(text.match(/<episodedetails>/g)).toHaveLength(2);
    expect(text.match(/<\?xml/g)).toHaveLength(1);
    expect(text).toContain("Second");
    expect(text).toContain("Third");
  });

  it("nimmt Specials als Staffel 0 und lässt Extras und Dateien mit anderen Nummern im Namen in Ruhe", async () => {
    const titleId = upsertLibraryTitle(db, { provider: "tvdb", externalId: "7", kind: "series", title: "Show", rootFolder: tmp }).id;
    for (const [rel, season, episode] of [
      ["Show/Specials/Show - S00E01.mkv", 0, 1],
      ["Show/Season 01/Extras/Show - S01E01.mkv", 1, 1],
      ["Show/Season 01/Show - S01E03.mkv", 1, 2],
    ] as const) {
      await put(rel);
      upsertLibraryFile(db, { titleId, path: at(rel), size: 1, season, episode });
    }
    const { rows } = await nfo.preview(titleId);
    expect(Object.fromEntries(rows.map((r) => [path.relative(tmp, r.path), r.state]))).toEqual({
      "Show/Specials/Show - S00E01.mkv": "write",
      "Show/Season 01/Extras/Show - S01E01.mkv": "skip",
      "Show/Season 01/Show - S01E03.mkv": "skip",
    });
    expect(rows.find((r) => r.season === 0)!.content).toContain("<season>0</season>");
  });
});

describe("fremde Infodateien", () => {
  it("werden weder überschrieben noch gelöscht, auch groß geschrieben oder anders benannt", async () => {
    const titleId = await library([1, 2]);
    await put(info(1), "mine");
    await put("Show/Season 01/SHOW - S01E02.NFO", "also mine");
    await put("Show/Season 01/episode.nfo", "mine too");
    const { rows } = await nfo.preview(titleId);
    expect(rows.map((r) => r.state)).toEqual(["kept", "kept"]);
    expect(
      await nfo.write(
        titleId,
        rows.map((r) => ({ fileId: r.fileId, digest: "x" })),
      ),
    ).toMatchObject({ written: 0 });
    expect(await read(info(1))).toBe("mine");
    expect(await read("Show/Season 01/SHOW - S01E02.NFO")).toBe("also mine");
    expect(await read("Show/Season 01/episode.nfo")).toBe("mine too");
    expect(await names("Show/Season 01")).toHaveLength(5);
  });

  it("ist auch unsere, sobald sie von Hand geändert wurde: sie bleibt, und Rückgängig fasst sie nicht an", async () => {
    const titleId = await library();
    await writeAll(titleId);
    await fs.appendFile(at(info(1)), "<!-- mine -->");
    expect((await nfo.preview(titleId)).rows[0]).toMatchObject({ state: "kept" });
    expect((await undoAll()).failed).toHaveLength(1);
    expect(await read(info(1))).toContain("<!-- mine -->");
  });

  it("wird nicht durch einen symbolischen Link hindurch geschrieben", async () => {
    const titleId = await library();
    await put("elsewhere.txt", "keep");
    await fs.symlink(at("elsewhere.txt"), at(info(1)));
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("kept");
    await writeAll(titleId);
    expect(await read("elsewhere.txt")).toBe("keep");
  });

  it("die nach der Vorschau dazukam, bleibt", async () => {
    const titleId = await library();
    const [row] = (await nfo.preview(titleId)).rows;
    await put(info(1), "mine");
    const result = await nfo.write(titleId, [{ fileId: row!.fileId, digest: row!.digest! }]);
    expect(result).toMatchObject({ written: 0, failed: [{ file: "Show - S01E01.nfo" }] });
    expect(await read(info(1))).toBe("mine");
  });
});

describe("Umbenennen", () => {
  it("schreibt unsere Datei mit den neuen Nummern neu, und Rückgängig bringt den alten Inhalt zurück", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const before = await read(info(1));
    const { job } = await rename(video(1), 2);
    expect(await read(info(2))).toContain("<episode>2</episode>");
    expect(await read(info(2))).toContain("Second");

    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await read(info(1))).toBe(before);
    expect((await names("Show/Season 01")).filter((n) => !n.startsWith(".")).sort()).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
    expect(await isOwnNfo(db, at(info(1)))).toBe(true);
  });

  it("lässt keinen Titel der alten Folge stehen, wenn die neue bei der Quelle keinen hat", async () => {
    const titleId = await library();
    await writeAll(titleId);
    await rename(video(1), 4);
    const text = await read("Show/Season 01/Show - S01E04.nfo");
    expect(text).toContain("<episode>4</episode>");
    expect(text).not.toContain("<title>");
    expect(text).not.toContain("<aired>");
  });

  it("schreibt die Nummern aus dem neuen Namen, auch wenn sie nicht die der Quelle sind, mit dem Titel der Folge", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const job = await jobs.create({
      paths: [at(video(1))],
      config: {
        mode: "media",
        action: "move",
        conflictPolicy: "skip",
        targetRoot: tmp,
        template: { episode: "Show/Season 01/Show - S01E09" },
        decided: { [at(video(1))]: { provider: "tvdb", kind: "series", id: "7", episodes: [{ season: 1, episode: 2 }] } },
      },
    });
    await jobs.idle();
    jobs.executeNow(job.id);
    await jobs.idle();
    const text = await read("Show/Season 01/Show - S01E09.nfo");
    expect(text).toContain("<episode>9</episode>");
    expect(text).toContain("Second");
  });

  it("nimmt eine fremde Datei unverändert mit", async () => {
    await put(video(1));
    await put(info(1), "<episodedetails><season>1</season><episode>1</episode></episodedetails>");
    await rename(video(1), 2);
    expect(await read(info(2))).toBe("<episodedetails><season>1</season><episode>1</episode></episodedetails>");
  });

  it("schreibt mit der Einstellung Dateien für Serien einer anderen Quelle als TMDB", async () => {
    setSettings(db, { episodeNfo: true });
    await put("new/a.mkv");
    const { job } = await rename("new/a.mkv", 2);
    expect(await read(info(2))).toContain("Second");
    expect(await isOwnNfo(db, at(info(2)))).toBe(true);
    await jobs.undo({ jobId: job.id });
    expect(await names("new")).toEqual(["a.mkv"]);
    await expect(fs.stat(at(info(2)))).rejects.toThrow();
  });

  it("schreibt ohne die Einstellung und für TMDB in Sendereihenfolge nichts", async () => {
    await put("new/a.mkv");
    await rename("new/a.mkv", 2);
    await expect(fs.stat(at(info(2)))).rejects.toThrow();
    setSettings(db, { episodeNfo: true });
    source = "tmdb";
    await put("new/b.mkv");
    await rename("new/b.mkv", 3);
    await expect(fs.stat(at(info(3)))).rejects.toThrow();
  });
});

describe("wer sonst Infodateien anfasst", () => {
  it("hält unsere Datei nicht für einen Hinweis darauf, was ein Video ist", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const text = await read(info(1));
    const { nfoEvidence } = await import("~/server/job-evidence.server");
    expect(await nfoEvidence(db, at(info(1)))).toBeUndefined();
    await put("other.nfo", `${text}<!-- by hand -->`);
    expect(await nfoEvidence(db, at("other.nfo"))).toBe("tt0000001");
  });

  it("nimmt sie beim Löschen eines Titels mit dem Video mit", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const files = await filesOf({ kind: "series", videos: [at(video(1))], others: [], roots: [tmp] });
    expect(files.map((f) => path.basename(f.path))).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
  });

  it("sieht in einer Infodatei allein keinen neuen Download", async () => {
    await put("in/Show - S01E01.nfo");
    expect((await scan(at("in"))).files).toEqual([]);
  });

  it("kennt den Titel weiter, auch wenn die Datei zurückgenommen wird", async () => {
    const titleId = await library();
    await writeAll(titleId);
    await undoAll();
    expect(listLibraryTitles(db)).toHaveLength(1);
  });
});

describe("eine bessere Version", () => {
  it("nimmt unsere Datei des ersetzten Videos in die Sicherung mit, wenn das neue anders heißt, sonst bleibt sie", async () => {
    const titleId = await library();
    await writeAll(titleId);
    expect(await orphanedNfo(db, at(video(1)), at("Show/Season 01/Show - S01E01 (1080p).mkv"))).toEqual([at(info(1))]);
    expect(await orphanedNfo(db, at(video(1)), at("Show/Season 01/Show - S01E01.mp4"))).toEqual([]);
    await fs.writeFile(at(info(1)), "mine");
    expect(await orphanedNfo(db, at(video(1)), at("Show/Season 01/other.mkv"))).toEqual([]);
  });
});

describe("Umbenennen nach Regeln", () => {
  it("behält den Titel unserer Datei und schreibt nur die neuen Nummern hinein", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const job = await jobs.create({
      // By rules every file is one of its own: the info file is renamed along because it is picked too
      paths: [at(video(1)), at(info(1))],
      config: {
        mode: "rules",
        action: "move",
        conflictPolicy: "skip",
        rules: [{ type: "replace", find: "E01", replace: "E05" }],
      },
    });
    await jobs.idle();
    jobs.executeNow(job.id);
    await jobs.idle();
    expect(allItems(db, job.id).map((i) => [i.state, path.basename(i.targetPath ?? ""), i.error])).toEqual(
      expect.arrayContaining([
        ["done", "Show - S01E05.nfo", null],
        ["done", "Show - S01E05.mkv", null],
      ]),
    );
    const text = await read("Show/Season 01/Show - S01E05.nfo");
    expect(text).toContain("<episode>5</episode>");
    expect(text).toContain("Tom &amp;");
  });
});
