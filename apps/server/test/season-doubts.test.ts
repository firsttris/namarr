import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MetadataProvider } from "@namarr/core";
import {
  allItems,
  type Db,
  inboxGroups,
  inboxIdsFrom,
  inboxItems,
  inboxShares,
  listLibraryFiles,
  openDatabase,
  setFileMedia,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryFiles } from "~/components/LibraryFileCard";
import { buildRows } from "~/components/PreviewTable";
import { AUTO_APPROVE } from "~/lib/constants";
import { localizeIn } from "~/lib/i18n";
import { bestFirst } from "~/lib/library-copies";
import { approveInbox } from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { archiveDuplicate, isSpareCopy, LibraryService } from "~/server/library.server";
import { startCheck } from "~/server/library-check.server";
import type { Runtime } from "~/server/runtime.server";

// The demo's Severance: season 2 has 10 episodes of 50 minutes.
let tmp: string;
let db: Db;
let jobs: JobService;
/** Minutes by file name; unnamed files run as long as an episode. */
let minutes: (name: string) => number | undefined;
const probe = vi.fn(async (file: string) => {
  const m = minutes(path.basename(file));
  return { resolution: "1080p", videoCodec: "H.264", audio: [], duration: m === undefined ? undefined : m * 60 };
});
const log = { info() {}, warn() {}, error() {} };

/** A source of its own, for what the demo catalog cannot say: Harbor Lights, one season. */
let size = 26;
let runtime = 22;
const titles = ["The Broken Anchor", "Red Tide Rising", "Midnight Ferry", "Empty Harbour", "The Last Signal", "Paper Boats"];
const show = { provider: "tmdb", id: "7", kind: "series" as const, title: "Harbor Lights", year: 2010 };
const harbor = {
  name: "tmdb",
  searchMovie: async () => [],
  searchSeries: async () => [show],
  details: async () => show,
  episodes: async () => Array.from({ length: size }, (_, i) => ({ season: 1, episode: i + 1, title: titles[i] ?? `Tale ${i}`, runtime })),
} as unknown as MetadataProvider;
const harborName = (e: number, more = "", lines = "1080p") =>
  `Harbor.Lights.S01E${String(e).padStart(2, "0")}${more}.${lines}.WEB.h264-GRP.mkv`;
const harborUpTo = (n: number) => Array.from({ length: n }, (_, i) => harborName(i + 1));
function useHarbor(minutesOfAll: number, sourceSays = 22, episodesListed = 26) {
  runtime = sourceSays;
  size = episodesListed;
  minutes = () => minutesOfAll;
  jobs = new JobService({ db, bus: new EventBus(), provider: () => harbor, log, probe, notifyInbox: async () => {} });
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-doubt-")));
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: path.join(tmp, "lib"), name: "lib", kind: "series", default: true },
    ],
  });
  jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, probe, notifyInbox: async () => {} });
  minutes = () => 50;
  probe.mockClear();
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const name = (e: number, more = "") => `Severance.S02E${String(e).padStart(2, "0")}${more}.1080p.WEB.h264-GRP.mkv`;
const episodes = (n: number) => Array.from({ length: n }, (_, i) => name(i + 1));

async function run(names: string[], kind: "manual" | "watch" = "manual", dir = "in") {
  await fs.mkdir(path.join(tmp, dir), { recursive: true });
  for (const n of names) await fs.writeFile(path.join(tmp, dir, n), n);
  const job = await jobs.create({
    paths: [path.join(tmp, dir)],
    kind,
    config: { mode: "media", preset: "kodi", action: "move", conflictPolicy: "skip", targetRoot: path.join(tmp, "lib") },
  });
  await jobs.idle();
  const items = () => allItems(db, job.id).sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  return { job, items };
}
const states = (items: { state: string }[]) => [...new Set(items.map((i) => i.state))];
const said = (item: { reasons: string[] }) => localizeIn(item.reasons[0]!, "en");

