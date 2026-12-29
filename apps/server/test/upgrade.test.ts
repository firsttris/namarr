import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type ProbeVerdict, partialOf, replaceFile } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  deleteItems,
  failInterruptedJobs,
  getChecksum,
  getJob,
  getSettings,
  insertItems,
  listLibraryFiles,
  listOperations,
  openDatabase,
  removeLibraryFileByPath,
  replaceImdbRatings,
  resolveTargets,
  saveChecksum,
  setFileMedia,
  setSettings,
  setStep,
  updateItem,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupSearch } from "../src/lib/cleanup.ts";
import { upgradeSearch } from "../src/lib/upgrade.ts";
import { automaticConfig } from "../src/server/automation.server.ts";
import { EventBus } from "../src/server/events.server.ts";
import { JobService } from "../src/server/jobs.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { LibraryInspector } from "../src/server/library-health.server.ts";
import { QuasarrService } from "../src/server/quasarr.server.ts";
import { recordNewVersion } from "../src/server/tracks.server.ts";
import { UpgradeService } from "../src/server/upgrade.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };

/** A test file says in its text what ffprobe would read from it: `1080p de,en subs=de`. */
const probe = async (file: string): Promise<ProbeVerdict> => {
  const text = await fs.readFile(file, "utf8");
  if (text.startsWith("broken")) return { unreadable: true };
  const [resolution, languages = "", ...more] = text.split(/\s+/);
  const subs = more.find((w) => w.startsWith("subs="))?.slice(5);
  const of = (key: string) => more.find((w) => w.startsWith(`${key}=`))?.slice(key.length + 1);
  const rate = of("rate");
  return {
    info: {
      resolution,
      videoCodec: of("codec") ?? "H.264",
      // `rate=?`: the file names no bit rate
      ...(rate === "?" ? {} : { videoBitRate: Number(rate ?? 5) * 1e6 }),
      duration: Number(more.find((w) => w.startsWith("min="))?.slice(4) ?? 60) * 60,
      // What ffprobe says of an ordinary file
      bitDepth: 8,
      frameRate: 23.976,
      width: 1920,
      height: 1080,
      interlaced: false,
      chapters: 0,
      fonts: 0,
      audio: languages.split(",").map((language) => ({ codec: "ac3", channels: 6, language, sampleRate: 48_000, bitRate: 640_000 })),
      subtitles: subs ? subs.split(",").map((language) => ({ language, forced: false })) : [],
    },
  };
};

let tmp: string;
let db: Db;
let jobs: JobService;
let library: LibraryService;
let quasarr: QuasarrService;
let upgrade: UpgradeService;
let requests: string[];
let releases: object[];

const at = (...p: string[]) => path.join(tmp, ...p);
const read = (file: string) => fs.readFile(at(file), "utf8");
const names = (dir: string) => fs.readdir(at(dir)).then((n) => n.sort());
const write = async (file: string, text: string) => {
  await fs.mkdir(path.dirname(at(file)), { recursive: true });
  await fs.writeFile(at(file), text);
};

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-upgrade-")));
  for (const dir of ["dl", "mv", "tv"]) await fs.mkdir(at(dir));
  db = openDatabase(":memory:");
  setSettings(db, {
    language: "de-DE",
    folders: [
      { path: at("dl"), name: "dl", kind: "folder" },
      { path: at("mv"), name: "mv", kind: "movies", default: true },
      { path: at("tv"), name: "tv", kind: "series", default: true },
    ],
    quasarr: { url: "http://quasarr.test", apiKey: "k" },
  });
  const bus = new EventBus();
  const provider = () => new DemoProvider();
  jobs = new JobService({
    db,
    bus,
    provider,
    log: log as never,
    notify: async () => {},
    renamed: (ids) => void library.syncRenamedItems(ids),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus, jobs, provider, log });
  requests = [];
  releases = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    requests.push(String(url));
    if (init?.method === "POST") return Response.json({ download: { id: "d1", title: "Release", category: "movies", state: "queued" } });
    return Response.json({ items: releases, complete: true });
  }) as unknown as typeof fetch;
  quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log, fetch: fetchFn });
  upgrade = new UpgradeService({ db, jobs, quasarr, probe });
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function inLibrary(
  kind: "movie" | "series",
  file: string,
  text: string,
  more: { season?: number; episode?: number; episodeEnd?: number; part?: number; edition?: string } = {},
) {
  await write(file, text);
  const movie = kind === "movie";
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: movie ? "438631" : "70523",
    kind,
    title: movie ? "Dune" : "Dark",
    year: movie ? 2021 : 2017,
    imdbId: movie ? "tt1160419" : "tt5753856",
    rootFolder: at(movie ? "mv" : "tv"),
  });
  const row = upsertLibraryFile(db, { titleId: title.id, path: at(file), size: text.length, ...more });
  const st = await fs.stat(at(file));
  const found = await probe(at(file));
  const info = found && "info" in found ? found.info : undefined;
  setFileMedia(
    db,
    row,
    {
      size: st.size,
      mtime: Math.round(st.mtimeMs),
      audio: info?.audio ?? [],
      subtitles: info?.subtitles ?? [],
      ...(info
        ? {
            resolution: info.resolution,
            duration: info.duration,
            videoCodec: info.videoCodec,
            videoBitRate: info.videoBitRate,
            bitDepth: info.bitDepth,
            frameRate: info.frameRate,
            width: info.width,
            height: info.height,
            interlaced: info.interlaced,
            chapters: info.chapters,
            fonts: info.fonts,
          }
        : { problem: "unreadable" }),
    },
    [],
  );
  return title.id;
}

/** The download of a wish arrives and is taken in. */
async function arrive(
  titleId: number,
  files: Record<string, string>,
  about: { season?: number; episode?: number; title?: string } = {},
  id = "d1",
) {
  const folder = id === "d1" ? "dl/pack" : `dl/${id}`;
  for (const [name, text] of Object.entries(files)) await write(`${folder}/${name}`, text);
  const row = { id, releaseId: "r1", title: "Release", category: "movies", state: "completed", importReady: true };
  const dl = upsertQuasarrDownload(db, { ...row, ...about, titleId, wish: true, outputPath: at(folder) });
  const jobId = (await quasarr.importDownload(dl))!;
  await expect.poll(() => getJob(db, jobId)?.status, { timeout: 10_000 }).toBe("ready");
  return jobId;
}

const arrived = async () => {
  const [first] = await upgrade.arrivals("de");
  if (first?.state !== "arrived") throw new Error(`not arrived: ${first?.state}`);
  return first.files;
};
const replaceAll = async () => {
  const picks = (await arrived()).map((c) => ({ itemId: c.itemId, seen: c.seen! }));
  await upgrade.replace("d1", "de", picks, true);
  await jobs.idle();
};

const OLD = "mv/Dune (2021)/Dune (2021).avi";
const NEW = "Dune.2021.German.DL.1080p.BluRay.h264-GRP.mkv";

