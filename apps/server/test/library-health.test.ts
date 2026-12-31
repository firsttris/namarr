import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { MEDIA_VERSION, type MediaInfo, type MetadataProvider, type ProbeVerdict } from "@namarr/core";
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

  describe("Dateien, die vor den Angaben zu Bild und Ton gelesen wurden", () => {
    /** A file on disk with the row an earlier version left: same size and time, no version. */
    async function old(media: Partial<MediaInfo> = {}) {
      const { id } = movie("1", "Film");
      const at = path.join(tmp, "Film.mkv");
      await fs.writeFile(at, "x");
      const file = upsertLibraryFile(db, { titleId: id, path: at, size: 1 });
      const audio = [{ codec: "ac3", language: "en" }];
      const before = { size: 1, mtime: Math.round((await fs.stat(at)).mtimeMs), videoCodec: "H.264", audio, subtitles: [], ...media };
      setFileMedia(db, file, before, []);
      return { before, media: () => listLibraryFiles(db, id)[0]!.media };
    }

    it("werden einmal neu gelesen, danach nicht mehr", async () => {
      const file = await old();
      await inspector().run();
      await inspector().run();
      expect(probed).toEqual(["Film.mkv"]);
      expect(file.media()).toMatchObject({ version: MEDIA_VERSION, audio: [{ codec: "aac", language: "de" }] });
    });

    it.each([
      ["nicht lesbar", { unreadable: true } as const],
      ["ohne Bild", { info: { audio: [] } }],
    ])("behalten, was sie hatten, wenn ffprobe kein Video findet, und werden nicht wieder versucht: %s", async (_, answer) => {
      const file = await old();
      await inspector({ answer }).run();
      await inspector({ answer }).run();
      expect(probed).toEqual(["Film.mkv"]);
      expect(file.media()).toEqual({ ...file.before, version: MEDIA_VERSION });
    });

    it("werden ohne Antwort beim nächsten Mal wieder versucht, je Lauf aber nur einmal", async () => {
      const file = await old();
      const silent = inspector({ answer: undefined });
      // Asked again while the run is on: the same run takes it
      await Promise.all([silent.run(), silent.run()]);
      expect(probed).toEqual(["Film.mkv"]);
      expect(file.media()).toEqual(file.before);
      await silent.run();
      expect(probed).toEqual(["Film.mkv", "Film.mkv"]);
      await inspector().run();
      expect(file.media()?.version).toBe(MEDIA_VERSION);
    });

    it("lassen noch nie gelesene Dateien vor, auch die, die während des Laufs dazukommen", async () => {
      const { id } = movie("1", "Film");
      const add = async (name: string, media?: Partial<MediaInfo>) => {
        const at = path.join(tmp, name);
        await fs.writeFile(at, "x");
        const file = upsertLibraryFile(db, { titleId: id, path: at, size: 1 });
        const mtime = Math.round((await fs.stat(at)).mtimeMs);
        if (media) setFileMedia(db, file, { size: 1, mtime, videoCodec: "H.264", audio: [], subtitles: [], ...media }, []);
      };
      for (const n of [1, 2, 3, 4, 5]) await add(`alt${n}.mkv`, {});
      await add("neu.mkv");
      const unread: Record<string, number> = {};
      let later: Promise<void> | undefined;
      // ffprobe takes far longer than looking at a file: an old one answers only once the unread one is stored. Both
      // readers held at old ones while the awaited files are unread means that those were passed over: go on, and fail below
      const read = (name: string) => listLibraryFiles(db, id).some((f) => f.path.endsWith(name) && f.media);
      const held: string[] = [];
      let passedOver = false;
      const answerAfter = async (name: string) => {
        held.push(name);
        while (!read(name) && !passedOver) {
          passedOver = held.length === 2 && !held.some(read);
          await new Promise((r) => setImmediate(r));
        }
        held.splice(held.indexOf(name), 1);
      };
      const running: LibraryInspector = new LibraryInspector({
        db,
        bus: new EventBus(),
        provider: () => undefined,
        probe: async (f) => {
          const name = path.basename(f);
          probed.push(name);
          unread[name] = running.state.unread;
          if (name === "alt1.mkv") {
            await answerAfter("neu.mkv");
            await add("spaeter.mkv");
            later = running.run([id]);
          } else if (name.startsWith("alt")) await answerAfter("spaeter.mkv");
          return verdict(["ger"]);
        },
        hasProbe: async () => true,
        log,
      });
      await running.run();
      await later;
      // Two are read at a time
      expect(probed.slice(0, 2)).toContain("neu.mkv");
      for (const old of ["alt4.mkv", "alt5.mkv"]) expect(probed.indexOf("spaeter.mkv")).toBeLessThan(probed.indexOf(old));
      expect(probed.toSorted()).toEqual(["alt1.mkv", "alt2.mkv", "alt3.mkv", "alt4.mkv", "alt5.mkv", "neu.mkv", "spaeter.mkv"]);
      expect([unread["neu.mkv"]! > 0, unread["spaeter.mkv"]! > 0, unread["alt5.mkv"]]).toEqual([true, true, 0]);
    });

    it("liest Neuzugänge einmal, mit ihren Untertiteln, auch wenn während des Laufs mehrmals gefragt wird", async () => {
      const { id } = movie("1", "Film");
      const add = async (name: string, media?: Partial<MediaInfo>) => {
        const at = path.join(tmp, name);
        await fs.writeFile(at, "x");
        const file = upsertLibraryFile(db, { titleId: id, path: at, size: 1 });
        if (media) setFileMedia(db, file, { size: 1, mtime: 0, videoCodec: "H.264", audio: [], subtitles: [], ...media }, []);
      };
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await add(`alt${n}.mkv`, {});
      // Never read and not there
      upsertLibraryFile(db, { titleId: id, path: path.join(tmp, "weg.mkv"), size: 1 });
      const totals = new Set<number>();
      const running: LibraryInspector = new LibraryInspector({
        db,
        bus: new EventBus(),
        provider: () => undefined,
        probe: async (f) => {
          const name = path.basename(f);
          probed.push(name);
          await new Promise((r) => setTimeout(r, 5));
          if (name === "alt1.mkv") {
            for (const n of [1, 2, 3, 4, 5, 6]) await add(`neu${n}.mkv`);
            await fs.writeFile(path.join(tmp, "neu1.de.srt"), "1");
            void running.run([id]);
          }
          if (name === "neu1.mkv") void running.run([id]);
          totals.add(running.state.total);
          return verdict(["ger"]);
        },
        hasProbe: async () => true,
        log,
      });
      await running.run();
      expect(probed.filter((n) => n.startsWith("neu")).toSorted()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `neu${n}.mkv`));
      expect(Math.max(...totals)).toBe(15);
      expect(listLibraryFiles(db, id).find((f) => f.path.endsWith("neu1.mkv"))!.sidecars).toEqual(["de"]);
    });

    it("warten, solange die Datei nicht da ist", async () => {
      const file = await old();
      await fs.rm(path.join(tmp, "Film.mkv"));
      await inspector().run();
      expect(file.media()).toEqual(file.before);
    });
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
