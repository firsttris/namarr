import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaInfo, MetadataProvider, ProbeVerdict } from "@namarr/core";
import {
  type Db,
  getLibraryTitle,
  type LibraryFileRow,
  listLibraryFiles,
  openDatabase,
  setCollectionIgnored,
  setFileMedia,
  setSettings,
  setTitleIgnored,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { affected, fileMatches, HEALTH_FILTERS, languageName } from "../src/lib/library-health.ts";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { LibraryInspector } from "../src/server/library-health.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };
let tmp: string;
let db: Db;
let library: LibraryService;
let probed: string[];

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-health-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "m", kind: "movies" }] });
  probed = [];
  library = new LibraryService({ db, bus: new EventBus(), jobs: { create: async () => Promise.reject() }, provider: () => undefined, log });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const verdict = (audio: string[]): ProbeVerdict => ({
  info: { videoCodec: "H.264", audio: audio.map((language) => ({ codec: "aac", language })), duration: 60 },
});
const inspector = (more: { provider?: MetadataProvider; available?: boolean; answer?: ProbeVerdict } = {}) =>
  new LibraryInspector({
    db,
    bus: new EventBus(),
    provider: () => more.provider,
    probe: async (f) => {
      probed.push(path.basename(f));
      return "answer" in more ? more.answer : verdict(["ger"]);
    },
    hasProbe: async () => more.available ?? true,
    log,
  });

const movie = (externalId: string, title: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "movie", title, rootFolder: tmp });
const series = () => upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Serie", rootFolder: tmp });

/** A file that is only in the database, with what was found in it. */
function known(titleId: number, media: Partial<MediaInfo>, more: Partial<LibraryFileRow> = {}) {
  const file = upsertLibraryFile(db, { titleId, path: `/m/${Math.random()}.mkv`, size: 100, ...more });
  setFileMedia(db, file, { size: 100, mtime: 1, audio: [], subtitles: [], ...media }, more.sidecars ?? []);
  return file;
}
const health = (id: number) => library.listOverview().find((t) => t.id === id)!.health;

describe("Zustand der Dateien", () => {
  it("findet Dateien ohne die gewünschte Tonspur, eine Spur ohne Angabe zählt nicht als fehlend", () => {
    const { id } = series();
    known(id, { audio: [{ codec: "aac", language: "en" }] });
    known(id, { audio: [{ codec: "aac", language: "en" }, { codec: "aac" }] });
    known(id, {
      audio: [
        { codec: "aac", language: "de" },
        { codec: "aac", language: "en" },
      ],
    });
    expect(affected(health(id), "audio", "de")).toBe(1);
    expect(affected(health(id), "audio", "fr")).toBe(2);
    expect(affected(health(id), "untagged", "de")).toBe(1);
  });

  it("zählt Untertitel in der Datei und daneben, erzwungene nicht", () => {
    const { id } = movie("1", "Film");
    known(id, { subtitles: [{ language: "de", forced: true }] });
    known(id, { subtitles: [{ language: "de", forced: false }] });
    known(id, {}, { sidecars: ["de"] });
    expect(affected(health(id), "subtitles", "de")).toBe(1);
  });

  it("hält einen Film für zu kurz, wenn viel zur Laufzeit der Quelle fehlt, einen Teil davon nicht", () => {
    const { id } = movie("1", "Film");
    db.$client.exec(`UPDATE library_titles SET runtime = 120 WHERE id = ${id}`);
    const short = known(id, { duration: 12 * 60 });
    known(id, { duration: 100 * 60 });
    known(id, { duration: 60 * 60 }, { part: 1 });
    expect(health(id).damaged).toBe(1);
    expect(library.getTitleDetail(id)!.tooShort).toEqual({ [short.id]: 7200 });
  });

  it("vergleicht Folgen mit dem Rest ihrer Staffel, Doppelfolgen nach ihrer Zahl", () => {
    const { id } = series();
    for (const episode of [1, 2, 3]) known(id, { duration: 2700 }, { season: 1, episode });
    known(id, { duration: 5400 }, { season: 1, episode: 4, episodeEnd: 5 });
    expect(health(id).damaged).toBe(0);
    known(id, { duration: 2700 }, { season: 1, episode: 6, episodeEnd: 7 });
    expect(health(id).damaged).toBe(1);
  });

  it("rechnet aus, was die kleineren Kopien belegen", () => {
    const { id } = movie("1", "Film");
    known(id, { resolution: "2160p" }, { size: 5000 });
    known(id, { resolution: "720p" }, { size: 700 });
    expect(health(id)).toMatchObject({ bytes: 5700, duplicateBytes: 700 });
    expect(affected(health(id), "lowres", "de")).toBe(1);
  });

  it("markiert auf der Titelseite genau die Dateien, die der Filter der Übersicht zählt", () => {
    const { id } = series();
    known(id, { resolution: "720p", audio: [{ codec: "aac", language: "en" }] });
    known(id, { audio: [{ codec: "aac" }], subtitles: [{ language: "de", forced: false }] });
    known(id, { audio: [{ codec: "aac", language: "de" }], subtitles: [{ language: "de", forced: true }] }, { sidecars: ["en"] });
    known(id, { problem: "truncated" });
    known(id, { problem: "unreadable" });
    const files = listLibraryFiles(db, id);
    for (const filter of HEALTH_FILTERS)
      for (const language of ["de", "en", "fr"])
        expect([filter, language, files.filter((f) => fileMatches(f, filter, language, false)).length]).toEqual([
          filter,
          language,
          affected(health(id), filter, language),
        ]);
  });

  it("nennt Sprachen beim Namen, Unbekanntes beim Kürzel", () => {
    expect(languageName("de", "de")).toBe("Deutsch");
    expect(languageName("??", "de")).toBe("??");
  });
});