describe("Liste: was besser sein könnte", () => {
  const list = (over = {}) => upgrade.list({ below: "1080p", wanted: "de", limit: 50, ...over });

  it("nennt je Film und je Staffel die Gründe", async () => {
    await inLibrary("movie", OLD, "720p en");
    await inLibrary("series", "tv/Dark/1.mkv", "1080p de", { season: 1, episode: 1 });
    await inLibrary("series", "tv/Dark/2.mkv", "broken", { season: 1, episode: 2 });
    await inLibrary("series", "tv/Dark/3.mkv", "480p de", { season: 2, episode: 1 });
    const films = list();
    expect(films.kind).toBe("movie");
    expect(films.rows.map((e) => [e.title, e.reasons])).toEqual([["Dune", ["language", "resolution"]]]);
    expect(films.counts).toMatchObject({ resolution: 1, language: 1, damaged: 0 });
    const series = list({ kind: "series", sort: "name" });
    expect(series.rows.map((r) => [r.title, r.season, r.reasons, r.episodes])).toEqual([
      ["Dark", 1, ["damaged"], { affected: 1, total: 2 }],
      ["Dark", 2, ["resolution"], { affected: 1, total: 1 }],
    ]);
    expect(series.counts).toMatchObject({ resolution: 1, language: 0, damaged: 1 });
    const one = upgrade.episodes({ below: "1080p", wanted: "de", titleId: series.rows[0]!.titleId, season: 1 });
    expect(one).toMatchObject([{ episode: 2, reasons: ["damaged"] }]);
  });

  it("richtet sich nach der gewählten Auflösung, dem Grund und dem Titel", async () => {
    await inLibrary("movie", OLD, "720p de");
    expect(list({ below: "720p" }).rows).toEqual([]);
    expect(list({ reason: "language" }).rows).toEqual([]);
    expect(list({ q: "dar" }).rows).toEqual([]);
    expect(list({ q: "dun", reason: "resolution" }).total).toBe(1);
  });

  it("führt nicht auf, was neben einer guten Datei liegt", async () => {
    await inLibrary("movie", OLD, "720p de");
    await inLibrary("movie", "mv/Dune (2021)/Dune 1080.mkv", "1080p de");
    expect(list().rows).toEqual([]);
  });

  it("„So lassen“ blendet aus, auch nachdem der Titel weg war, und lässt sich zurücknehmen", async () => {
    let id = await inLibrary("series", "tv/Dark/1.mkv", "720p de", { season: 1, episode: 1 });
    upgrade.keep(id, 1, true);
    db.$client.query("DELETE FROM library_titles").run();
    id = await inLibrary("series", "tv/Dark/1.mkv", "720p de", { season: 1, episode: 1 });
    expect(list().rows).toEqual([]);
    expect(list({ kind: "series" }).keptCount).toBe(1);
    expect(list({ kind: "series", kept: true }).rows).toMatchObject([{ title: "Dark", season: 1, reasons: ["resolution"] }]);
    upgrade.keep(id, 1, false);
    expect(list().total).toBe(1);
  });

  it("zeigt Gelassenes auch ohne Problem, damit man es zurücknehmen kann", async () => {
    const id = await inLibrary("movie", OLD, "1080p de");
    upgrade.keep(id, null, true);
    expect(list({ kept: true }).rows).toMatchObject([{ title: "Dune", reasons: [], have: { size: "1080p de".length } }]);
    expect(list().keptCount).toBe(1);
  });

  it("zeigt eine gelassene Staffel auch, wenn keine Datei mehr da ist", async () => {
    const id = await inLibrary("series", "tv/Dark/1.mkv", "720p de", { season: 1, episode: 1 });
    await inLibrary("series", "tv/Dark/2.mkv", "1080p de", { season: 2, episode: 1 });
    upgrade.keep(id, 1, true);
    removeLibraryFileByPath(db, at("tv/Dark/1.mkv"));
    expect(list({ kind: "series", kept: true }).rows).toMatchObject([
      { title: "Dark", season: 1, reasons: [], have: { size: 0 }, episodes: { affected: 0, total: 0 } },
    ]);
    expect(upgrade.episodes({ below: "1080p", wanted: "de", titleId: id, season: 1, kept: true })).toEqual([]);
    upgrade.keep(id, 1, false);
    expect(list({ kind: "series" }).keptCount).toBe(0);
  });
});

describe("Stark komprimiert und im Kino abgefilmt", () => {
  const rows = (over = {}) => upgrade.list({ below: "720p", wanted: "de", limit: 50, ...over }).rows;
  const reasonsOf = async (text: string, file = OLD) => {
    await inLibrary("movie", file, text);
    const found = rows().flatMap((r) => r.reasons);
    db.$client.query("DELETE FROM library_titles").run();
    return found;
  };

  it("nennt eine Datei stark komprimiert, deren Bild weit unter dem Üblichen liegt", async () => {
    // H.264 at 1080p: 6 Mbit/s of H.265 are 9.6 of H.264, a quarter of that is the limit
    expect(await reasonsOf("1080p de rate=2")).toEqual(["compressed"]);
    expect(await reasonsOf("1080p de rate=3")).toEqual([]);
    expect(await reasonsOf("1080p de codec=H.265 rate=1.6")).toEqual([]);
    expect(await reasonsOf("1080p de codec=AV1 rate=1.4")).toEqual([]);
    expect(await reasonsOf("720p de codec=H.265 rate=0.5")).toEqual(["compressed"]);
  });

  it("sagt ohne Datenrate oder bei unbekanntem Codec nichts", async () => {
    expect(await reasonsOf("1080p de rate=?")).toEqual([]);
    expect(await reasonsOf("1080p de codec=ProRes rate=0.1")).toEqual([]);
  });

  it("erkennt den Kinomitschnitt am Dateinamen, nicht am Titel oder an der Endung", async () => {
    expect(await reasonsOf("1080p de", "mv/Dune (2021)/Dune (2021) TS.mkv")).toEqual(["cam"]);
    expect(await reasonsOf("1080p de", "mv/Dune (2021)/Dune (2021) HDCAM.mkv")).toEqual(["cam"]);
    expect(await reasonsOf("1080p de", "mv/Dune (2021)/Dune (2021).ts")).toEqual([]);
    expect(await reasonsOf("1080p de", "mv/Dune (2021)/Dune.mkv")).toEqual([]);
  });

  it("nennt den schlimmsten Grund zuerst und zählt ihn nur, wenn jede Datei ihn hat", async () => {
    await inLibrary("movie", "mv/Dune (2021)/Dune (2021) TS.mkv", "480p en rate=0.1");
    expect(rows({ below: "1080p" })[0]!.reasons).toEqual(["cam", "language", "resolution", "compressed"]);
    await inLibrary("movie", "mv/Dune (2021)/Dune.mkv", "1080p de");
    expect(rows({ below: "1080p" })).toEqual([]);
  });
});

describe("Die Tabelle: sortieren, filtern, blättern", () => {
  async function films() {
    const add = async (externalId: string, title: string, text: string, imdbId?: string) => {
      const file = `mv/${title}/${title}.mkv`;
      await write(file, text);
      const row = upsertLibraryTitle(db, {
        provider: "tmdb",
        externalId,
        kind: "movie",
        title,
        year: 2000,
        imdbId,
        rootFolder: at("mv"),
      });
      const fileId = upsertLibraryFile(db, { titleId: row.id, path: at(file), size: text.length * 1000 });
      const st = await fs.stat(at(file));
      const found = await probe(at(file));
      const info = found && "info" in found ? found.info : undefined;
      setFileMedia(db, fileId, { size: st.size, mtime: Math.round(st.mtimeMs), ...info!, subtitles: info!.subtitles ?? [] }, []);
    };
    await add("1", "Alpha", "720p de rate=5", "tt1");
    await add("2", "Beta", "480p de rate=1", "tt2");
    await add("3", "Gamma", "720p de rate=3 pad-pad-pad-pad-pad");
  }
  const names = (over = {}) => upgrade.list({ below: "1080p", wanted: "de", limit: 50, ...over }).rows.map((r) => r.title);

  it("stellt die schlechteste Qualität nach oben und dreht auf Wunsch um", async () => {
    await films();
    // 480p first; within 720p the leaner picture first
    expect(names()).toEqual(["Beta", "Gamma", "Alpha"]);
    expect(names({ sort: "quality", dir: "desc" })).toEqual(["Alpha", "Gamma", "Beta"]);
  });

  it("sortiert nach Name, Größe und IMDb, Unbewertetes immer ans Ende", async () => {
    await films();
    setSettings(db, { ...getSettings(db), imdb: { enabled: true } });
    replaceImdbRatings(db, [
      { imdbId: "tt1", rating: 8, votes: 10 },
      { imdbId: "tt2", rating: 6, votes: 10 },
    ]);
    expect(names({ sort: "name", dir: "desc" })).toEqual(["Gamma", "Beta", "Alpha"]);
    expect(names({ sort: "size", dir: "desc" })[0]).toBe("Gamma");
    expect(names({ sort: "imdb", dir: "desc" })).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(names({ sort: "imdb", dir: "asc" })).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(upgrade.list({ below: "1080p", wanted: "de", limit: 50, sort: "name" }).rows.map((r) => r.rating)).toEqual([8, 6, undefined]);
  });

  it("zeigt Bewertungen nur, wenn sie eingeschaltet sind", async () => {
    await films();
    replaceImdbRatings(db, [{ imdbId: "tt1", rating: 8, votes: 10 }]);
    expect(upgrade.list({ below: "1080p", wanted: "de", limit: 50 }).rows.every((r) => r.rating === undefined)).toBe(true);
  });

  it("sortiert vor dem Blättern", async () => {
    await films();
    const found = upgrade.list({ below: "1080p", wanted: "de", limit: 1, sort: "name", dir: "desc" });
    expect(found.rows.map((r) => r.title)).toEqual(["Gamma"]);
    expect(found.total).toBe(3);
  });

  it("zeigt Serien, wenn es nur dort etwas gibt, und zählt nur den gewählten Grund", async () => {
    await inLibrary("series", "tv/Dark/1.mkv", "720p en", { season: 1, episode: 1 });
    await inLibrary("series", "tv/Dark/2.mkv", "720p de", { season: 1, episode: 2 });
    const all = upgrade.list({ below: "1080p", wanted: "de", limit: 50 });
    expect(all.kind).toBe("series");
    expect(all.rows).toMatchObject([{ season: 1, episodes: { affected: 2, total: 2 } }]);
    const language = upgrade.list({ below: "1080p", wanted: "de", limit: 50, reason: "language" });
    expect(language.rows).toMatchObject([{ episodes: { affected: 1, total: 2 }, have: { size: "720p en".length } }]);
  });
});

