import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MediaCandidate, type MetadataProvider, partialOf, scan } from "@namarr/core";
import {
  allItems,
  type Db,
  failInterruptedJobs,
  insertOperation,
  listLibraryTitles,
  listOperations,
  OPEN,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { isOwnNfo, NfoService } from "~/server/nfo.server";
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
  details: async (kind) => ({ ...show(name), kind }),
  episodes: async () => [
    { season: 0, episode: 1, title: "Special" },
    { season: 1, episode: 1, title: 'Tom & "Jerry" <1>', airDate: "2001-02-03", overview: "see imdb.com/title/tt0000001", id: "101" },
    { season: 1, episode: 2, title: "Second", id: "102" },
    { season: 1, episode: 3, title: "Third", id: "103" },
    { season: 2, episode: 1, absolute: 14, title: "Fourteenth", id: "201" },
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
        // namarr's own is not moved as a file of its own: it is written anew where its video went
        ["skipped", "Show - S01E05.nfo", null],
        ["done", "Show - S01E05.mkv", null],
      ]),
    );
    const text = await read("Show/Season 01/Show - S01E05.nfo");
    expect(text).toContain("<episode>5</episode>");
    expect(text).toContain("Tom &amp;");
  });
});

describe("was schiefgehen kann", () => {
  const E = "Show/Season {s00}/Show - S{s00}E{e00}";
  const ep = (episode: number) => ({ provider: "tvdb", kind: "series", id: "7", episodes: [{ season: 1, episode }] });
  const run = async (decided: Record<string, object>, extra: object = {}, by = jobs, wait = true) => {
    const paths = Object.keys(decided).map(at);
    const named = Object.fromEntries(Object.entries(decided).map(([f, d]) => [at(f), d]));
    const base = { mode: "media", action: "move", conflictPolicy: "skip", targetRoot: tmp, template: { episode: E, movie: "Movies/{n}" } };
    const job = await by.create({ paths, config: { ...base, decided: named, ...extra } as never });
    await by.idle();
    const running = by.executeNow(job.id);
    if (wait) await running;
    return { job, item: allItems(db, job.id)[0]! };
  };
  /** The server stops for good when the files are moved and their info files not yet looked after. */
  const stopBeforeInfoFiles = async (decided: Record<string, object>) => {
    let asked = () => {};
    const reached = new Promise<void>((r) => (asked = r));
    const dead = new JobService({ db, bus: new EventBus(), log, provider: () => provider(source) });
    (dead as unknown as { followInfoFiles: () => Promise<void> }).followInfoFiles = () => {
      asked();
      return new Promise(() => {});
    };
    const started = await run(decided, {}, dead, false);
    await reached;
    return started;
  };
  const restart = async () => {
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
  };
  const beside = (file: string) => fs.readFile(file.replace(/\.mkv$/, ".nfo"), "utf8").catch(() => "");

  it("holt nach einem Absturz zwischen Umbenennen und Infodatei die Datei nach", async () => {
    await writeAll(await library());
    const { job } = await stopBeforeInfoFiles({ [video(1)]: ep(2) });
    expect(await names("Show/Season 01")).not.toContain("Show - S01E02.nfo");
    await restart();
    expect(allItems(db, job.id)[0]!.state).toBe("done");
    expect(await read(info(2))).toContain("<episode>2</episode>");
  });

  it("vergisst, was nur vorgemerkt und nie geschrieben wurde", async () => {
    await library();
    insertOperation(db, { action: "nfo", fromPath: at(info(1)), toPath: at(info(1)), size: 1, inode: 0, digest: "x", undoneAt: OPEN });
    await restart();
    expect(db.$client.query("SELECT count(*) AS n FROM operations").get()).toEqual({ n: 0 });
  });

  it.each(["geändert", "gelöscht"])("hält das Zurücknehmen eines Tauschs nicht auf, wenn eine Infodatei %s wurde", async (what) => {
    await writeAll(await library([1, 2]));
    const { job } = await run({ [video(1)]: ep(2), [video(2)]: ep(1) });
    if (what === "geändert") await fs.writeFile(at(info(1)), "mine");
    else await fs.rm(at(info(1)));
    await jobs.undo({ jobId: job.id });
    expect([await read(video(1)), await read(video(2))]).toEqual([video(1), video(2)]);
    const all = await Promise.all((await names("Show/Season 01")).map((n) => read(`Show/Season 01/${n}`)));
    if (what === "geändert") expect(all).toContain("mine");
  });

  it("fragt die Quelle nicht, während andere Dateiaufgaben warten müssen", async () => {
    const titleId = await library();
    const { rows } = await nfo.preview(titleId);
    let inQueue = false;
    let asked = false;
    const p = provider("tvdb");
    const slow = new NfoService({
      db,
      log,
      provider: () => ({
        ...p,
        episodes: async (...args) => {
          asked ||= inQueue;
          return p.episodes(...args);
        },
      }),
      inFileQueue: async (work) => {
        inQueue = true;
        try {
          return await work();
        } finally {
          inQueue = false;
        }
      },
      refresh: async () => {},
    });
    expect((await slow.write(titleId, [{ fileId: rows[0]!.fileId, digest: rows[0]!.digest! }])).written).toBe(1);
    expect(asked).toBe(false);
  });

  it("steht im Verlauf, bevor die Datei da ist", async () => {
    const titleId = await library();
    db.$client.run("CREATE TRIGGER stop BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT, 'stop'); END");
    await writeAll(titleId).catch(() => {});
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv"]);
  });

  it("kennt eine Datei als eigene, wenn der Server gleich nach dem Schreiben stoppt", async () => {
    const titleId = await library();
    db.$client.run("CREATE TRIGGER stop BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT, 'stop'); END");
    await writeAll(titleId).catch(() => {});
    db.$client.run("DROP TRIGGER stop");
    // The next look settles what was noted
    await nfo.preview(titleId);
    expect(await isOwnNfo(db, at(info(1)))).toBe(true);
  });

  it("legt die alte Datei zurück, wenn der Server beim Ersetzen ohne Hardlinks stoppte", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const old = await read(info(1));
    // As such a stop leaves it: the old one aside, the new one still under its partial name, the entry noted
    const backup = `${at(info(1))}.namarr-bak-1`;
    await fs.rename(at(info(1)), backup);
    await fs.writeFile(partialOf(at(info(1))), "new");
    insertOperation(db, {
      action: "nfo-renew",
      fromPath: at(info(1)),
      toPath: at(info(1)),
      size: 3,
      inode: 0,
      backupPath: backup,
      digest: "x",
      undoneAt: OPEN,
    });
    await restart();
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("same");
    expect(await read(info(1))).toBe(old);
  });

  it("lässt nach dem Zurücknehmen in anderer Reihenfolge nichts liegen", async () => {
    await writeAll(await library());
    const [write] = listOperations(db);
    const { job } = await rename(video(1), 2);
    const { failed } = await jobs.undo({ operationIds: [write!.id] });
    await jobs.undo({ jobId: job.id });
    if (failed.length) await jobs.undo({ operationIds: [write!.id] });
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv"]);
  });

  it.each([false, true])("nimmt einen Tausch zurück, auch wenn die Sicherungen geleert sind: %s", async (empty) => {
    await writeAll(await library([1, 2]));
    const { job } = await run({ [video(1)]: ep(2), [video(2)]: ep(1) });
    expect(await read(video(1))).toBe(video(2));
    if (empty) await jobs.deleteBackups({ olderThanDays: -1 });
    await jobs.undo({ jobId: job.id });
    expect(await read(video(1))).toBe(video(1));
    // No info file may say another episode than its video
    for (const n of [1, 2]) expect(await beside(at(video(n)))).not.toContain(`<episode>${3 - n}</episode>`);
  });

  it("nimmt das Neuschreiben allein nicht zurück, solange das Video umbenannt ist", async () => {
    await writeAll(await library());
    await rename(video(1), 2);
    const renewed = listOperations(db).find((o) => o.action.startsWith("nfo") && o.jobId !== null)!;
    expect((await jobs.undo({ operationIds: [renewed.id] })).failed).toHaveLength(1);
    expect(await read(info(2))).toContain("<episode>2</episode>");
  });

  it("gibt dem zurückgeholten Inhalt die jetzige Zeit, damit der Medienserver ihn liest", async () => {
    await writeAll(await library());
    await fs.utimes(at(info(1)), new Date(0), new Date(0));
    const { job } = await rename(video(1), 2);
    await jobs.undo({ jobId: job.id });
    expect((await fs.stat(at(info(1)))).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  it("sagt es, wenn eine mitgenommene Infodatei andere Nummern nennt", async () => {
    await writeAll(await library());
    await fs.rename(at("Show"), at("Show (2001)"));
    const { items } = await rename("Show (2001)/Season 01/Show - S01E01.mkv", 2);
    expect(items[0]!.error).toContain("nfo_error_numbers");
    expect(await read(info(2))).toContain("<episode>1</episode>");
  });

  it("lässt an einem Film keine Datei einer Folge stehen", async () => {
    await writeAll(await library());
    const { job, item } = await run({ [video(1)]: { provider: "tvdb", kind: "movie", id: "7", episodes: [] } });
    expect(item.state).toBe("done");
    expect(await beside(item.targetPath!)).not.toContain("<episodedetails>");
    expect(item.error).toContain("nfo_error_setAside");
    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await read(info(1))).toContain("<episodedetails>");
  });

  it("lässt keine alte Folge stehen, wenn der neue Name keine Nummer hat", async () => {
    await writeAll(await library());
    const { item } = await run({ [video(1)]: ep(2) }, { template: { episode: "Show/Season {s00}/{t}" } });
    expect(item.targetPath).toContain("Second.mkv");
    expect(await beside(item.targetPath!)).not.toContain("Jerry");
    expect(item.error).toContain("nfo_error_setAside");
  });

  it("schreibt bei absoluter Nummer im Namen die Folge, die es gibt", async () => {
    const titleId = await library([]);
    await put("Show/Show - 014.mkv");
    upsertLibraryFile(db, { titleId, path: at("Show/Show - 014.mkv"), size: 1, season: 2, episode: 1 });
    const [row] = (await nfo.preview(titleId)).rows;
    expect(row!.content).toMatch(/<season>2<\/season>\s*<episode>1<\/episode>/);
  });

  it("sagt es, wenn der Download eine eigene .nfo mitbringt und deshalb keine geschrieben wird", async () => {
    setSettings(db, { episodeNfo: true });
    await put("new/a.mkv");
    await put("new/a.nfo", "ASCII");
    const { items } = await rename("new/a.mkv", 2);
    expect(items[0]!.error).toContain("nfo_error_otherThere");
  });

  it("lässt beim Überschreiben unsere Datei nicht der Textdatei eines Downloads weichen", async () => {
    await writeAll(await library());
    await put("new/a.mkv", "better");
    await put("new/a.nfo", "ASCII");
    await run({ "new/a.mkv": ep(1) }, { conflictPolicy: "overwrite" });
    expect(await read(video(1))).toBe("better");
    expect(await read(info(1))).toContain("<episodedetails>");
  });

  it("liest jeden Ordner nur einmal je Vorschau", async () => {
    const titleId = await library([1, 2, 3]);
    let listed = 0;
    const real = nfo.listing;
    nfo.listing = (dir) => {
      listed++;
      return real(dir);
    };
    await nfo.preview(titleId);
    expect(listed).toBe(1);
  });
});

/**
 * Mixed up at random, with the user editing info files and videos in between: nothing they wrote is lost or put away,
 * and namarr's own never names another episode than the video it lies next to.
 */
describe("durcheinander", () => {
  const E = "Show/Season {s00}/Show - S{s00}E{e00}";

  it.each([1, 2, 3, 4, 5, 6])(
    "Tausch, Zurücknehmen, Ändern von Hand, geleerte Sicherungen, Stopps (%i)",
    async (seed) => {
      let state = seed * 7919;
      const random = (n: number) => {
        state = (state * 48271) % 2147483647;
        return state % n;
      };
      const titleId = await library([1, 2, 3]);
      await put(info(3), "by hand");
      await writeAll(titleId);
      const done: number[] = [];
      const steps: string[] = [];
      /** What the user wrote, wherever it is meant to be. */
      const written = new Set(["by hand"]);
      const folder = () => names("Show/Season 01");
      /** The number each video lies at now. */
      const where = async () => {
        const out = new Map<number, number>();
        for (const name of await folder()) {
          const number = /E0(\d)\.mkv$/.exec(name)?.[1];
          if (!number) continue;
          out.set(Number(/S01E0(\d)\.mkv/.exec(await read(`Show/Season 01/${name}`))![1]), Number(number));
        }
        return out;
      };
      /** A service that stops for good when its files have moved. */
      const stopping = () => {
        let asked = () => {};
        const reached = new Promise<void>((r) => (asked = r));
        const dead = new JobService({ db, bus: new EventBus(), log, provider: () => provider("tvdb") });
        (dead as unknown as { followInfoFiles: () => Promise<void> }).followInfoFiles = () => {
          asked();
          return new Promise(() => {});
        };
        return { dead, reached };
      };
      /** The start after a stop, itself stopped once more now and then. */
      const startAgain = async () => {
        if (random(2)) {
          const { dead, reached } = stopping();
          const resumed = dead.resume(failInterruptedJobs(db));
          await Promise.race([reached, resumed]);
          steps.push("stop");
        }
        await jobs.resume(failInterruptedJobs(db));
        await jobs.idle();
      };
      const swap = async () => {
        const now = await where();
        if (now.size < 3) return;
        const a = 1 + random(3);
        const b = 1 + ((a + random(2)) % 3);
        const decided = Object.fromEntries(
          [
            [a, b],
            [b, a],
          ].map(([from, to]) => [
            at(video(now.get(from!)!)),
            { provider: "tvdb", kind: "series", id: "7", episodes: [{ season: 1, episode: now.get(to!)! }] },
          ]),
        );
        const stopped = random(3) === 0 ? stopping() : undefined;
        const by = stopped?.dead ?? jobs;
        const config = { mode: "media", action: "move", conflictPolicy: "skip", targetRoot: tmp, template: { episode: E }, decided };
        const job = await by.create({ paths: Object.keys(decided), config: config as never });
        await by.idle();
        const running = by.executeNow(job.id);
        if (stopped) {
          await Promise.race([stopped.reached, running]);
          await startAgain();
        } else await running;
        done.push(job.id);
      };
      const undo = async () => {
        const id = done.pop();
        if (id === undefined) return;
        if (random(3)) return void (await jobs.undo({ jobId: id }));
        const stopped = stopping();
        const undoing = stopped.dead.undo({ jobId: id });
        await Promise.race([stopped.reached, undoing]);
        await startAgain();
      };
      const edit = async () => {
        const infos = (await folder()).filter((n) => n.endsWith(".nfo"));
        if (!infos.length) return;
        const file = `Show/Season 01/${infos[random(infos.length)]}`;
        const mine = `mine ${steps.length}`;
        const old = await read(file);
        for (const part of written) if (old.includes(part)) written.delete(part);
        await fs.writeFile(at(file), `${old} ${mine}`);
        written.add(`${old} ${mine}`);
      };
      const touch = async () => {
        const videos = (await folder()).filter((n) => n.endsWith(".mkv"));
        await fs.appendFile(at(`Show/Season 01/${videos[random(videos.length)]}`), " changed");
      };
      const act = { swap, undo, edit, touch, empty: () => jobs.deleteBackups({ olderThanDays: -1 }), write: () => writeAll(titleId) };
      const kinds = ["swap", "swap", "undo", "undo", "edit", "edit", "empty", "write", "touch"] as const;

      for (let step = 0; step < 12; step++) {
        const kind = step ? kinds[random(kinds.length)]! : "swap";
        steps.push(kind);
        await act[kind]();

        const context = steps.join();
        const there = await folder();
        const texts = await Promise.all(there.filter((n) => !n.includes(".namarr-bak-")).map((n) => read(`Show/Season 01/${n}`)));
        expect((await where()).size, context).toBe(3);
        for (const mine of written)
          expect(
            texts.some((t) => t.includes(mine)),
            `${context}: ${mine}`,
          ).toBe(true);
        for (const name of there.filter((n) => n.endsWith(".nfo"))) {
          if (!(await isOwnNfo(db, at(`Show/Season 01/${name}`)))) continue;
          expect(there, context).toContain(name.replace(/nfo$/, "mkv"));
          expect(await read(`Show/Season 01/${name}`), context).toContain(`<episode>${/E0(\d)\.nfo/.exec(name)![1]}</episode>`);
        }
      }
    },
    30_000,
  );
});

/** The second round of the review: what was undone or caught up in steps that could part. */
describe("Video und Infodatei gehen nicht auseinander", () => {
  const E = "Show/Season {s00}/Show - S{s00}E{e00}";
  const ep = (episode: number) => ({ provider: "tvdb", kind: "series", id: "7", episodes: [{ season: 1, episode }] });
  const run = async (decided: Record<string, object>, template = E, by = jobs, wait = true) => {
    const named = Object.fromEntries(Object.entries(decided).map(([f, d]) => [at(f), d]));
    const config = {
      mode: "media",
      action: "move",
      conflictPolicy: "skip",
      targetRoot: tmp,
      template: { episode: template },
      decided: named,
    };
    const job = await by.create({ paths: Object.keys(named), config: config as never });
    await by.idle();
    const running = by.executeNow(job.id);
    if (wait) await running;
    return job;
  };
  const beside = (file: string) => fs.readFile(file.replace(/\.mkv$/, ".nfo"), "utf8").catch(() => "");
  const visible = async () => (await names("Show/Season 01")).filter((n) => !n.includes(".namarr-"));
  /** A service that stops for good where it would look after the info files. */
  const stopping = () => {
    let asked = () => {};
    const reached = new Promise<void>((r) => (asked = r));
    const dead = new JobService({ db, bus: new EventBus(), log, provider: () => provider(source) });
    (dead as unknown as { followInfoFiles: () => Promise<void> }).followInfoFiles = () => {
      asked();
      return new Promise(() => {});
    };
    return { dead, reached };
  };

  it("nimmt nach geleerten Sicherungen nichts weg, wenn das Video nicht zurück kann", async () => {
    await writeAll(await library());
    const job = await run({ [video(1)]: ep(2) });
    await jobs.deleteBackups({ olderThanDays: -1 });
    await put(video(1), "ein anderes Video");
    await jobs.undo({ jobId: job.id });
    expect(await visible()).toContain("Show - S01E02.mkv");
    expect(await read(info(2))).toContain("<episode>2</episode>");
  });

  it("warnt bei einer von Hand geschriebenen Datei nur mit Titel nicht vor falschen Nummern", async () => {
    await put("other/x.mkv");
    await put("other/x.nfo", "<episodedetails><title>Mein Titel</title></episodedetails>");
    await writeAll(await library([3]));
    const { items } = await rename("other/x.mkv", 2);
    expect(await read(info(2))).toContain("Mein Titel");
    expect(items[0]!.error).toBeNull();
  });

  it("lässt bei einem Tausch, der nicht zurückgehen kann, neben keinem Video die falsche Folge", async () => {
    await writeAll(await library([1, 2]));
    const job = await run({ [video(1)]: ep(2), [video(2)]: ep(1) });
    await fs.appendFile(at(info(2)), "<!-- mine -->");
    await jobs.undo({ jobId: job.id });
    expect(await beside(at(video(1)))).not.toContain("<episode>2</episode>");
    expect(await read(info(2))).toContain("<!-- mine -->");
  });

  it("holt die Infodatei auch nach zwei Stopps nach", async () => {
    await writeAll(await library());
    const first = stopping();
    await run({ [video(1)]: ep(2) }, E, first.dead, false);
    await first.reached;
    const second = stopping();
    void second.dead.resume(failInterruptedJobs(db));
    await second.reached;
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    expect(await read(info(2))).toContain("<episode>2</episode>");
  });

  it("holt beim Zurücknehmen nach einem Stopp die Infodatei beim nächsten Start nach", async () => {
    await writeAll(await library());
    const job = await run({ [video(1)]: ep(2) });
    const { dead, reached } = stopping();
    void dead.undo({ jobId: job.id });
    await reached;
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    expect((await visible()).sort()).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
    expect(await read(info(1))).toContain("<episode>1</episode>");
  });

  it("nimmt die Datei mit zurück, die nicht mehr gepasst hatte, auch wenn sie schon wieder da ist", async () => {
    await writeAll(await library());
    const before = await read(info(1));
    const job = await run({ [video(1)]: ep(2) }, "Show/Season 01/{t}");
    await put(info(1), before);
    await jobs.undo({ jobId: job.id });
    expect((await visible()).sort()).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
  });

  it("ändert beim Ansehen der Vorschau nichts auf der Platte, auch nach einem Stopp nicht", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const backup = `${at(info(1))}.namarr-bak-1`;
    await fs.rename(at(info(1)), backup);
    await fs.writeFile(partialOf(at(info(1))), "new");
    insertOperation(db, {
      action: "nfo-renew",
      fromPath: at(info(1)),
      toPath: at(info(1)),
      size: 3,
      inode: 0,
      backupPath: backup,
      digest: "x",
      undoneAt: OPEN,
    });
    const before = (await names("Show/Season 01")).join();
    await nfo.preview(titleId);
    expect((await names("Show/Season 01")).join()).toBe(before);
  });
});