describe("Untersuchen im Hintergrund", () => {
  const onDisk = async (titleId: number, name: string) => {
    await fs.writeFile(path.join(tmp, name), name);
    return upsertLibraryFile(db, { titleId, path: path.join(tmp, name), size: name.length });
  };
  const mediaOf = (titleId: number) => listLibraryFiles(db, titleId).map((f) => f.media?.audio[0]?.language);

  it("liest jede Datei einmal und erst nach einer Änderung wieder", async () => {
    const { id } = movie("1", "Film");
    const { path: file } = await onDisk(id, "Film.mkv");
    const it = inspector();
    await it.run();
    await it.run();
    expect(probed).toEqual(["Film.mkv"]);
    expect(mediaOf(id)).toEqual(["de"]);
    await fs.appendFile(file, "neu");
    await it.run();
    expect(probed).toHaveLength(2);
  });

  it("bemerkt einen neuen Untertitel daneben, ohne das Video neu zu lesen", async () => {
    const { id } = movie("1", "Film");
    await onDisk(id, "Film.mkv");
    const it = inspector();
    await it.run();
    await fs.writeFile(path.join(tmp, "Film.de.srt"), "1");
    await it.run([id]);
    expect(probed).toHaveLength(1);
    expect(affected(health(id), "subtitles", "de")).toBe(0);
  });

  it("behält das letzte Ergebnis, wenn das Laufwerk fehlt oder ffprobe nicht antwortet", async () => {
    const { id } = movie("1", "Film");
    const { path: file } = await onDisk(id, "Film.mkv");
    await inspector().run();
    await fs.appendFile(file, "x");
    await inspector({ answer: undefined }).run();
    await fs.rm(file);
    await inspector().run();
    expect(mediaOf(id)).toEqual(["de"]);
  });

  it("liest nichts außerhalb der eingerichteten Ordner, auch nicht über eine Verknüpfung", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-outside-"));
    const { id } = movie("1", "Film");
    await fs.writeFile(path.join(outside, "privat.mkv"), "x");
    await fs.symlink(path.join(outside, "privat.mkv"), path.join(tmp, "Film.mkv"));
    upsertLibraryFile(db, { titleId: id, path: path.join(tmp, "Film.mkv"), size: 1 });
    upsertLibraryFile(db, { titleId: id, path: path.join(outside, "privat.mkv"), size: 1 });
    await inspector().run();
    await fs.rm(outside, { recursive: true });
    expect(probed).toEqual([]);
  });

  it("sagt, dass ffprobe fehlt, statt alles für defekt zu halten", async () => {
    const { id } = movie("1", "Film");
    await onDisk(id, "Film.mkv");
    const without = inspector({ available: false });
    await without.run();
    expect(without.state).toMatchObject({ available: false, running: false });
    expect(health(id)).toMatchObject({ inspected: 0, damaged: 0 });
  });

  it("nimmt Titel mit, die während eines Laufs dazukommen", async () => {
    const [a, b] = [movie("1", "A"), movie("2", "B")];
    await onDisk(a.id, "A.mkv");
    await onDisk(b.id, "B.mkv");
    const it = inspector();
    await Promise.all([it.run([a.id]), it.run([b.id])]);
    expect(probed.sort()).toEqual(["A.mkv", "B.mkv"]);
  });
});

describe("Filmreihen", () => {
  it("zeigt, welche Filme fehlen; angekündigte und ignorierte zählen nicht", async () => {
    const dune = movie("438631", "Dune");
    const matrix = movie("603", "The Matrix");
    movie("387", "Das Boot");
    await inspector({ provider: new DemoProvider() }).run();
    const list = library.listFilmSeries(new Date("2026-12-27"));
    expect(list.map((s) => [s.name, s.films.length, s.missing])).toEqual([
      ["Dune Filmreihe", 2, 1],
      ["Matrix Filmreihe", 3, 2],
    ]);
    expect(list[0]!.films).toMatchObject([
      { title: "Dune", titleId: dune.id },
      { title: "Dune: Part Two", titleId: undefined },
    ]);
    setCollectionIgnored(db, "726871", true);
    setTitleIgnored(db, matrix.id, true);
    expect(library.listFilmSeries().map((s) => [s.id, s.ignored])).toEqual([["726871", true]]);
  });

  it("fragt die Quelle nicht bei jedem Lauf und bleibt ignoriert", async () => {
    movie("438631", "Dune");
    let asked = 0;
    const demo = new DemoProvider();
    const provider = Object.assign(Object.create(demo) as DemoProvider, {
      details: (...a: Parameters<DemoProvider["details"]>) => {
        asked++;
        return demo.details(...a);
      },
    });
    const it = inspector({ provider });
    await it.run();
    setCollectionIgnored(db, "726871", true);
    await it.run();
    expect(asked).toBe(1);
    expect(library.listFilmSeries()[0]!.ignored).toBe(true);
  });

  it("merkt sich die IMDb-ID eines Films, ohne die sich keine andere Version suchen lässt", async () => {
    const own = movie("603", "The Matrix");
    await inspector({ provider: new DemoProvider() }).run();
    expect(getLibraryTitle(db, own.id)!.imdbId).toBe("tt0133093");
  });

  it("ein Titel, den die Quelle nicht kennt, hält die anderen nicht auf und wird später wieder gefragt", async () => {
    const unknown = movie("999", "Unbekannt");
    movie("603", "The Matrix");
    await inspector({ provider: new DemoProvider() }).run();
    expect(library.listFilmSeries()).toHaveLength(1);
    expect(getLibraryTitle(db, unknown.id)!.detailsRefreshedAt).toBeNull();
  });
});