describe("Releases: ein Urteil je Zeile", () => {
  const offer = (title: string, size_bytes: number | null = 5e9) => ({ id: title, title, size_bytes });
  const verdicts = async (text: string, items: object[]) => {
    const id = await inLibrary("movie", OLD, text);
    releases = items;
    const found = await upgrade.search({ titleId: id, wanted: "de", below: "1080p" });
    return found.items.map((i) => [i.title, i.verdict.kind, i.verdict.why]);
  };

  it("sagt je Release, ob es besser ist, und stellt das Beste nach oben", async () => {
    expect(
      await verdicts("480p de", [
        offer("Dune.2021.German.TS.1080p.x264-GRP"),
        offer("Dune.2021.German.480p.WEB.h264-GRP", 1e9),
        offer("Dune.2021.German.2160p.UHD.BluRay.x265-GRP", 40e9),
        offer("Dune.2021.German.1080p.BluRay.x264-GRP"),
        offer("Dune.2021.German.x264-GRP"),
      ]),
    ).toEqual([
      ["Dune.2021.German.1080p.BluRay.x264-GRP", "better", "resolution"],
      ["Dune.2021.German.2160p.UHD.BluRay.x265-GRP", "large", "resolution"],
      ["Dune.2021.German.x264-GRP", "unknown", "unknown"],
      ["Dune.2021.German.480p.WEB.h264-GRP", "notBetter", "same"],
      ["Dune.2021.German.TS.1080p.x264-GRP", "caution", "cam"],
    ]);
  });

  it("verschweigt nicht, dass der Ton fehlen würde", async () => {
    expect(await verdicts("480p de,en", [offer("Dune.2021.German.1080p.BluRay.x264-GRP")])).toEqual([
      ["Dune.2021.German.1080p.BluRay.x264-GRP", "unknown", "losesLanguage"],
    ]);
  });

  it.each([
    ["Dune.2021.German.3D.HSBS.1080p.BluRay.x264-GRP", "threeD"],
    ["Dune.2021.German.MD.1080p.BluRay.x264-GRP", "dubbed"],
    ["Dune.2021.German.LD.1080p.WEB.x264-GRP", "dubbed"],
    ["Dune.2021.German.1080p.DVDSCR.x264-GRP", "screener"],
  ])("nennt %s nie besser, sondern unsicher", async (name, why) => {
    expect(await verdicts("480p de", [offer(name)])).toEqual([[name, "unknown", why]]);
  });

  it("zählt die gesuchte Sprache und eine kaputte Datei als Gewinn", async () => {
    expect(await verdicts("1080p en", [offer("Dune.2021.German.DL.1080p.BluRay.x264-GRP")])).toEqual([
      ["Dune.2021.German.DL.1080p.BluRay.x264-GRP", "better", "language"],
    ]);
    db.$client.query("DELETE FROM library_titles").run();
    expect(await verdicts("broken", [offer("Dune.2021.German.1080p.BluRay.x264-GRP")])).toEqual([
      ["Dune.2021.German.1080p.BluRay.x264-GRP", "better", "repaired"],
    ]);
  });
});

describe("Suchen", () => {
  it("stellt, was ein Release verspricht, neben die vorhandene Datei", async () => {
    const id = await inLibrary("movie", OLD, "720p de,en");
    releases = [{ id: "r1", title: "Dune.2021.German.1080p.BluRay.x264-GRP", size_bytes: 5_000_000_000 }];
    const found = await upgrade.search({ titleId: id, wanted: "de" });
    expect(found.present).toMatchObject({ resolution: "720p", languages: ["de", "en"] });
    expect(found.items[0]!.compare).toContainEqual({ key: "resolution", result: "better" });
    expect(found.items[0]!.compare).toContainEqual({ key: "language", result: "worse" });
    expect(requests).toHaveLength(1);
  });

  it("merkt sich den Wunsch beim Laden", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const row = await quasarr.grab({ releaseId: "r1", title: "x", category: "movies", titleId: id, wish: true });
    expect(row.wish).toMatchObject({ provider: "tmdb", externalId: "438631" });
  });
});

