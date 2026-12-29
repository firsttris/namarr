import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MediaCandidate, type MetadataProvider, partialOf, scan } from "@namarr/core";
import {
  allItems,
  type Db,
  insertOperation,
  listLibraryFiles,
  listOperations,
  OPEN,
  openDatabase,
  setFileMedia,
  setSettings,
  syncLibraryEpisodes,
  updateItem,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { nfoEvidence } from "~/server/job-evidence.server";
import { JobService } from "~/server/jobs.server";
import { NfoService, settleNfo } from "~/server/nfo.server";
import { filesOf } from "~/server/watched-files.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let nfo: NfoService;
let refreshed: number;

const EPISODES = [
  { season: 0, episode: 1, title: "Special" },
  { season: 1, episode: 1, title: 'Tom & "Jerry" <1>', airDate: "2001-02-03", overview: "see imdb.com/title/tt0000001", id: "101" },
  { season: 1, episode: 2, title: "Second", id: "102" },
  { season: 1, episode: 3, title: "Third", id: "103" },
  { season: 2, episode: 1, absolute: 14, title: "Fourteenth", id: "201" },
];
const show: MediaCandidate = { provider: "tvdb", id: "7", kind: "series", title: "Show", year: 2001 };
const provider: MetadataProvider = {
  name: "tvdb",
  searchMovie: async () => [],
  searchSeries: async () => [show],
  details: async () => show,
  episodes: async () => EPISODES.map((e) => ({ ...e, title: retitled ? `${retitled} ${e.episode}` : e.title })),
};
/** What the source puts before every title once it says something else. */
let retitled = "";
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-nfo-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  refreshed = 0;
  retitled = "";
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log });
  nfo = new NfoService({
    db,
    log,
    provider: () => provider,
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
const names = async (rel = "Show/Season 01") => (await fs.readdir(at(rel))).sort();
const visible = async () => (await names()).filter((n) => !n.includes(".namarr-"));

const video = (n: number) => `Show/Season 01/Show - S01E0${n}.mkv`;
const info = (n: number) => `Show/Season 01/Show - S01E0${n}.nfo`;

/** A library with these episodes of the series. */
async function library(episodes: number[] = [1]) {
  const title = upsertLibraryTitle(db, { provider: "tvdb", externalId: "7", kind: "series", title: "Show", rootFolder: tmp });
  syncLibraryEpisodes(
    db,
    title.id,
    EPISODES.map((e) => ({ season: e.season, episode: e.episode, title: e.title, absolute: e.absolute ?? null, airDate: null })),
  );
  for (const n of episodes) {
    await put(video(n));
    upsertLibraryFile(db, { titleId: title.id, path: at(video(n)), size: 1, season: 1, episode: n });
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

/** A job that moves videos to other episodes of the series. */
async function rename(moves: Record<number, number>) {
  const decided = Object.fromEntries(
    Object.entries(moves).map(([from, episode]) => [
      at(video(Number(from))),
      { provider: "tvdb" as const, kind: "series" as const, id: "7", episodes: [{ season: 1, episode }] },
    ]),
  );
  const job = await jobs.create({
    paths: Object.keys(decided),
    config: {
      mode: "media",
      action: "move",
      conflictPolicy: "skip",
      targetRoot: tmp,
      template: { episode: "Show/Season {s00}/Show - S{s00}E{e00}" },
      decided,
    },
  });
  await jobs.idle();
  await jobs.executeNow(job.id);
  return job;
}

describe("Infodateien schreiben", () => {
  it("zeigt vorher, was drinsteht, schreibt genau das, steht im Verlauf und lässt sich zurücknehmen", async () => {
    const titleId = await library();
    const [row] = (await nfo.preview(titleId)).rows;
    expect(row).toMatchObject({ state: "write", name: "Show - S01E01.nfo" });
    expect(await names()).toEqual(["Show - S01E01.mkv"]);

    expect(await writeAll(titleId)).toMatchObject({ written: 1, failed: [] });
    const text = await read(info(1));
    expect(text).toBe(row!.content);
    expect(text).toContain("<title>Tom &amp; &quot;Jerry&quot; &lt;1&gt;</title>");
    expect(text).toContain("<aired>2001-02-03</aired>");
    expect(text).toContain('<uniqueid type="tvdb" default="true">101</uniqueid>');
    expect(text).not.toContain("lockdata");
    expect(listOperations(db).map((o) => o.action)).toEqual(["nfo"]);
    expect(refreshed).toBe(1);
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("same");

    expect((await undoAll()).failed).toEqual([]);
    expect(await names()).toEqual(["Show - S01E01.mkv"]);
  });

  it("schreibt für eine Doppelfolge zwei Blöcke, für Specials Staffel 0, für Extras nichts", async () => {
    const titleId = await library([]);
    for (const [rel, season, episode, episodeEnd] of [
      ["Show/Season 01/Show - S01E02E03.mkv", 1, 2, 3],
      ["Show/Specials/Show - S00E01.mkv", 0, 1, null],
      ["Show/Season 01/Extras/Show - S01E01.mkv", 1, 1, null],
    ] as const) {
      await put(rel);
      upsertLibraryFile(db, { titleId, path: at(rel), size: 1, season, episode, episodeEnd });
    }
    expect((await nfo.preview(titleId)).rows.map((r) => r.state).sort()).toEqual(["skip", "write", "write"]);
    await writeAll(titleId);
    const both = await read("Show/Season 01/Show - S01E02E03.nfo");
    expect(both.match(/<episodedetails>/g)).toHaveLength(2);
    expect(both.match(/<\?xml/g)).toHaveLength(1);
    expect(await read("Show/Specials/Show - S00E01.nfo")).toContain("<season>0</season>");
  });

  it("schreibt bei absoluter Nummer im Namen die Folge, die es gibt", async () => {
    const titleId = await library([]);
    await put("Show/Show - 014.mkv");
    upsertLibraryFile(db, { titleId, path: at("Show/Show - 014.mkv"), size: 1, season: 2, episode: 1 });
    expect((await nfo.preview(titleId)).rows[0]!.content).toMatch(/<season>2<\/season>\s*<episode>1<\/episode>/);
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

describe("Folgen mit zweifelhaften Nummern bekommen keine", () => {
  const listed = (titleId: number) =>
    syncLibraryEpisodes(
      db,
      titleId,
      EPISODES.map((e) => ({
        season: e.season,
        episode: e.episode,
        title: e.title,
        absolute: e.absolute ?? null,
        airDate: null,
        runtime: 45,
      })),
    );

  it("nicht, wenn die Datei doppelt so lang läuft wie ihre Folge, und zählt dann auch nicht als fehlend", async () => {
    const titleId = await library([1, 2]);
    listed(titleId);
    await writeAll(titleId);
    await fs.rm(at(info(2)));
    const two = listLibraryFiles(db, titleId).find((f) => f.episode === 2)!;
    setFileMedia(db, two, { duration: 90 * 60, audio: [], subtitles: [] } as never, []);
    const row = (await nfo.preview(titleId)).rows.find((r) => r.fileId === two.id)!;
    expect(row).toMatchObject({ state: "skip" });
    expect(row.reason).toContain("nfo_reason_doubt");
    expect(row.content).toBeUndefined();
    expect(await nfo.check(titleId)).toBeUndefined();
  });

  it("nicht, wenn die Datei beim Prüfen wegen eines Zweifels wartet, bis der Benutzer sie bestätigt", async () => {
    const titleId = await library();
    const job = await jobs.create({
      paths: [at(video(1))],
      config: { mode: "media", action: "test", conflictPolicy: "skip", template: { episode: "Show - S{s00}E{e00}" } },
    });
    await jobs.idle();
    const [item] = allItems(db, job.id);
    updateItem(db, item!.id, { approved: false, reasons: ['\u0002["jobs_doubt_names",{}]\u0003'] });
    db.$client.run("UPDATE library_files SET job_item_id = ?", [item!.id]);
    expect((await nfo.preview(titleId)).rows[0]!.reason).toContain("nfo_reason_doubt");
    updateItem(db, item!.id, { approved: true });
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("write");
  });
});

describe("fremde Infodateien", () => {
  it("werden weder überschrieben noch gelöscht, auch groß geschrieben, anders benannt oder als Link", async () => {
    const titleId = await library([1, 2, 3]);
    await put(info(1), "mine");
    await put("Show/Season 01/SHOW - S01E02.NFO", "also mine");
    await put("Show/Season 01/episode.nfo", "mine too");
    await put("elsewhere.txt", "keep");
    await fs.symlink(at("elsewhere.txt"), at(info(3)));
    const { rows } = await nfo.preview(titleId);
    expect(rows.map((r) => r.state)).toEqual(["kept", "kept", "kept"]);
    expect(
      await nfo.write(
        titleId,
        rows.map((r) => ({ fileId: r.fileId, digest: "x" })),
      ),
    ).toMatchObject({ written: 0 });
    expect(await read(info(1))).toBe("mine");
    expect(await read("Show/Season 01/SHOW - S01E02.NFO")).toBe("also mine");
    expect(await read("Show/Season 01/episode.nfo")).toBe("mine too");
    expect(await read("elsewhere.txt")).toBe("keep");
  });

  it("ist auch unsere, sobald sie von Hand geändert wurde: sie bleibt, und Rückgängig fasst sie nicht an", async () => {
    const titleId = await library();
    await writeAll(titleId);
    await fs.appendFile(at(info(1)), "<!-- mine -->");
    expect((await nfo.preview(titleId)).rows[0]).toMatchObject({ state: "kept" });
    expect((await undoAll()).failed).toHaveLength(1);
    expect(await read(info(1))).toContain("<!-- mine -->");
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

describe("Umbenennen nimmt jede .nfo mit wie jede andere Datei", () => {
  it.each(["von namarr", "von Hand"])("%s: dorthin, zurück, und nach einer Änderung wie ohne Infodateien", async (who) => {
    const titleId = await library();
    if (who === "von namarr") await writeAll(titleId);
    else await put(info(1), "von Hand");
    const before = await read(info(1));
    const job = await rename({ 1: 2 });
    expect(await read(info(2))).toBe(before);
    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await read(info(1))).toBe(before);

    const again = await rename({ 1: 2 });
    await fs.appendFile(at(info(2)), " changed");
    expect((await jobs.undo({ jobId: again.id })).failed).toHaveLength(1);
    expect(await visible()).toEqual(["Show - S01E01.mkv", "Show - S01E02.nfo"]);
  });

  it("erkennt die eigene Datei nach dem Mitnehmen wieder und schreibt sie auf Knopfdruck neu", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const old = await read(info(1));
    await rename({ 1: 2 });
    upsertLibraryFile(db, { titleId, path: at(video(2)), size: 1, season: 1, episode: 2 });
    const row = (await nfo.preview(titleId)).rows.find((r) => r.path === at(video(2)))!;
    expect(row.state).toBe("renew");
    await nfo.write(titleId, [{ fileId: row.fileId, digest: row.digest! }]);
    expect(await read(info(2))).toContain("Second");
    const renewed = listOperations(db).find((o) => o.action === "nfo-renew")!;
    await jobs.undo({ operationIds: [renewed.id] });
    expect(await read(info(2))).toBe(old);
  });

  it("sagt beim verweigerten Zurücknehmen eines Tauschs, dass die neu geschriebenen Dateien zuerst dran sind", async () => {
    const titleId = await library([1, 2]);
    await writeAll(titleId);
    const job = await rename({ 1: 2, 2: 1 });
    for (const n of [1, 2]) db.$client.run("UPDATE library_files SET path = ? WHERE episode = ?", [at(video(n)), n]);
    await writeAll(titleId);
    const { failed } = await jobs.undo({ jobId: job.id });
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((f) => f.reason.includes("nfo_undo_written"))).toBe(true);
  });

  const hints = (r: { failed: { reason: string }[] }) => r.failed.filter((f) => f.reason.includes("nfo_undo_written")).length;

  it("gibt keinen Hinweis, wenn das Neuschreiben selbst nicht zurückgeht", async () => {
    const titleId = await library();
    await writeAll(titleId);
    retitled = "New";
    await writeAll(titleId);
    await fs.appendFile(at(info(1)), "<!-- mine -->");
    const result = await jobs.undo({ operationIds: [listOperations(db)[0]!.id] });
    expect(result.failed).toHaveLength(1);
    expect(hints(result)).toBe(0);
  });

  it("gibt keinen Hinweis, wenn vor dem Umbenennen neu geschrieben wurde", async () => {
    const titleId = await library([1, 2]);
    await writeAll(titleId);
    retitled = "New";
    await writeAll(titleId);
    const job = await rename({ 1: 2, 2: 1 });
    await fs.appendFile(at(video(1)), "changed");
    const result = await jobs.undo({ jobId: job.id });
    expect(result.failed.length).toBeGreaterThan(0);
    expect(hints(result)).toBe(0);
  });

  it("nimmt ein Schreiben erst zurück, wenn die Datei wieder an ihrem Platz liegt", async () => {
    await writeAll(await library());
    const [write] = listOperations(db);
    const job = await rename({ 1: 2 });
    expect((await jobs.undo({ operationIds: [write!.id] })).failed).toHaveLength(1);
    await jobs.undo({ jobId: job.id });
    expect((await jobs.undo({ operationIds: [write!.id] })).failed).toEqual([]);
    expect(await visible()).toEqual(["Show - S01E01.mkv"]);
  });
});

describe("die Zeile auf der Serienseite", () => {
  it("sagt nichts, wo namarr keine Infodatei geschrieben hat oder alles passt", async () => {
    const titleId = await library([1, 2]);
    await put(info(1), "von Hand");
    expect(await nfo.check(titleId)).toBeUndefined();
    await fs.rm(at(info(1)));
    await writeAll(titleId);
    expect(await nfo.check(titleId)).toBeUndefined();
  });

  it("meldet nach dem Schreiben nichts, auch wenn die Mediathek noch den alten Titel der Folge hatte", async () => {
    const titleId = await library([1]);
    db.$client.run("UPDATE library_episodes SET title = 'Old title' WHERE season = 1 AND episode = 1");
    await writeAll(titleId);
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("same");
    expect(await nfo.check(titleId)).toBeUndefined();
  });

  /** What the refresh after "Neu zuordnen" puts into the library. */
  const reassigned = (titleId: number) => {
    retitled = "Other show";
    syncLibraryEpisodes(
      db,
      titleId,
      EPISODES.map((e) => ({
        season: e.season,
        episode: e.episode,
        title: `${retitled} ${e.episode}`,
        absolute: e.absolute ?? null,
        airDate: null,
      })),
    );
  };

  it("nennt nach einer neuen Zuordnung mit denselben Nummern die Dateien mit den alten Titeln", async () => {
    const titleId = await library([1, 2]);
    await writeAll(titleId);
    reassigned(titleId);
    expect((await nfo.preview(titleId)).rows.map((r) => r.state)).toEqual(["renew", "renew"]);
    expect((await nfo.check(titleId))?.wrong).toHaveLength(2);
  });

  it("nennt auch die eigene Datei neben einem Video mit zweifelhafter Nummer, wenn sie nicht mehr passt", async () => {
    const titleId = await library([1, 2]);
    await writeAll(titleId);
    await rename({ 1: 2, 2: 1 });
    for (const n of [1, 2]) db.$client.run("UPDATE library_files SET path = ? WHERE episode = ?", [at(video(n)), n]);
    syncLibraryEpisodes(
      db,
      titleId,
      EPISODES.map((e) => ({
        season: e.season,
        episode: e.episode,
        title: e.title,
        absolute: e.absolute ?? null,
        airDate: null,
        runtime: 45,
      })),
    );
    const two = listLibraryFiles(db, titleId).find((f) => f.episode === 2)!;
    setFileMedia(db, two, { duration: 90 * 60, audio: [], subtitles: [] } as never, []);
    expect((await nfo.check(titleId))?.wrong).toHaveLength(2);
    const row = (await nfo.preview(titleId)).rows.find((r) => r.fileId === two.id)!;
    expect(row).toMatchObject({ state: "kept" });
    expect(row.reason).toContain("nfo_reason_doubt");
  });

  it("nennt die eigenen, die nach einem Tausch nicht mehr passen, und die Folgen ohne, ohne die Quelle zu fragen", async () => {
    const titleId = await library([1, 2]);
    await writeAll(titleId);
    await rename({ 1: 2, 2: 1 });
    await put(video(3));
    const { id: third } = upsertLibraryFile(db, { titleId, path: at(video(3)), size: 1, season: 1, episode: 3 });
    const silent = new NfoService({
      db,
      log,
      provider: () => {
        throw new Error("asked");
      },
      inFileQueue: (work) => work(),
      refresh: async () => {},
    });
    const found = await silent.check(titleId);
    expect(found!.wrong).toHaveLength(2);
    expect(found!.missing).toEqual([third]);
  });
});

describe("ein Stopp mitten im Schreiben", () => {
  it("steht im Verlauf, bevor die Datei da ist", async () => {
    const titleId = await library();
    db.$client.run("CREATE TRIGGER stop BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT, 'stop'); END");
    await writeAll(titleId).catch(() => {});
    expect(await names()).toEqual(["Show - S01E01.mkv"]);
  });

  it("kennt die Datei als eigene, und der nächste Start schließt die Notiz", async () => {
    const titleId = await library();
    db.$client.run("CREATE TRIGGER stop BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT, 'stop'); END");
    await writeAll(titleId).catch(() => {});
    db.$client.run("DROP TRIGGER stop");
    expect((await nfo.preview(titleId)).rows[0]!.state).toBe("same");
    await settleNfo(db);
    expect(listOperations(db).map((o) => o.action)).toEqual(["nfo"]);
  });

  it("legt die alte Datei zurück, wenn beim Ersetzen nur die Sicherung da ist, und die Vorschau ändert nichts", async () => {
    const titleId = await library();
    await writeAll(titleId);
    const old = await read(info(1));
    const backup = `${at(info(1))}.namarr-bak-1`;
    await fs.rename(at(info(1)), backup);
    await fs.writeFile(partialOf(at(info(1))), "new");
    const noted = { action: "nfo-renew", fromPath: at(info(1)), toPath: at(info(1)), size: 3, inode: 0, digest: "x" } as const;
    insertOperation(db, { ...noted, backupPath: backup, undoneAt: OPEN });
    const before = await names();
    await nfo.preview(titleId);
    expect(await names()).toEqual(before);
    await settleNfo(db);
    expect(await read(info(1))).toBe(old);
    expect(await names()).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
  });
});

describe("wer sonst Infodateien anfasst", () => {
  it("hält unsere Datei nicht für einen Hinweis darauf, was ein Video ist", async () => {
    await writeAll(await library());
    const text = await read(info(1));
    expect(await nfoEvidence(db, at(info(1)))).toBeUndefined();
    await put("other.nfo", `${text}<!-- by hand -->`);
    expect(await nfoEvidence(db, at("other.nfo"))).toBe("tt0000001");
  });

  it("nimmt sie beim Löschen eines Titels mit dem Video mit", async () => {
    await writeAll(await library());
    const files = await filesOf({ kind: "series", videos: [at(video(1))], others: [], roots: [tmp] });
    expect(files.map((f) => path.basename(f.path))).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
  });

  it("sieht in einer Infodatei allein keinen neuen Download", async () => {
    await put("in/Show - S01E01.nfo");
    expect((await scan(at("in"))).files).toEqual([]);
  });
});

/** Mixed up at random: nothing the user wrote is lost, and the series page names every own file that does not fit. */
describe("durcheinander", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "Schreiben, Umbenennen, Tausch, Zurücknehmen in beliebiger Folge, Ändern von Hand (%i)",
    async (seed) => {
      let state = seed * 7919;
      const random = (n: number) => {
        state = (state * 48271) % 2147483647;
        return state % n;
      };
      const titleId = await library([1, 2, 3]);
      await put(info(3), "by hand");
      const written = new Set(["by hand"]);
      const steps: string[] = [];
      const listed = new Map<number, number>();
      /** Video (its first number) → the number it lies at. */
      const where = async () => {
        listed.clear();
        for (const name of await names()) {
          const number = /E0(\d)\.mkv$/.exec(name)?.[1];
          if (number) listed.set(Number(/S01E0(\d)\.mkv/.exec(await read(`Show/Season 01/${name}`))![1]), Number(number));
        }
        return listed;
      };
      const rows = new Map<number, number>();
      /** The library follows the files, as after a rename in the app. */
      const sync = async () => {
        for (const [first, now] of await where()) {
          const id = rows.get(first);
          if (id) db.$client.run("UPDATE library_files SET path = ?, episode = ? WHERE id = ?", [`${at(video(now))}#${first}`, now, id]);
        }
        for (const [first, now] of listed) {
          const id = rows.get(first);
          if (id) db.$client.run("UPDATE library_files SET path = ? WHERE id = ?", [at(video(now)), id]);
        }
      };
      for (const f of db.$client.query("SELECT id, episode FROM library_files").all() as { id: number; episode: number }[])
        rows.set(f.episode, f.id);
      const done: number[] = [];
      const act = {
        write: () => writeAll(titleId),
        swap: async () => {
          const now = await where();
          const a = 1 + random(3);
          const b = 1 + ((a + random(2)) % 3);
          done.push((await rename({ [now.get(a)!]: now.get(b)!, [now.get(b)!]: now.get(a)! })).id);
        },
        undo: async () => {
          if (done.length) await jobs.undo({ jobId: done.splice(random(done.length), 1)[0]! });
        },
        unwrite: async () => {
          const own = listOperations(db).filter((o) => o.action.startsWith("nfo"));
          if (own.length) await jobs.undo({ operationIds: [own[random(own.length)]!.id] });
        },
        edit: async () => {
          const infos = (await visible()).filter((n) => n.endsWith(".nfo"));
          if (!infos.length) return;
          const file = `Show/Season 01/${infos[random(infos.length)]}`;
          const old = await read(file);
          for (const part of written) if (old.includes(part)) written.delete(part);
          await fs.writeFile(at(file), `${old} mine ${steps.length}`);
          written.add(`${old} mine ${steps.length}`);
        },
      };
      const kinds = ["write", "write", "swap", "swap", "undo", "unwrite", "edit", "edit"] as const;
      for (let step = 0; step < 10; step++) {
        const kind = step ? kinds[random(kinds.length)]! : "write";
        steps.push(kind);
        await act[kind]();
        await sync();
        const context = steps.join();
        expect(listed.size, context).toBe(3);
        const texts = await Promise.all((await visible()).map((n) => read(`Show/Season 01/${n}`)));
        for (const mine of written)
          expect(
            texts.some((t) => t.includes(mine)),
            `${context}: ${mine}`,
          ).toBe(true);
        // Every info file namarr wrote and nobody changed, next to a video of another number, is named
        const wrong = new Set((await nfo.check(titleId))?.wrong ?? []);
        for (const [first, now] of listed) {
          const text = await read(info(now)).catch(() => "");
          if (!text.startsWith("<?xml") || text.includes("mine ")) continue;
          if (!text.includes(`<episode>${now}</episode>`)) expect(wrong, `${context}: ${first}`).toContain(rows.get(first));
        }
      }
    },
    30_000,
  );
});