describe("eine Staffel mit zweifelhaften Nummern", () => {
  it("wartet ganz, wenn jede Datei zwei Folgen lang ist, mit einem Grund für alle", async () => {
    minutes = () => 100;
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["needs_review"]);
    expect(new Set(items().map(said)).size).toBe(1);
    expect(said(items()[0]!)).toContain("5 of 5 files run about 2 times as long");
    expect(items().every((i) => i.confidence <= 0.85)).toBe(true);
  });

  it("läuft nach der Bestätigung, die nur für diesen Stand gilt", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5));
    await jobs.approve(items().map((i) => i.id));
    expect(states(items())).toEqual(["ready"]);
    await jobs.recompute(job.id);
    expect(states(items())).toEqual(["ready"]);
    // Another state of the season: one file less
    await jobs.updateItem(items()[4]!.id, { excluded: true });
    expect(states(items().slice(0, 4))).toEqual(["needs_review"]);
  });

  it("läuft aus dem überwachten Ordner nie von selbst, auch nicht ab einer Sicherheit", async () => {
    minutes = () => 100;
    const { items } = await run(episodes(5), "watch");
    expect(states(items())).toEqual(["needs_review"]);
    expect(inboxIdsFrom(db, 0)).toHaveLength(5);
    // Not counted as sure, on the start page and in the inbox
    expect(inboxGroups(db, AUTO_APPROVE).sure).toBe(0);
    expect(inboxShares(db, AUTO_APPROVE)).toEqual({ sure: 0, check: 5, unmatched: 0 });
    const rt = { db, jobs, log } as unknown as Runtime;
    expect(await approveInbox(rt, { minConfidence: AUTO_APPROVE })).toEqual({ approved: 0, done: 0 });
    expect(states(items())).toEqual(["needs_review"]);
    // Named one by one, the user has decided
    expect(await approveInbox(rt, { itemIds: items().map((i) => i.id) })).toEqual({ approved: 5, done: 5 });
  });

  it("lässt sich der Reihe nach als Doppelfolgen nummerieren, als Vorschlag", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5));
    expect(said(items()[0]!)).toContain("The source lists 10 episodes, exactly 2 per file");
    await jobs.numberInOrder(job.id, items()[0]!.id);
    expect(items().map((i) => /S02E\d\d-E\d\d|2x\d\d-\d\d/.exec(path.basename(i.targetPath!))?.[0])).toEqual([
      "2x01-02",
      "2x03-04",
      "2x05-06",
      "2x07-08",
      "2x09-10",
    ]);
    expect(states(items())).toEqual(["needs_review"]);
    expect(await fs.readdir(path.join(tmp, "in"))).toHaveLength(5);
    await jobs.approve(items().map((i) => i.id));
    await jobs.executeNow(job.id);
    expect(states(items())).toEqual(["done"]);
  });

  it("der Vorschlag wartet auch bei niedriger Schwelle auf die Bestätigung", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5), "watch");
    db.$client.run("UPDATE jobs SET config_json = json_set(config_json, '$.autoThreshold', 0.5)");
    await jobs.numberInOrder(job.id, items()[0]!.id);
    expect(states(items())).toEqual(["needs_review"]);
    const rt = { db, jobs, log } as unknown as Runtime;
    expect(await approveInbox(rt, { minConfidence: AUTO_APPROVE })).toEqual({ approved: 0, done: 0 });
  });

  it("bietet das nur an, wenn die Folgen der Quelle genau aufgehen", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(4));
    expect(said(items()[0]!)).not.toContain("exactly");
    await expect(jobs.numberInOrder(job.id, items()[0]!.id)).rejects.toThrow();
  });

  it("eine normale Staffel läuft wie bisher", async () => {
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["ready"]);
  });

  it("ohne Laufzeiten wird nichts gesagt", async () => {
    minutes = () => undefined;
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["ready"]);
  });

  it("von einer großen Staffel werden nur wenige Dateien gelesen, und jede nur einmal", async () => {
    const { job } = await run(episodes(10));
    const first = probe.mock.calls.length;
    expect(first).toBeLessThanOrEqual(4);
    await jobs.recompute(job.id);
    expect(probe).toHaveBeenCalledTimes(first);
  });
});