describe("Angekommen: vergleichen und ersetzen", () => {
  it("ändert nichts von selbst und sagt, was besser ist", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de,en" });
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await names("dl/pack")).toEqual([NEW]);
    expect(allItems(db, jobId)).toMatchObject([{ state: "ready" }]);
    expect(await arrived()).toMatchObject([
      { judgement: { verdict: "better" }, old: { resolution: "720p" }, next: { resolution: "1080p" } },
    ]);
  });

  it("ersetzt nach Zustimmung die alte Datei unter ihrem Namen und macht es rückgängig", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    const after = await names("mv/Dune (2021)");
    expect(after[0]).toMatch(/^Dune \(2021\)\.avi\.namarr-bak-\d+$/);
    expect(after[1]).toBe("Dune (2021).mkv");
    expect(listLibraryFiles(db, id).map((f) => f.path)).toEqual([at("mv/Dune (2021)/Dune (2021).mkv")]);
    expect(listOperations(db, { jobId })).toHaveLength(1);
    expect(await upgrade.arrivals("de")).toEqual([]);

    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await read(OLD)).toBe("720p de");
    expect(await names("dl/pack")).toEqual([NEW]);
    expect(listLibraryFiles(db, id).map((f) => f.path)).toEqual([at(OLD)]);
  });

  it("erkennt wieder, was gesehen wurde, auch in anderer Reihenfolge der Angaben", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    // As it comes back from the browser: the validator puts the keys into its own order
    const back = JSON.parse(JSON.stringify(c!.seen, ["judged", "source", "old", "size", "mtime", "file", "inode"]));
    await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: back }], true);
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toContain("Dune (2021).mkv");
  });

  it("ersetzt bei gleichem Namen ebenso mit Sicherung", async () => {
    const old = "mv/Dune (2021)/Dune (2021).mkv";
    const id = await inLibrary("movie", old, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    expect(await read(old)).toBe("1080p de");
    expect((await names("mv/Dune (2021)")).some((n) => n.includes(".namarr-bak-"))).toBe(true);
  });

  it("behält die alte, wenn die neue nicht besser ist, und löscht die neue nicht", async () => {
    const id = await inLibrary("movie", OLD, "1080p de");
    await arrive(id, { [NEW]: "720p de" });
    const [c] = await arrived();
    expect(c).toMatchObject({ judgement: { verdict: "notBetter" } });
    await expect(upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }])).rejects.toThrow("upgrade_error_notBetter");
    upgrade.dismiss("d1");
    expect(await upgrade.arrivals("de")).toEqual([]);
    expect(await read(OLD)).toBe("1080p de");
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("nennt eine verlorene Sprache und verlorene Untertitel", async () => {
    const id = await inLibrary("movie", OLD, "720p de,en subs=de");
    await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    expect(c!.judgement).toMatchObject({
      verdict: "unsure",
      losses: [
        { kind: "audio", language: "en" },
        { kind: "subtitles", language: "de" },
      ],
    });
  });

  it.each([
    ["die alte Datei sich geändert hat", () => write(OLD, "2160p de inzwischen neu")],
    ["die alte Datei weg ist", () => fs.rm(at(OLD))],
    ["die neue Datei sich geändert hat", () => write(`dl/pack/${NEW}`, "480p de, eine andere")],
  ])("ersetzt nichts, wenn %s", async (_, change) => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    await change();
    await expect(upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }])).rejects.toThrow("upgrade_error_changed");
    await jobs.idle();
    expect((await names("mv/Dune (2021)")).filter((n) => n.includes("bak") || n.endsWith(".mkv"))).toEqual([]);
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("ersetzt auch dann nichts, wenn sich die alte Datei erst nach dem Klick ändert", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    let release!: () => void;
    void jobs.inFileQueue(() => new Promise<void>((done) => (release = done)));
    await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }], true);
    await write(OLD, "eine ganz andere");
    release();
    await jobs.idle();
    expect(await read(OLD)).toBe("eine ganz andere");
    expect(allItems(db, jobId)).toMatchObject([{ state: "failed" }]);
    expect(await names("dl/pack")).toEqual([NEW]);
    // and it is shown again with what went wrong
    expect((await arrived())[0]).toMatchObject({ error: expect.stringContaining("fileops_error_replacedChanged") });
  });

  /** What writing chapters does to a file of the library: a new version under the same name, in the history. */
  const addChapters = async () => {
    await write(`${OLD}.neu`, `${await read(OLD)} mit=Kapiteln`);
    await fs.rename(at(`${OLD}.neu`), partialOf(at(OLD)));
    const record = await replaceFile(at(OLD), partialOf(at(OLD)));
    recordNewVersion(db, { ...record, action: "chapters" });
  };

  it.each(["vor", "nach"])("ersetzt nichts, wenn die alte Datei %s dem Klick Kapitel bekommen hat", async (when) => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    const st = await fs.stat(at(OLD));
    saveChecksum(db, at(OLD), { algorithm: "sha256", value: "alt", size: st.size, mtime: Math.floor(st.mtimeMs), inode: st.ino });
    const pick = [{ itemId: c!.itemId, seen: c!.seen! }];
    if (when === "vor") {
      await addChapters();
      await expect(upgrade.replace("d1", "de", pick)).rejects.toThrow("upgrade_error_changed");
    } else {
      let release!: () => void;
      void jobs.inFileQueue(() => new Promise<void>((done) => (release = done)));
      await upgrade.replace("d1", "de", pick, true);
      await addChapters();
      release();
      await jobs.idle();
      expect(allItems(db, jobId)).toMatchObject([{ state: "failed" }]);
    }
    expect(await read(OLD)).toBe("720p de mit=Kapiteln");
    expect(await names("dl/pack")).toEqual([NEW]);
    // The old content went aside with what is known of it, the new one is read anew; undo brings it back
    const [op] = listOperations(db);
    expect(listOperations(db)).toHaveLength(1);
    expect(getChecksum(db, at(OLD))).toBeUndefined();
    await jobs.undo({ operationIds: [op!.id] });
    expect(await read(OLD)).toBe("720p de");
    expect(getChecksum(db, at(OLD))).toMatchObject({ value: "alt" });
  });

  it("macht nach einem Neustart weiter, was zugestimmt war", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    // The server stops while the replacement still waits its turn
    void jobs.inFileQueue(() => new Promise<void>(() => {}));
    await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }], true);
    const again = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log: log as never,
      notify: async () => {},
    });
    await again.resume(failInterruptedJobs(db));
    await again.idle();
    jobs = again;
    expect(await names("mv/Dune (2021)")).toEqual([expect.stringMatching(/\.avi\.namarr-bak-\d+$/), "Dune (2021).mkv"]);
  });

  it("ersetzt bei einem Staffelpaket je Folge die richtige Datei und nimmt neue Folgen dazu", async () => {
    const id = await inLibrary("series", "tv/Dark/Season 01/e1.mkv", "720p de", { season: 1, episode: 1 });
    await inLibrary("series", "tv/Dark/Season 01/e2.mkv", "480p de", { season: 1, episode: 2 });
    await arrive(
      id,
      {
        "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv": "1080p de",
        "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv": "1080p de zwei",
        "Dark.S01E03.German.1080p.WEB.h264-GRP.mkv": "1080p de drei",
      },
      { season: 1 },
    );
    const found = await arrived();
    expect(found.map((c) => [c.episodes, c.old?.file, c.judgement === "new"])).toEqual([
      [[1], "e1.mkv", false],
      [[2], "e2.mkv", false],
      [[3], undefined, true],
    ]);
    await replaceAll();
    expect(await read("tv/Dark/Season 01/e1.mkv")).toBe("1080p de");
    expect(await read("tv/Dark/Season 01/e2.mkv")).toBe("1080p de zwei");
    expect((await names("tv/Dark/Season 01")).filter((n) => n.includes(".namarr-bak-"))).toHaveLength(2);
    expect(listLibraryFiles(db, id)).toHaveLength(3);
  });

  it("ersetzt keine Doppelfolge durch eine Hälfte", async () => {
    const id = await inLibrary("series", "tv/Dark/e1e2.mkv", "720p de", { season: 1, episode: 1, episodeEnd: 2 });
    await arrive(id, { "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv": "1080p de" }, { season: 1, episode: 1 });
    expect(await arrived()).toMatchObject([{ obstacle: "double" }]);
  });
});