/** Third round: a file that is not namarr's own travels with its video and is never set aside. */
describe("fremde Dateien bleiben die des Benutzers", () => {
  const E = "Show/Season {s00}/Show - S{s00}E{e00}";
  const ep = (episode: number) => ({ provider: "tvdb", kind: "series", id: "7", episodes: [{ season: 1, episode }] });
  const run = async (decided: Record<string, object>) => {
    const named = Object.fromEntries(Object.entries(decided).map(([f, d]) => [at(f), d]));
    const config = { mode: "media", action: "move", conflictPolicy: "skip", targetRoot: tmp, template: { episode: E }, decided: named };
    const job = await jobs.create({ paths: Object.keys(named), config: config as never });
    await jobs.idle();
    await jobs.executeNow(job.id);
    return job;
  };
  const beside = (file: string) => fs.readFile(file.replace(/\.mkv$/, ".nfo"), "utf8").catch(() => "");
  const everything = async () => Promise.all((await names("Show/Season 01")).map((n) => read(`Show/Season 01/${n}`)));
  const swapped = async () => {
    await library([1, 2]);
    await put(info(1), "von Hand 1");
    await put(info(2), "von Hand 2");
    const job = await run({ [video(1)]: ep(2), [video(2)]: ep(1) });
    await fs.writeFile(at(info(1)), "von Hand 2, verbessert");
    return job;
  };

  it("legt eine nach dem Tausch geänderte nie in die Sicherung: auch nach dem Aufräumen ist sie da", async () => {
    const job = await swapped();
    await jobs.undo({ jobId: job.id });
    await jobs.deleteBackups({ olderThanDays: -1 });
    expect(await everything()).toContain("von Hand 2, verbessert");
  });

  it("nimmt sie mit ihrem Video zurück, was auch immer jetzt darin steht", async () => {
    const job = await swapped();
    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await beside(at(video(2)))).toBe("von Hand 2, verbessert");
    expect(await beside(at(video(1)))).toBe("von Hand 1");
  });

  it("fasst sie nicht an, wenn der Tausch gar nicht zurück kann", async () => {
    const job = await swapped();
    await fs.appendFile(at(video(2)), " changed");
    await jobs.undo({ jobId: job.id });
    expect(await read(video(1))).toBe(video(2));
    expect(await beside(at(video(1)))).toBe("von Hand 2, verbessert");
  });

  it("nimmt eine geänderte auch nach einem einfachen Verschieben mit zurück", async () => {
    await put(video(1));
    await put(info(1), "von Hand");
    const job = await run({ [video(1)]: ep(2) });
    await fs.writeFile(at(info(2)), "von Hand, verbessert");
    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await read(info(1))).toBe("von Hand, verbessert");
  });

  it("lässt nach einem verweigerten Tausch neben keinem Video die falsche Folge", async () => {
    await writeAll(await library([1, 2]));
    const job = await run({ [video(1)]: ep(2), [video(2)]: ep(1) });
    const before = await everything();
    await fs.appendFile(at(video(2)), " changed");
    await jobs.undo({ jobId: job.id });
    expect(await read(video(1))).toBe(video(2));
    expect(await beside(at(video(1)))).not.toContain("<episode>2</episode>");
    expect((await everything()).filter((t) => t.includes("episodedetails"))).toEqual(before.filter((t) => t.includes("episodedetails")));
  });

  it("lässt nach dem Zurücknehmen keine Infodatei liegen, die vorher nicht da war", async () => {
    await library([1, 2]);
    setSettings(db, { episodeNfo: true });
    const job = await run({ [video(1)]: ep(2), [video(2)]: ep(3) });
    expect(await names("Show/Season 01")).toHaveLength(4);
    await jobs.undo({ jobId: job.id });
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv", "Show - S01E02.mkv"]);
  });

  it("gibt beim Zurücknehmen eine Folge nach der anderen jeder ihre Infodatei wieder", async () => {
    await writeAll(await library([1, 2]));
    const before = [await read(info(1)), await read(info(2))];
    const job = await run({ [video(1)]: ep(2), [video(2)]: ep(3) });
    const item = (n: number) => allItems(db, job.id).find((i) => i.sourcePath === at(video(n)))!.id;
    await jobs.undo({ jobId: job.id, itemIds: [item(1)] });
    await jobs.undo({ jobId: job.id, itemIds: [item(2)] });
    expect([await read(video(1)), await read(video(2))]).toEqual([video(1), video(2)]);
    expect([await beside(at(video(1))), await beside(at(video(2)))]).toEqual(before);
  });

  // As on main, where the way back of the user's file is taken: the same files end up with the same content
  it("verhält sich wie ohne Infodateien, wenn der Rückweg einer fremden belegt ist", async () => {
    await put(video(1));
    await put(info(1), "von Hand");
    const job = await run({ [video(1)]: ep(2) });
    await put(info(1), "etwas anderes");
    const { failed } = await jobs.undo({ jobId: job.id });
    expect(failed).toHaveLength(1);
    expect(await names("Show/Season 01")).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo", "Show - S01E02.nfo"]);
    expect([await read(info(1)), await read(info(2))]).toEqual(["etwas anderes", "von Hand"]);
  });
});