describe("Teile", () => {
  const two = [name(1, ".cd1"), name(1, ".cd2")];
  it("ganze Folgen auf einer Nummer werden nie still cd1 und cd2", async () => {
    const { items } = await run(two, "watch");
    expect(states(items())).toEqual(["needs_review"]);
    expect(said(items()[0]!)).toContain("parts");
  });
  it("echte Teile bleiben", async () => {
    minutes = () => 25;
    const { items } = await run(two);
    expect(states(items())).toEqual(["ready"]);
    expect(items().map((i) => path.basename(i.targetPath!))).toEqual([expect.stringContaining("cd1"), expect.stringContaining("cd2")]);
  });
});

describe("aus der Prüfung", () => {
  it.each([
    [25, 42],
    [25, 43.5],
    [30, 42],
    [30, 44],
  ])("Quelle sagt %i Minuten, 13 Dateien zu %f Minuten, 26 Folgen: fragt", async (source, file) => {
    useHarbor(file, source);
    expect(states((await run(harborUpTo(13), "watch")).items())).toEqual(["needs_review"]);
  });

  it("verschiedene Titel auf einer Nummer warten auch, wenn ffprobe 20 Minuten liest und die Quelle 30 sagt", async () => {
    useHarbor(20, 30);
    const names = Array.from({ length: 84 }, (_, i) =>
      harborName((i % 6) + 1, `.Kapitel${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}.CD${Math.floor(i / 6) + 1}.GERMAN`),
    );
    expect(states((await run(names, "watch")).items())).toEqual(["needs_review"]);
  });

  it("die Serie von Hand zuzuweisen macht falsche Nummern nicht sicher", async () => {
    useHarbor(22);
    const named = [2, 3, 1, 5, 4, 6].map((t, i) => harborName(i + 1, `.${titles[t - 1]!.replaceAll(" ", ".")}`));
    const { items } = await run(named, "watch");
    expect(inboxShares(db, AUTO_APPROVE).sure).toBe(0);
    await jobs.assign(
      items().map((i) => i.id),
      { id: "7", kind: "series" },
    );
    expect(inboxShares(db, AUTO_APPROVE).sure).toBe(0);
    await approveInbox({ db, jobs, log } as unknown as Runtime, { minConfidence: AUTO_APPROVE });
    expect(states(items())).toEqual(["needs_review"]);
  });

  it("nummeriert nicht der Reihe nach, wenn eine Folge in zwei Fassungen dabei ist", async () => {
    useHarbor(44, 22, 10);
    const names = [harborName(1), harborName(2), harborName(2, "", "720p"), harborName(3), harborName(4)];
    const { job, items } = await run(names);
    await expect(jobs.numberInOrder(job.id, items()[0]!.id)).rejects.toThrow();
  });

  it("im Eingang steht der Grund, der gerade gilt", async () => {
    useHarbor(44);
    const { job, items } = await run(harborUpTo(13), "watch");
    await jobs.numberInOrder(job.id, items()[0]!.id);
    const [entry] = inboxItems(db, [items()[0]!.id]);
    expect(entry!.reason).toBe(items()[0]!.reasons[0]);
  });

  it("Abbrechen hält auch das Lesen der Laufzeiten an", async () => {
    useHarbor(44, 22, 200);
    let probed = 0;
    const slow = async () => {
      probed++;
      await new Promise((r) => setTimeout(r, 20));
      return { audio: [], duration: undefined };
    };
    jobs = new JobService({ db, bus: new EventBus(), provider: () => harbor, log, probe: slow });
    const parts = harborUpTo(30).flatMap((n) => [n.replace("h264-GRP", "h264-GRP.CD1"), n.replace("h264-GRP", "h264-GRP.CD2")]);
    await fs.mkdir(path.join(tmp, "in"));
    for (const n of parts) await fs.writeFile(path.join(tmp, "in", n), n);
    const job = await jobs.create({
      paths: [path.join(tmp, "in")],
      config: { mode: "media", preset: "kodi", action: "move", conflictPolicy: "skip" },
    });
    while (!probed) await new Promise((r) => setTimeout(r, 5));
    jobs.cancel(job.id);
    await jobs.idle();
    expect(probed).toBeLessThan(20);
  });

  it("eine Datei, die einmal nicht zu lesen war, wird wieder gelesen", async () => {
    useHarbor(0);
    minutes = () => undefined;
    const { job, items } = await run(harborUpTo(5));
    minutes = () => 44;
    await jobs.recompute(job.id);
    expect(states(items())).toEqual(["needs_review"]);
  });

  it("eine einzeln angekommene Datei mit dem Titel einer anderen Folge wartet", async () => {
    useHarbor(22);
    const { items } = await run([harborName(1, ".Red.Tide.Rising")], "watch");
    expect(states(items())).toEqual(["needs_review"]);
    expect(said(items()[0]!)).toContain("title of another episode");
  });

  it.each([[[1, 2, 3, 4, 6]], [[1, 3, 5, 7, 9]]])(
    "mit Lücken in den Nummern %j gibt es kein Nummerieren, und der Grund sagt es",
    async (numbers) => {
      useHarbor(44, 22, 10);
      const { job, items } = await run(numbers.map((n) => harborName(n)));
      expect(said(items()[0]!)).toContain("gaps");
      await expect(jobs.numberInOrder(job.id, items()[0]!.id)).rejects.toThrow();
    },
  );

  it("ein Laufwerk, das nicht antwortet, wird in Ruhe gelassen, und nichts gilt deshalb als sicher", async () => {
    useHarbor(44, 22, 200);
    let probed = 0;
    let time = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
    // ffprobe gives up after half a minute
    const hangs = async () => {
      probed++;
      time += 30_000;
      return undefined;
    };
    jobs = new JobService({ db, bus: new EventBus(), provider: () => harbor, log, probe: hangs, notifyInbox: async () => {} });
    const { items } = await run(harborUpTo(20), "watch");
    clock.mockRestore();
    expect(probed).toBeLessThan(10);
    expect(states(items())).toEqual(["needs_review"]);
    expect(said(items()[0]!)).toContain("could not be read");
  });

  it("liest eine unlesbare Datei nicht bei jeder kleinen Änderung wieder, erst auf Wunsch oder nach ein paar Minuten", async () => {
    useHarbor(44);
    minutes = () => undefined;
    const { job } = await run(harborUpTo(5));
    const first = probe.mock.calls.length;
    await jobs.recompute(job.id, { preset: "plex" });
    expect(probe).toHaveBeenCalledTimes(first);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
    await jobs.recompute(job.id, { preset: "kodi" });
    clock.mockRestore();
    expect(probe.mock.calls.length).toBeGreaterThan(first);
  });

  it("drei nicht lesbare Dateien einer Staffel machen eine andere nicht sicher", async () => {
    useHarbor(44);
    const list = [1, 2].flatMap((season) =>
      Array.from({ length: 26 }, (_, i) => ({ season, episode: i + 1, title: `Tale ${i}`, runtime })),
    );
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => ({ ...harbor, episodes: async () => list }) as unknown as MetadataProvider,
      log,
      probe: async (file) => (file.includes("S01E") ? undefined : { audio: [], duration: 44 * 60 }),
      notifyInbox: async () => {},
    });
    const names = [...harborUpTo(3), ...harborUpTo(13).map((n) => n.replace("S01", "S02"))];
    const { items } = await run(names, "watch");
    expect(states(items().filter((i) => i.sourcePath.includes("S02E")))).toEqual(["needs_review"]);
  });

  it("die Folgen 14 bis 26 werden nicht ab 1 nummeriert", async () => {
    useHarbor(44);
    const { job, items } = await run(Array.from({ length: 13 }, (_, i) => harborName(i + 14)));
    await expect(jobs.numberInOrder(job.id, items()[0]!.id)).rejects.toThrow();
  });

  it("ein Vorschlag zum Nummerieren steht auch in der Vorschauliste an der Gruppe", async () => {
    useHarbor(44);
    const { job, items } = await run(harborUpTo(13));
    await jobs.numberInOrder(job.id, items()[0]!.id);
    const [group] = buildRows(items());
    expect(group).toMatchObject({ kind: "group", doubt: { reason: expect.stringContaining("jobs_doubt_numbered") } });
  });
});