describe("Nichts Falsches ersetzen, nichts verschweigen", () => {
  it("wer nach dem Rückgängigmachen einen anderen Film zuordnet, ersetzt nicht mehr die alte Datei des ersten", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    // It was another film after all: assigned in the workbench and renamed there
    const [item] = allItems(db, jobId);
    const other = (await new DemoProvider().searchMovie("Matrix"))[0]!;
    await jobs.updateItem(item!.id, { match: { id: other.id, kind: "movie" }, targetPath: null, approve: true });
    await jobs.executeNow(jobId, { action: "move" });
    await jobs.idle();
    expect(allItems(db, jobId)[0]!.targetPath).toContain("Matrix");
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
  });

  it("eine zu kurze Folge lässt sich durch eine ganze ersetzen", async () => {
    let id = 0;
    for (const e of [1, 2, 3, 4])
      id = await inLibrary("series", `tv/Dark/Season 01/e${e}.mkv`, `1080p de min=${e === 1 ? 5 : 50}`, { season: 1, episode: e });
    const dark = upgrade.list({ below: "1080p", wanted: "de", limit: 5 }).rows[0]!;
    expect(dark.reasons).toEqual(["damaged"]);
    await arrive(id, { "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv": "1080p de min=50" }, { season: 1, episode: 1 });
    expect(await arrived()).toMatchObject([{ old: { file: "e1.mkv" }, judgement: { verdict: "better" } }]);
  });

  it("sagt es, wenn der fertige Download außerhalb der Ordner liegt, statt weiter zu laden", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const row = { id: "d1", releaseId: "r1", title: "Release", category: "movies", state: "completed", importReady: true };
    const dl = upsertQuasarrDownload(db, { ...row, titleId: id, wish: true, outputPath: "/anderswo/pack" });
    await quasarr.importDownload(dl);
    const [a] = await upgrade.arrivals("de");
    expect(JSON.stringify(a)).toContain("outside configured folders");
  });

  it("zeigt einen angekommenen Wunsch weiter, wenn die alte Datei inzwischen aus der Mediathek verschwunden ist", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await fs.rm(at(OLD));
    // What a scan of the folder does with a file that is gone
    removeLibraryFileByPath(db, at(OLD));
    expect(await upgrade.arrivals("de")).toHaveLength(1);
  });

  it("nichts von selbst: auch wenn der Titel vor der Ankunft die Mediathek verlässt", async () => {
    const id = await inLibrary("movie", OLD, "broken");
    const row = { id: "d1", releaseId: "r1", title: "Release", category: "movies" };
    upsertQuasarrDownload(db, { ...row, titleId: id, wish: true, state: "downloading" });
    // The damaged film is deleted by hand while the new one loads
    await fs.rm(at(OLD));
    removeLibraryFileByPath(db, at(OLD));
    await write(`dl/pack/${NEW}`, "1080p de");
    releases = [{ id: "d1", title: "Release", category: "movies", state: "completed", import_ready: true, output_path: at("dl/pack") }];
    await quasarr.poll();
    await expect.poll(() => getJob(db, 1)?.status, { timeout: 10_000 }).toMatch(/ready|done/);
    await jobs.idle();
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("sagt es, wenn der Name des neuen schon einer anderen Datei gehört", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await write("mv/Dune (2021)/Dune (2021).mkv", "von Hand hingelegt");
    await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    expect(await read("mv/Dune (2021)/Dune (2021).mkv")).toBe("von Hand hingelegt");
    expect(await names("dl/pack")).toEqual([NEW]);
    // Nothing was replaced: the comparison is still there, with the reason
    expect(await arrived()).toMatchObject([{ error: expect.any(String) }]);
  });

  it("eine Doppelfolge kann nicht den Namen einer einzelnen bekommen", async () => {
    const id = await inLibrary("series", "tv/Dark/Season 01/Dark - S01E01.mkv", "720p de", { season: 1, episode: 1 });
    await arrive(id, { "Dark.S01E01E02.German.1080p.WEB.h264-GRP.mkv": "1080p de min=60" }, { season: 1, episode: 1 });
    // It would take the single one's name: not offered at all
    const [c] = await arrived();
    expect(c).toMatchObject({ obstacle: "double" });
    expect(c!.seen).toBeUndefined();
    expect(await read("tv/Dark/Season 01/Dark - S01E01.mkv")).toBe("720p de");
  });

  it("ein Verweis (Symlink) in der Mediathek wird nicht als „seitdem geändert“ abgewiesen", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await fs.rename(at(OLD), at("dl/original.avi"));
    await fs.symlink(at("dl/original.avi"), at(OLD));
    await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    if (!c!.seen) return;
    await replaceAll();
    expect(await names("mv/Dune (2021)")).toContain("Dune (2021).mkv");
  });

  it("eigene Untertitel neben der alten Datei bleiben, auch wenn die neue gleichsprachige mitbringt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await write("mv/Dune (2021)/Dune (2021).de.srt", "meine eigenen");
    await arrive(id, { [NEW]: "1080p de", [NEW.replace(".mkv", ".de.srt")]: "fremde" });
    await replaceAll();
    expect(await read("mv/Dune (2021)/Dune (2021).de.srt")).toBe("meine eigenen");
  });

  it("eine Doppelfolge ersetzt keine einzelne", async () => {
    const id = await inLibrary("series", "tv/Dark/Season 01/Dark - S01E01.avi", "720p de", { season: 1, episode: 1 });
    const jobId = await arrive(id, { "Dark.S01E01E02.German.1080p.WEB.h264-GRP.mkv": "1080p de" }, { season: 1, episode: 1 });
    expect(await arrived()).toMatchObject([{ obstacle: "double" }]);
    expect(allItems(db, jobId)).toMatchObject([{ state: "ready" }]);
    expect(listLibraryFiles(db, id).map((f) => [path.basename(f.path), f.episode, f.episodeEnd])).toEqual([["Dark - S01E01.avi", 1, null]]);
  });

  it("die Meldung des Download-Programms (Hook) nimmt einen Wunsch nicht weg, der auf den Vergleich wartet", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    // As `createHookJob` does it
    const job = await jobs.create({
      paths: [at("dl/pack")],
      kind: "hook",
      config: automaticConfig(getSettings(db), undefined, { targets: resolveTargets(getSettings(db)), autoThreshold: 0.9 }),
    });
    await expect.poll(() => getJob(db, job.id)?.status, { timeout: 10_000 }).toMatch(/ready|done/);
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("sagt es, wenn ein Wunsch aus Quasarr verschwindet, bevor er ankommt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const row = { id: "d1", releaseId: "r1", title: "Release", category: "movies", state: "downloading" };
    upsertQuasarrDownload(db, { ...row, titleId: id, wish: true });
    const fetchFn = (async () => Response.json({ items: [], missing_ids: ["d1"] })) as unknown as typeof fetch;
    await new QuasarrService({ db, bus: new EventBus(), jobs, envPathMap: [], log, fetch: fetchFn }).poll();
    expect(await upgrade.arrivals("de")).toHaveLength(1);
  });

  it("ein abgebrochenes Einlesen heißt nicht, dass im Download kein Video ist", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    db.$client.query("DELETE FROM job_items WHERE job_id = ?").run(jobId);
    updateJob(db, jobId, { status: "failed", error: "drive gone" });
    expect(JSON.stringify(await upgrade.arrivals("de"))).toContain("drive gone");
  });
});

describe("Rückgängig und Mediathek", () => {
  it("nennt ein Etikett im alten Namen, das zur neuen Datei nicht mehr passt", async () => {
    const id = await inLibrary("movie", "mv/Dune (2021)/Dune (2021) [720p].mkv", "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    expect(await arrived()).toMatchObject([{ label: "720p" }]);
  });

  it("gibt der alten Datei zurück, was die Mediathek über sie wusste", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const before = upsertLibraryFile(db, { titleId: id, path: at(OLD), size: 7, quality: "720p", edition: "Extended" });
    const jobId = await arrive(id, { "Dune.2021.Extended.German.DL.1080p.BluRay.h264-GRP.mkv": "1080p de" });
    await replaceAll();
    expect(listLibraryFiles(db, id)).toHaveLength(1);
    await jobs.undo({ jobId });
    const [row] = listLibraryFiles(db, id);
    expect(row).toMatchObject({ path: before.path, quality: "720p", edition: "Extended" });
  });
});

const hook = async (file: string) => {
  const job = await jobs.create({
    paths: [at(file)],
    kind: "hook",
    config: automaticConfig(getSettings(db), undefined, { targets: resolveTargets(getSettings(db)), autoThreshold: 0.9 }),
  });
  await expect.poll(() => getJob(db, job.id)?.status, { timeout: 10_000 }).toMatch(/ready|done|failed/);
  await jobs.idle();
  return allItems(db, job.id);
};
const REL = "Dune.2021.German.DL.1080p.BluRay.h264-GRP";

describe("Nach dem Ersetzen: zurücknehmen oder die Sicherung löschen", () => {
  const replaced = async (id = "d1") => {
    const [arrival] = await upgrade.arrivals("de", id);
    if (arrival?.state !== "arrived") throw new Error("not arrived");
    const picks = arrival.files.map((c) => ({ itemId: c.itemId, seen: c.seen! }));
    await upgrade.replace(id, "de", picks, true);
    await jobs.idle();
    return upgrade.replaced(
      id,
      picks.map((p) => p.itemId),
    );
  };

  it("nennt, was ersetzt wurde, und löscht nur diese Sicherung", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const done = await replaced();
    expect(done).toMatchObject({ title: "Dune", year: 2021, running: false, bytes: "720p de".length });
    expect(done.operationIds).toHaveLength(1);
    expect(done.backups).toEqual(done.operationIds);
    expect(await jobs.deleteBackups({ operationIds: done.backups })).toMatchObject({ deleted: 1, kept: 0 });
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).mkv"]);
    expect((await upgrade.replaced("d1", [])).backups).toEqual([]);
  });

  it("lässt die Sicherung einer früheren Ersetzung liegen", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await replaced();
    await new LibraryInspector({
      db,
      bus: new EventBus(),
      log: log as never,
      probe,
      hasProbe: async () => true,
      provider: () => new DemoProvider(),
    } as never).run();
    await arrive(id, { "Dune.2021.German.DL.2160p.BluRay.h265-GRP.mkv": "2160p de" }, {}, "d2");
    const second = await replaced("d2");
    expect(second.backups).toHaveLength(1);
    await jobs.deleteBackups({ operationIds: second.backups });
    const left = (await names("mv/Dune (2021)")).filter((n) => n.includes(".namarr-bak-"));
    expect(left).toHaveLength(1);
    expect(await read(`mv/Dune (2021)/${left[0]}`)).toBe("720p de");
  });

  it("behält die letzte Kopie, wenn die neue Datei fehlt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const done = await replaced();
    await fs.rm(at("mv/Dune (2021)/Dune (2021).mkv"));
    expect(await jobs.deleteBackups({ operationIds: done.backups })).toMatchObject({ deleted: 0, kept: 1 });
    expect((await names("mv/Dune (2021)")).filter((n) => n.includes(".namarr-bak-"))).toHaveLength(1);
  });

  it("nimmt mit „Rückgängig“ genau diese Ersetzung zurück", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const done = await replaced();
    await jobs.undo({ operationIds: done.operationIds });
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect((await upgrade.replaced("d1", [])).operationIds).toEqual([]);
  });
});

describe("Ohne Rückfrage nur das eindeutig Bessere, auch beim Server", () => {
  /** Large enough for the rates the fake probe names, over a running time of a moment. */
  const full = (text: string) => `${text} min=0.001`.padEnd(42_000);
  /** What namarr read in the name a file had before it was renamed. */
  const renamed = (from: string, edition: string) => {
    const job = createJob(db, { kind: "manual", sourcePaths: [], config: {} as never });
    const [item] = insertItems(db, [{ jobId: job.id, sourcePath: at(from), size: 1 } as never]);
    updateItem(db, item!.id, { state: "done", targetPath: at(OLD), parsedJson: { edition, release: {}, episodes: [] } as never });
  };

  it("kennt die Fassung der alten Datei aus dem Verlauf, wenn ihr Name sie nicht mehr sagt", async () => {
    const id = await inLibrary("movie", OLD, full("720p de"));
    renamed("dl/Dune.Extended.avi", "Extended");
    await arrive(id, { [NEW]: full("1080p de,en") });
    expect(await arrived()).toMatchObject([{ asks: ["edition"], free: false, otherEdition: true }]);
  });

  it("merkt eine andere Fassung auch bei einer Folge", async () => {
    const id = await inLibrary("series", "tv/Dark/Dark - S01E01.avi", "720p de", { season: 1, episode: 1 });
    await arrive(id, { "Dark.S01E01.UNCUT.German.1080p.BluRay.h264-GRP.mkv": "1080p de" }, { season: 1, episode: 1 });
    expect((await arrived())[0]!.asks).toContain("edition");
  });

  it("nennt das Wort im Namen, das niemand liest", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { "Dune.2021.German.1080p.BluRay.ZZTOP.h264-GRP.mkv": "1080p de" });
    expect(await arrived()).toMatchObject([{ words: ["ZZTOP"], free: false }]);
  });

  const seenNow = async () => (await arrived()).map((c) => ({ itemId: c.itemId, seen: c.seen! }));

  it("ersetzt nicht, wenn sich das Urteil seit dem Blick geändert hat, obwohl beide Dateien gleich blieben", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    const picks = await seenNow();
    db.$client.query("UPDATE library_files SET edition = 'extended'").run();
    expect(await arrived()).toMatchObject([{ judgement: { verdict: "unsure" } }]);
    await expect(upgrade.replace("d1", "de", picks)).rejects.toThrow(/upgrade_error_changed/);
    await expect(upgrade.replace("d1", "de", picks, true)).rejects.toThrow(/upgrade_error_changed/);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
  });

  it("ersetzt ohne Bestätigung nichts, was nicht eindeutig besser ist", async () => {
    const id = await inLibrary("movie", OLD, "720p de,en");
    await arrive(id, { [NEW]: "1080p de" });
    const picks = await seenNow();
    await expect(upgrade.replace("d1", "de", picks)).rejects.toThrow(/upgrade_error_confirm/);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    await upgrade.replace("d1", "de", picks, true);
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toContain("Dune (2021).mkv");
  });

  it("ersetzt das eindeutig Bessere auch ohne Bestätigung", async () => {
    const id = await inLibrary("movie", OLD, full("720p de"));
    await arrive(id, { [NEW]: full("1080p de,en") });
    await upgrade.replace("d1", "de", await seenNow());
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toContain("Dune (2021).mkv");
  });

  it("liest beim Ersetzen neu und fragt mit den neuen Gründen", async () => {
    const id = await inLibrary("movie", OLD, full("720p de"));
    await arrive(id, { [NEW]: full("1080p de,en") });
    expect(await arrived()).toMatchObject([{ free: true, asks: [] }]);
    const picks = await seenNow();
    // The same size and time, but another content: only reading it again can tell
    const file = at(`dl/pack/${NEW}`);
    const st = await fs.stat(file);
    await fs.writeFile(file, full("1080p en,en"));
    await fs.utimes(file, st.atime, st.mtime);
    await expect(upgrade.replace("d1", "de", picks)).rejects.toThrow(/upgrade_error_changed/);
    expect(await arrived()).toMatchObject([{ free: false }]);
  });

  it("merkt die andere Fassung auch, wenn nur der Name des Release sie nennt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" }, { title: "Dune.2021.Directors.Cut.German.1080p.BluRay.x264-GRP" });
    expect(await arrived()).toMatchObject([{ otherEdition: true, judgement: { verdict: "unsure" } }]);
  });

  it("fragt, wenn nur eine von zwei CDs ersetzt würde", async () => {
    await inLibrary("movie", "mv/Dune (2021)/Dune CD1.avi", "720p de", { part: 1 });
    const id = await inLibrary("movie", "mv/Dune (2021)/Dune CD2.avi", "720p de", { part: 2 });
    await arrive(id, { "Dune.2021.German.CD1.1080p.BluRay.h264-GRP.mkv": "1080p de" });
    expect(await arrived()).toMatchObject([{ onePart: true, judgement: { verdict: "unsure" } }]);
  });
});

describe("Wünsche und andere Downloads", () => {
  it("ein fehlgeschlagener Wunsch hält dasselbe Release nicht auf, das der Nutzer anders lädt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    upsertQuasarrDownload(db, { id: "d1", releaseId: "r1", title: REL, category: "movies", state: "failed", titleId: id, wish: true });
    await write(`dl/${REL}/${REL}.mkv`, "1080p de");
    // Not left out without a word, and not filed by itself: it joins the comparison
    expect(await hook(`dl/${REL}`)).toHaveLength(1);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await arrived()).toMatchObject([{ judgement: { verdict: "better" } }]);
  });

  it.each(["downloading", "completed"])(
    "aus der Liste entfernt (%s): ein späterer Bericht lässt ihn nicht von selbst laufen",
    async (state) => {
      const id = await inLibrary("movie", OLD, "720p de");
      upsertQuasarrDownload(db, { id: "d1", releaseId: "r1", title: REL, category: "movies", state, titleId: id, wish: true });
      await quasarr.removeTracked("d1");
      expect((await quasarr.poll()).downloads).toEqual([]);
      expect(await upgrade.arrivals("de")).toEqual([]);
      await write(`dl/${REL}/${REL}.mkv`, "1080p de");
      expect(await hook(`dl/${REL}`)).toMatchObject([{ state: "needs_review" }]);
      expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    },
  );

  it("aus der Liste entfernt und dann gewöhnlich noch einmal geladen: er steht wieder da, ohne die Marke", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    upsertQuasarrDownload(db, { id: "d1", releaseId: "r1", title: REL, category: "movies", state: "failed", titleId: id, wish: true });
    await quasarr.removeTracked("d1");
    await quasarr.grab({ releaseId: "r1", title: REL, category: "movies", titleId: id });
    expect((await quasarr.poll()).downloads).toMatchObject([{ id: "d1", wish: null }]);
  });

  it("der in den Vergleich aufgenommene Bericht übersteht einen Neustart beim Einlesen", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    upsertQuasarrDownload(db, { id: "d1", releaseId: "r1", title: REL, category: "movies", state: "failed", titleId: id, wish: true });
    await write(`dl/${REL}/${REL}.mkv`, "1080p de");
    const [item] = await hook(`dl/${REL}`);
    // As if the server had stopped while reading
    deleteItems(db, item!.jobId);
    updateJob(db, item!.jobId, { status: "scanning" });
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    expect(allItems(db, item!.jobId)).toHaveLength(1);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
  });

  it("nach dem Ersetzen ist der Wunsch erledigt: ein späterer Download am selben Ort läuft wieder", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    expect(await upgrade.arrivals("de")).toEqual([]);
    await write("dl/pack/Matrix.1999.German.1080p.BluRay.h264-GRP.mkv", "1080p de");
    expect(await hook("dl/pack")).toMatchObject([{ state: "done" }]);
  });

  it("ein anderer Download neben einem wartenden Wunsch wird genommen", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await write("dl/pack2/Matrix.1999.German.1080p.BluRay.h264-GRP.mkv", "1080p de");
    expect(await hook("dl/pack2")).toHaveLength(1);
  });

  it("der Hook lässt einen Wunsch auch dann liegen, wenn Quasarr seinen Ordner über einen Verweis nennt", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await write(`dl/pack/${NEW}`, "1080p de");
    // As on Fedora Atomic: /home is a link to /var/home
    await fs.symlink(at("dl"), at("link"));
    const row = { id: "d1", releaseId: "r1", title: "Release", category: "movies", state: "completed", importReady: true };
    await quasarr.importDownload(upsertQuasarrDownload(db, { ...row, titleId: id, wish: true, outputPath: at("link/pack") }));
    await hook("dl/pack");
    expect(await names("dl/pack")).toEqual([NEW]);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
  });

  it("„Nicht mehr zeigen“ während er lädt: der Download läuft danach nicht von selbst", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    upsertQuasarrDownload(db, { id: "d1", releaseId: "r1", title: REL, category: "movies", state: "downloading", titleId: id, wish: true });
    upgrade.dismiss("d1");
    await write(`dl/pack/${NEW}`, "1080p de");
    releases = [{ id: "d1", title: REL, category: "movies", state: "completed", import_ready: true, output_path: at("dl/pack") }];
    await quasarr.poll();
    await new Promise((r) => setTimeout(r, 300));
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await names("dl/pack")).toEqual([NEW]);
    expect(await upgrade.arrivals("de")).toEqual([]);
  });

  it("nach „Nicht mehr zeigen“ wartet dasselbe Release auf Zustimmung, statt still zu verschwinden", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    upgrade.dismiss("d1");
    expect(await hook("dl/pack")).toMatchObject([{ state: "needs_review" }]);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("dasselbe Release an anderem Ort, während der Vergleich wartet, ist ein eigener Download und wartet", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW]: "1080p de" });
    await write(`dl/Release/${NEW}`, "1080p de");
    expect(await hook("dl/Release")).toHaveLength(1);
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi"]);
  });
});