describe("Mediathek", () => {
  /** A show of 22 minutes episodes with one file per number, each as long as said. */
  function shelf(lengths: number[]) {
    const library = new LibraryService({ db, jobs, bus: new EventBus(), log, provider: () => undefined } as never);
    const entry = { provider: "tmdb" as const, externalId: "7", kind: "series" as const, title: "Harbor Lights", rootFolder: tmp };
    const { id } = upsertLibraryTitle(db, entry);
    syncLibraryEpisodes(
      db,
      id,
      Array.from({ length: 12 }, (_, i) => ({ season: 1, episode: i + 1, runtime: 22 })),
    );
    lengths.forEach((m, i) => {
      const file = upsertLibraryFile(db, { titleId: id, path: `/m/${i + 1}.mkv`, size: 100, season: 1, episode: i + 1 });
      setFileMedia(db, file, { size: 100, mtime: 1, audio: [], subtitles: [], duration: m * 60 }, []);
    });
    return { library, id };
  }

  it("behält abgelegte Dateien mit Zweifel und weist an der Staffel darauf hin", async () => {
    minutes = () => 100;
    const dir = path.join(tmp, "lib", "Severance (2022)", "Season 02");
    await fs.mkdir(dir, { recursive: true });
    for (const n of episodes(3)) await fs.writeFile(path.join(dir, n), n);
    const job = await startCheck({ db, jobs } as unknown as Runtime, path.join(tmp, "lib"));
    await jobs.idle();
    const library = new LibraryService({ db, jobs, bus: new EventBus(), log, provider: () => new DemoProvider() } as never);
    await library.syncFromCheckJob(job.id);
    const files = listLibraryFiles(db);
    expect(files).toHaveLength(3);
    // No doubtful name is offered as the right one
    expect(files.map((f) => f.wrongTarget)).toEqual([null, null, null]);
    // What the inspector reads in the background
    db.$client.run(`UPDATE library_files SET media_json = '{"size":1,"mtime":1,"audio":[],"subtitles":[],"duration":6000}'`);
    const [title] = library.listOverview();
    expect(library.getTitleDetail(title!.id)!.doubtful).toEqual([{ season: 2, files: 3, long: 3, times: 2, parts: 0 }]);
  });

  it("neben vielen Doppelfolgen sind die richtigen Dateien nicht beschädigt", () => {
    const { library, id } = shelf([44, 44, 44, 44, 44, 44, 22, 22]);
    expect(library.getTitleDetail(id)!.tooShort).toEqual({});
  });

  it("eine Doppelfolge auf derselben Nummer steht nicht vor der richtigen Datei und ersetzt sie nicht", async () => {
    const { library, id } = shelf([44, 22, 22, 22, 22]);
    const second = upsertLibraryFile(db, { titleId: id, path: "/m/1b.mkv", size: 10, season: 1, episode: 1 });
    setFileMedia(db, second, { size: 10, mtime: 1, audio: [], subtitles: [], duration: 22 * 60 }, []);
    const detail = library.getTitleDetail(id)!;
    const { files, isBest } = bestFirst(detail.seasons[0]!.episodes[0]!.files, "de", detail.tooShort, detail.long);
    expect(files.map((f) => f.path)).toEqual(["/m/1b.mkv", "/m/1.mkv"]);
    expect(files.some(isBest)).toBe(false);
    // Nothing is offered for deletion because of a doubt, neither the right one nor the double one
    expect(detail.duplicateCount).toBe(0);
    expect(library.listOverview()[0]!.duplicateCount).toBe(0);
  });

  it("bietet neben einer Doppelfolge nicht an, die richtige Datei wegzuräumen, auf der Seite wie auf dem Server", () => {
    const { library, id } = shelf([44, 22, 22, 22, 22]);
    const second = upsertLibraryFile(db, { titleId: id, path: "/m/1b.mkv", size: 10, season: 1, episode: 1 });
    setFileMedia(db, second, { size: 10, mtime: 1, audio: [], subtitles: [], duration: 22 * 60 }, []);
    const detail = library.getTitleDetail(id)!;
    const files = detail.seasons[0]!.episodes[0]!.files;
    const no = () => {};
    const actions = {
      root: "/m",
      all: detail.files,
      language: "de",
      filtered: {},
      tooShort: detail.tooShort,
      long: detail.long,
      probes: {},
      toggleProbe: no,
      play: no,
      external: no,
      archive: no,
      archiving: false,
      sidecars: () => null,
    };
    expect(renderToStaticMarkup(createElement(LibraryFiles, { files, label: "A", actions }))).not.toMatch(/Backup &amp; remove/);
    for (const f of detail.files) expect(isSpareCopy(db, id, f, detail.files)).toBe(false);
  });

  it("räumt auf dem Server keine Datei wegen eines Zweifels weg", async () => {
    const { library, id } = shelf([]);
    const dir = path.join(tmp, "lib", "Harbor Lights");
    await fs.mkdir(dir, { recursive: true });
    const onShelf = (name: string, episode: number, minutesRun: number) => {
      const file = upsertLibraryFile(db, { titleId: id, path: path.join(dir, name), size: 1, season: 1, episode });
      setFileMedia(db, file, { size: 1, mtime: 1, audio: [], subtitles: [], duration: minutesRun * 60 }, []);
      return fs.writeFile(file.path, "x").then(() => file);
    };
    const double = await onShelf("double.mkv", 1, 44);
    const right = await onShelf("right.mkv", 1, 22);
    for (const e of [2, 3, 4, 5]) await onShelf(`${e}.mkv`, e, 22);
    const rt = { db, jobs, log, bus: new EventBus() } as unknown as Runtime;
    for (const file of [right, double]) await expect(archiveDuplicate(rt, id, file.id)).rejects.toThrow("last remaining copy");
    expect((await fs.readdir(dir)).sort()).toContain("right.mkv");
    expect(library.getTitleDetail(id)!.files).toHaveLength(6);
  });

  it("findet die zu großzügigen Zeiten der Quelle, sobald die Staffel beisammen ist", () => {
    const { library, id } = shelf([30, 30, 30, 30, 30, 30]);
    // 30 Minuten für Dateien, die jede zwei der zwölf Folgen zu 22 halten
    expect(library.getTitleDetail(id)!.doubtful).toEqual([{ season: 1, files: 6, long: 6, times: 2, parts: 0 }]);
  });

  it("eine Prüfung der Mediathek liest nicht noch einmal, was schon gelesen ist", async () => {
    minutes = () => 50;
    const dir = path.join(tmp, "lib", "Severance (2022)", "Season 02");
    await fs.mkdir(dir, { recursive: true });
    for (const n of episodes(3)) await fs.writeFile(path.join(dir, n), n);
    const check = async () => {
      const job = await startCheck({ db, jobs } as unknown as Runtime, path.join(tmp, "lib"));
      await jobs.idle();
      return job;
    };
    const library = new LibraryService({ db, jobs, bus: new EventBus(), log, provider: () => new DemoProvider() } as never);
    await library.syncFromCheckJob((await check()).id);
    db.$client.run(
      `UPDATE library_files SET media_json = json_object('size', size, 'mtime', 1, 'duration', 3000, 'audio', json('[]'), 'subtitles', json('[]'))`,
    );
    probe.mockClear();
    await check();
    // The size and the time stamp the library noted are not those of the file: read again
    expect(probe).toHaveBeenCalled();
    db.$client.run(`UPDATE library_files SET media_json = json_set(media_json, '$.mtime', 0)`);
    for (const f of listLibraryFiles(db)) {
      const { mtimeMs } = await fs.stat(f.path);
      db.$client.run(`UPDATE library_files SET media_json = json_set(media_json, '$.mtime', ${Math.round(mtimeMs)}) WHERE id = ${f.id}`);
    }
    probe.mockClear();
    await check();
    expect(probe).not.toHaveBeenCalled();
  });
});