describe("Die Zustimmung hält", () => {
  it.each([
    ["Doppelpunkt und Fragezeichen", "mv/Dune/Dune: Teil 1?.avi", NEW],
    ["Leerzeichen vor der Endung", "mv/Dune/Dune (2021) .avi", NEW],
    ["zerlegte Umlaute", "mv/Dune/Du\u0308ne.avi", NEW],
    ["große Endung der neuen", "mv/Dune/Dune.avi", NEW.replace(".mkv", ".MKV")],
    ["Punkte im Namen", "mv/Dune/Dune.v1.5...avi", NEW],
    ["dieselbe Datei in Großschreibung", "mv/Dune/Dune.AVI", NEW.replace(".mkv", ".avi")],
  ])("ersetzt auch bei: %s", async (_, old, next) => {
    const id = await inLibrary("movie", old, "720p de");
    const jobId = await arrive(id, { [next]: "1080p de" });
    await replaceAll();
    expect(allItems(db, jobId)).toMatchObject([{ state: "done", error: null }]);
    expect(listOperations(db, { jobId })).toMatchObject([{ backupPath: expect.stringContaining(at(old)) }]);
    await jobs.undo({ jobId });
    expect(await read(old)).toBe("720p de");
  });

  it("nach geänderten Einstellungen und einem zweiten Klick für die nächste Folge", async () => {
    const id = await inLibrary("series", "tv/Dark/Season 01/e1.avi", "720p de", { season: 1, episode: 1 });
    await inLibrary("series", "tv/Dark/Season 01/e2.avi", "480p de", { season: 1, episode: 2 });
    const jobId = await arrive(
      id,
      { "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv": "1080p de", "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv": "1080p de zwei" },
      { season: 1 },
    );
    for (const n of [1, 2]) {
      const c = (await arrived()).find((f) => f.episodes[0] === n)!;
      await upgrade.replace("d1", "de", [{ itemId: c.itemId, seen: c.seen! }], true);
      await jobs.idle();
      setSettings(db, { language: "en-US" });
    }
    expect(
      listLibraryFiles(db, id)
        .map((f) => path.basename(f.path))
        .sort(),
    ).toEqual(["e1.mkv", "e2.mkv"]);
    await jobs.undo({ jobId });
    expect(await names("tv/Dark/Season 01")).toEqual(["e1.avi", "e2.avi"]);
    expect(
      listLibraryFiles(db, id)
        .map((f) => path.basename(f.path))
        .sort(),
    ).toEqual(["e1.avi", "e2.avi"]);
  });
});

describe("Absturz mitten im Ersetzen", () => {
  const renames = [
    [OLD, "avi"],
    [OLD.replace(".avi", ".mkv"), "mkv"],
  ] as const;
  const moments = [
    "vor dem Beiseitelegen",
    "nach dem Beiseitelegen",
    "halbe Kopie",
    "neue Datei liegt",
    "neue Datei liegt, Quelle noch da",
  ] as const;
  it.each(renames.flatMap(([old]) => moments.map((m) => [old, m] as const)))("%s, %s", async (old, moment) => {
    const id = await inLibrary("movie", old, "720p de");
    await write("mv/Dune (2021)/Dune (2021).de.srt", "eigene");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    void jobs.inFileQueue(() => new Promise<void>(() => {}));
    await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }], true);
    // What `executeOperation` notes and does until the power goes
    const to = at("mv/Dune (2021)/Dune (2021).mkv");
    const from = at("dl/pack", NEW);
    const backup = `${at(old)}.namarr-bak-1700000000000`;
    const part = `${to}.namarr-part`;
    setStep(db, { action: "move", from, to, size: 8, part, backup, along: [], jobId, itemId: c!.itemId });
    if (moment !== moments[0]) await fs.rename(at(old), backup);
    if (moment === moments[2]) await fs.writeFile(part, "10");
    if (moment === moments[3]) await fs.rename(from, to);
    if (moment === moments[4]) await fs.copyFile(from, to);
    const again = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log: log as never,
      notify: async () => {},
      renamed: (ids) => void library.syncRenamedItems(ids),
      onUndone: (ops) => library.syncUndoneOperations(ops),
    });
    await again.resume(failInterruptedJobs(db));
    await again.idle();
    jobs = again;
    const dir = await names("mv/Dune (2021)");
    expect(dir).toEqual(expect.arrayContaining(["Dune (2021).de.srt", "Dune (2021).mkv", expect.stringContaining(".namarr-bak-")]));
    expect(dir).toHaveLength(3);
    expect(await read("mv/Dune (2021)/Dune (2021).mkv")).toBe("1080p de");
    expect(listLibraryFiles(db, id).map((f) => f.path)).toEqual([to]);
    expect(listOperations(db, { jobId })).toHaveLength(1);
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await read(old)).toBe("720p de");
    expect(await names("mv/Dune (2021)")).toEqual([path.basename(old), "Dune (2021).de.srt"].sort());
    expect(listLibraryFiles(db, id).map((f) => f.path)).toEqual([at(old)]);
  });
});

describe("Die gemerkte Liste", () => {
  const count = () => upgrade.list({ below: "1080p", wanted: "de", limit: 50 }).rows.map((e) => e.reasons.join());
  it("folgt Scan, Lassen, Ignorieren, Löschen und anderem Wunsch", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    expect(count()).toEqual(["resolution"]);
    expect(upgrade.list({ below: "720p", wanted: "en", limit: 50 }).rows).toMatchObject([{ reasons: ["language"] }]);
    await inLibrary("movie", OLD, "1080p de");
    expect(count()).toEqual([]);
    await inLibrary("movie", OLD, "480p de");
    expect(count()).toEqual(["resolution"]);
    upgrade.keep(id, null, true);
    expect(count()).toEqual([]);
    upgrade.keep(id, null, false);
    expect(count()).toEqual(["resolution"]);
    removeLibraryFileByPath(db, at(OLD));
    expect(count()).toEqual([]);
  });

  it("nach Ersetzen und Rückgängig bei gleichem Namen, sobald die Dateien neu gelesen sind", async () => {
    const old = OLD.replace(".avi", ".mkv");
    const id = await inLibrary("movie", old, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    expect(count()).toEqual(["resolution"]);
    const inspector = new LibraryInspector({
      db,
      bus: new EventBus(),
      log: log as never,
      probe,
      hasProbe: async () => true,
      provider: () => new DemoProvider(),
    } as never);
    await replaceAll();
    await inspector.run();
    expect(count()).toEqual([]);
    await jobs.undo({ jobId });
    await inspector.run();
    expect(count()).toEqual(["resolution"]);
  });
});

describe("Wirklich kürzere Folge", () => {
  it("lässt sich verbessern, wenn alte und neue gleich lang laufen", async () => {
    let id = 0;
    for (const e of [1, 2, 3, 4])
      id = await inLibrary("series", `tv/Dark/Season 01/e${e}.mkv`, `${e === 1 ? "480p" : "1080p"} de min=${e === 1 ? 30 : 50}`, {
        season: 1,
        episode: e,
      });
    await arrive(id, { "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv": "1080p de min=30" }, { season: 1, episode: 1 });
    const [c] = await arrived();
    expect(c!.judgement).not.toMatchObject({ verdict: "notBetter" });
  });
});

describe("Jede Schicht der Zustimmung für sich", () => {
  /** Agreed to, and then the queue stands still. */
  async function agreed() {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    const [c] = await arrived();
    let go!: () => void;
    void jobs.inFileQueue(() => new Promise<void>((done) => (go = done)));
    await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }], true);
    return { jobId, itemId: c!.itemId, go };
  }
  const untouched = async () => expect(await read(OLD)).toBe("720p de");

  it("vor dem Verschieben: die neue Datei ist seit dem Klick eine andere", async () => {
    const { jobId, go } = await agreed();
    await write(`dl/pack/${NEW}`, "1080p de ganz anders");
    go();
    await jobs.idle();
    await untouched();
    expect(allItems(db, jobId)).toMatchObject([{ state: "failed", error: expect.stringContaining("jobs_error_changed") }]);
  });

  it("vor dem Verschieben: die Datei ist seit dem Klick einem anderen Film zugeordnet", async () => {
    const { jobId, itemId, go } = await agreed();
    const item = allItems(db, jobId)[0]!;
    updateItem(db, itemId, { matchJson: { ...item.matchJson!, best: { ...item.matchJson!.best!, id: "603" } } });
    go();
    await jobs.idle();
    await untouched();
    expect(allItems(db, jobId)).toMatchObject([{ state: "failed", error: expect.stringContaining("jobs_error_changed") }]);
  });

  it("veraltet: wer die Datei anders zuordnet, gibt ihr auch den alten Namen nicht mehr", async () => {
    const { jobId, itemId, go } = await agreed();
    jobs.cancel(jobId);
    go();
    await jobs.idle();
    const other = (await new DemoProvider().searchMovie("Matrix"))[0]!;
    await jobs.updateItem(itemId, { match: { id: other.id, kind: "movie" } });
    expect(allItems(db, jobId)[0]!.targetPath).toContain("Matrix");
    expect(getJob(db, jobId)!.config.replace).toEqual({});
  });

  it("Rückgängig hebt sie auf: ein neuer Lauf in der Werkbank nimmt der alten Datei nicht noch einmal den Platz", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    await jobs.undo({ jobId });
    await jobs.approve([allItems(db, jobId)[0]!.id]);
    await jobs.executeNow(jobId, { action: "move" });
    await jobs.idle();
    await untouched();
  });
});

describe("Was ein Wunsch nie tut", () => {
  it("er läuft nie von selbst, auch nicht in einem späteren Lauf", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    expect(getJob(db, jobId)!.config).toMatchObject({ alwaysReview: true, conflictPolicy: "skip" });
    expect(getJob(db, jobId)!.config.autoThreshold).toBeUndefined();
  });

  it("er legt in der Werkbank nichts als zweite Version neben eine Datei gleichen Namens", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await write("mv/Dune (2021)/Dune (2021).mkv", "von Hand hingelegt");
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    await jobs.approve([allItems(db, jobId)[0]!.id]);
    await jobs.executeNow(jobId, { action: "move" });
    await jobs.idle();
    expect(await names("mv/Dune (2021)")).toEqual(["Dune (2021).avi", "Dune (2021).mkv"]);
    expect(await names("dl/pack")).toEqual([NEW]);
  });

  it("ist die alte nicht lesbar, ist es nicht eindeutig und sagt warum", async () => {
    const id = await inLibrary("movie", OLD, "broken");
    await arrive(id, { [NEW]: "1080p de" });
    expect(await arrived()).toMatchObject([{ judgement: { verdict: "unsure", doubts: ["oldUnreadable"] } }]);
  });

  it("eine andere Fassung ist nie eindeutig besser", async () => {
    const id = await inLibrary("movie", OLD, "720p de");
    await arrive(id, { [NEW.replace("2021.", "2021.Extended.")]: "1080p de" });
    expect(await arrived()).toMatchObject([{ otherEdition: true, judgement: { verdict: "unsure" } }]);
  });
});

describe("Die Dateiprüfung: eine beschädigte Datei ersetzen", () => {
  /** What a night of the file check noted: the header still reads, the content is not what it was. */
  async function damaged(file: string) {
    const st = await fs.stat(at(file));
    const known = { algorithm: "xxh3", value: "1", size: st.size, mtime: Math.round(st.mtimeMs), inode: st.ino };
    saveChecksum(db, at(file), { ...known, state: "damaged" });
  }
  const list = () => upgrade.list({ below: "1080p", wanted: "de", limit: 50 }).rows.map((e) => e.reasons.join());

  it("steht als defekt in der Liste, und eine heile gleicher Güte ist wirklich besser", async () => {
    const id = await inLibrary("movie", OLD, "1080p de");
    expect(list()).toEqual([]);
    await damaged(OLD);
    expect(list()).toEqual(["damaged"]);
    await arrive(id, { [NEW]: "1080p de" });
    expect(await arrived()).toMatchObject([{ judgement: { verdict: "better", gains: ["repaired"], losses: [] } }]);
  });

  it("was die neue dabei verliert, wird trotzdem genannt", async () => {
    const id = await inLibrary("movie", OLD, "1080p de,en");
    await damaged(OLD);
    await arrive(id, { [NEW]: "720p de" });
    expect(await arrived()).toMatchObject([
      { judgement: { verdict: "unsure", losses: [{ kind: "resolution" }, { kind: "audio", language: "en" }] } },
    ]);
  });

  it.each([OLD, OLD.replace(".avi", ".mkv")])("der Befund bleibt bei der alten Datei, beim Ersetzen und zurück: %s", async (old) => {
    const id = await inLibrary("movie", old, "720p de");
    await damaged(old);
    const jobId = await arrive(id, { [NEW]: "1080p de" });
    await replaceAll();
    const backup = listOperations(db, { jobId })[0]!.backupPath!;
    expect(getChecksum(db, backup)).toMatchObject({ state: "damaged" });
    const next = at(old.replace(/\.\w+$/, ".mkv"));
    expect(getChecksum(db, next)).toBeUndefined();
    if (next !== at(old)) expect(getChecksum(db, at(old))).toBeUndefined();
    expect(list().join()).not.toContain("damaged");
    await jobs.undo({ jobId });
    expect(getChecksum(db, at(old))).toMatchObject({ state: "damaged" });
    expect(getChecksum(db, backup)).toBeUndefined();
    if (next !== at(old)) expect(getChecksum(db, next)).toBeUndefined();
  });
});

describe("Die Adresse der Mediathek", () => {
  it("„Geht besser“ und „Aufräumen“ teilen sich keinen Namen, sonst nähme eines dem anderen die Wahl", () => {
    const all = { kind: "series", sort: "rating", of: "series", by: "name", dir: "desc", note: "old", genre: "x", year: "2000", q: "y" };
    const [mine, theirs] = [upgradeSearch(all), cleanupSearch(all)];
    const set = (s: object) => Object.entries(s).flatMap(([k, v]) => (v === undefined ? [] : [k]));
    expect(set(mine).filter((k) => set(theirs).includes(k))).toEqual([]);
    expect(Object.keys(mine).filter((k) => k in theirs)).toEqual([]);
    expect(mine).toMatchObject({ of: "series", by: "name", dir: "desc" });
  });
});
