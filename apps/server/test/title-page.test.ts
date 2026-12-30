import {
  type Db,
  listLibraryFiles,
  openDatabase,
  setFileMedia,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it } from "vitest";
import { LibrarySeasons } from "../src/components/LibrarySeasons.tsx";
import { bestFirst, isSpare } from "../src/lib/library-copies.ts";
import { affected, type Filtered, fileMatches } from "../src/lib/library-health.ts";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

let db: Db, library: LibraryService, id: number;
beforeEach(() => {
  db = openDatabase(":memory:");
  library = new LibraryService({
    db,
    bus: new EventBus(),
    jobs: { create: async () => Promise.reject() },
    provider: () => undefined,
    log: { info() {}, warn() {}, error() {} },
  });
  id = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Serie", rootFolder: "/m" }).id;
});
const page = (view?: number | "issues", filtered: Filtered = {}) => {
  const d = library.getTitleDetail(id)!;
  const no = () => {};
  return renderToStaticMarkup(
    createElement(LibrarySeasons, {
      seasons: d.seasons,
      files: d.files,
      error: null,
      title: "Serie",
      view,
      onView: no,
      canSearch: false,
      onSearchSeason: no,
      onSearchEpisode: no,
      onIgnoreSeason: no,
      onIgnoreEpisode: no,
      ignoring: false,
      resultsAt: () => false,
      actions: {
        root: "/m",
        all: d.files,
        language: "de",
        filtered,
        tooShort: d.tooShort,
        probes: {},
        toggleProbe: no,
        play: no,
        external: no,
        archive: no,
        archiving: false,
        sidecars: () => null,
      },
    }),
  );
};
const summary = () => library.listOverview()[0]!;

it("bietet an, eine angekündigte Folge zu ignorieren", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Bald", airDate: "2099-01-01" }]);
  expect(page(1)).toMatch(/>Ignore</);
});
it("zählt zwei Teile einer Folge nicht als auffällig, wie die Übersicht", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  for (const part of [1, 2])
    upsertLibraryFile(db, { titleId: id, path: `/m/S01E01 - pt${part}.mkv`, size: 1, season: 1, episode: 1, part });
  expect(summary().duplicateCount).toBe(0);
  expect(page("issues")).not.toContain("Pilot");
});
it("behauptet nicht, alles sei in Ordnung, wenn ein Special beschädigt ist", () => {
  syncLibraryEpisodes(db, id, [{ season: 0, episode: 1, title: "Special", airDate: "2020-01-01" }]);
  const f = upsertLibraryFile(db, { titleId: id, path: "/m/S00E01.mkv", size: 1, season: 0, episode: 1 });
  setFileMedia(db, f, { size: 1, mtime: 1, audio: [], subtitles: [], problem: "truncated" }, []);
  expect(summary().health.damaged).toBe(1);
  expect(page()).not.toMatch(/No episode is missing|Keine Folge/);
});
it("öffnet mit den auffälligen Folgen, solange sie die Ausnahme sind", () => {
  const add = (n: number, file: boolean) => {
    if (file) upsertLibraryFile(db, { titleId: id, path: `/m/${n}.mkv`, size: 1, season: 1, episode: n });
    return { season: 1, episode: n, title: `Folge${n}.`, airDate: "2020-01-01" };
  };
  syncLibraryEpisodes(db, id, [add(1, false), add(2, true), add(3, true)]);
  expect(page()).toContain("Folge1.");
  expect(page()).not.toContain("Folge2.");
  // Most of it is missing: the season says more
  syncLibraryEpisodes(db, id, [add(1, false), add(2, true), add(3, false), add(4, false), add(5, false)]);
  db.$client.query("DELETE FROM library_files WHERE episode = 3").run();
  expect(page()).toContain("Folge2.");
});
it("nennt von zwei Dateien die ganze in der Sprache der Titel zuerst, dann die schärfere", () => {
  const add = (path: string, quality: string, language: string, problem?: "truncated") => {
    const f = upsertLibraryFile(db, { titleId: id, path, size: 1, season: 1, episode: 1, quality });
    setFileMedia(db, f, { size: 1, mtime: 1, audio: [{ codec: "aac", language }], subtitles: [], problem }, []);
  };
  add("/m/en.mkv", "2160p", "en");
  add("/m/kaputt.mkv", "2160p", "de", "truncated");
  add("/m/720.mkv", "720p", "de");
  add("/m/1080.mkv", "1080p", "de");
  const { files, isBest } = bestFirst(listLibraryFiles(db, id), "de", {});
  expect(files.map((f) => f.path)).toEqual(["/m/1080.mkv", "/m/720.mkv", "/m/en.mkv", "/m/kaputt.mkv"]);
  expect(files.filter(isBest).map((f) => f.path)).toEqual(["/m/1080.mkv"]);
});
it("abgeschnittene Datei mit bekanntem Bild zählt beim Untertitelfilter hier wie in der Übersicht", () => {
  const f = upsertLibraryFile(db, { titleId: id, path: "/m/a.mkv", size: 1, season: 1, episode: 1 });
  setFileMedia(db, f, { size: 1, mtime: 1, audio: [], subtitles: [], problem: "truncated", videoCodec: "H.264" }, []);
  const n = listLibraryFiles(db, id).filter((x) => fileMatches(x, "subtitles", "de", false)).length;
  expect([affected(summary().health, "subtitles", "de"), n]).toEqual([1, 1]);
});

/** The files of an episode or movie: which could go, and which is called the best one. */
const file = (path: string, quality: string, more: object = {}, media: object | null = {}) => {
  const f = upsertLibraryFile(db, { titleId: id, path, size: 1, season: 1, episode: 1, quality, ...more });
  if (media)
    setFileMedia(db, f, { size: 1, mtime: 1, audio: [{ codec: "aac", language: "de" }], subtitles: [], resolution: quality, ...media }, []);
};
const verdict = () => {
  const files = listLibraryFiles(db, id);
  const { isBest } = bestFirst(files, "de", {});
  return { spare: files.filter((f) => isSpare(f, files)).map((f) => f.path), best: files.filter(isBest).map((f) => f.path) };
};
it("eine Doppelfolge ist nicht übrig, wenn nur eine ihrer Folgen noch einmal da ist", () => {
  file("/m/doppelt.mkv", "720p", { episodeEnd: 2 });
  file("/m/einzeln.mkv", "1080p");
  expect(verdict()).toEqual({ spare: ["/m/einzeln.mkv"], best: [] });
  file("/m/zwei.mkv", "1080p", { episode: 2 });
  expect(verdict().spare).toContain("/m/doppelt.mkv");
});
it("eine andere Fassung ist weder übrig noch die beste Version", () => {
  file("/m/a.mkv", "720p");
  file("/m/b.mkv", "1080p");
  file("/m/lang.mkv", "2160p", { edition: "extended" });
  expect(verdict()).toEqual({ spare: ["/m/a.mkv", "/m/b.mkv"], best: ["/m/b.mkv"] });
});
it("Extras eines Films sind keine Kopie, und der Film steht vor ihnen", () => {
  file("/m/F/Making of-featurette.mkv", "2160p", { season: null, episode: null });
  file("/m/F/Featurettes/Making of.mkv", "2160p", { season: null, episode: null });
  file("/m/F/F.mkv", "1080p", { season: null, episode: null });
  expect(verdict()).toEqual({ spare: [], best: [] });
  expect(bestFirst(listLibraryFiles(db, id), "de", {}).files[0]!.path).toBe("/m/F/F.mkv");
});
it.each([
  ["eine ist noch nicht untersucht", {}, null],
  ["die schärfere nennt keine Sprache", {}, { audio: [{ codec: "aac" }] }],
  ["beide sind beschädigt", { problem: "truncated" }, { problem: "truncated" }],
])("nennt keine Version die beste, wenn das nicht sicher ist: %s", (_, first, second) => {
  file("/m/a.mkv", "720p", {}, first);
  file("/m/b.mkv", "1080p", {}, second);
  expect(verdict().best).toEqual([]);
});
it("doppelte Specials zählen als auffällig und lassen sich aufräumen", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  file("/m/ok.mkv", "1080p");
  file("/m/s1.mkv", "1080p", { season: 0 });
  file("/m/s2.mkv", "720p", { season: 0 });
  const html = page(undefined, { filter: "duplicates" });
  expect(html).toMatch(/<details[^>]*open/);
  expect(html).not.toMatch(/No episode is missing/);
  expect(html).toMatch(/remove: s2\.mkv/);
});
it("verlangt bei zwei Teilen mit demselben neuen Namen nicht, einen zu entfernen", () => {
  syncLibraryEpisodes(db, id, [{ season: 0, episode: 1, title: "Special", airDate: "2020-01-01" }]);
  for (const part of [1, 2]) file(`/m/pt${part}.mkv`, "1080p", { season: 0, part, wrongTarget: "/m/S00E01.mkv" });
  expect(page()).toContain("the format does not tell them apart");
  expect(page()).not.toMatch(/remove one/);
});

it("eine Folge zwischen zwei anderen in einer Datei gilt nicht als mit dabei: S01E01E03", () => {
  file("/m/S01E01E03.mkv", "1080p", { episodeEnd: 3, episodes: ["1x1", "1x3"] });
  file("/m/S01E02.mkv", "1080p", { episode: 2 });
  expect(verdict().spare).toEqual([]);
  file("/m/S01E03.mkv", "1080p", { episode: 3 });
  expect(verdict().spare).toEqual(["/m/S01E03.mkv"]);
});
it("traut einer Datei von früher ohne Folgenliste nur die erste und die letzte Folge zu", () => {
  file("/m/S01E01E03.mkv", "1080p", { episodeEnd: 3 });
  file("/m/S01E02.mkv", "1080p", { episode: 2 });
  expect(verdict().spare).toEqual([]);
});
it("eine beschädigte Datei ersetzt keine ganze", () => {
  file("/m/ganz.mkv", "720p");
  file("/m/kaputt.mkv", "1080p", {}, { problem: "truncated" });
  expect(verdict()).toEqual({ spare: ["/m/kaputt.mkv"], best: ["/m/ganz.mkv"] });
});
it("eine Doppelfolge lässt sich entfernen, wenn es beide Folgen einzeln gibt", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  file("/m/doppelt.mkv", "480p", { season: 0, episodeEnd: 2, episodes: ["0x1", "0x2"] });
  file("/m/eins.mkv", "1080p", { season: 0 });
  file("/m/zwei.mkv", "1080p", { season: 0, episode: 2 });
  expect(page()).toContain("remove: doppelt.mkv");
});

it("zeigt die Specials, wenn die Adresse Staffel 0 nennt", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  upsertLibraryFile(db, { titleId: id, path: "/m/S01E01.mkv", size: 1, season: 1, episode: 1 });
  upsertLibraryFile(db, { titleId: id, path: "/m/S00E01.mkv", size: 1, season: 0, episode: 1 });
  expect(page(0)).toContain("<details open");
});

it("zeigt bei gewähltem Format nur dessen Folgen als Treffer, mit dem Format in der Zeile", () => {
  syncLibraryEpisodes(db, id, [
    { season: 1, episode: 1, title: "Fehlende", airDate: "2020-01-01" },
    { season: 1, episode: 2, title: "Gesuchte", airDate: "2020-01-01" },
  ]);
  const f = upsertLibraryFile(db, { titleId: id, path: "/m/S01E02.mkv", size: 1, season: 1, episode: 2 });
  setFileMedia(db, f, { size: 1, mtime: 1, audio: [], subtitles: [], videoCodec: "H.264" }, []);
  const html = page(undefined, { format: "H.264" });
  expect(html).toContain("Gesuchte");
  expect(html).not.toContain("Fehlende");
  expect(html).toMatch(/1 (match|Treffer)/);
  // First in the line of the episode
  expect(html).toContain("H.264, ");
});

// An episode as a row: still, number and title, one line of facts, and only what is wrong
const withFile = (episode: number, extra: object = {}) => {
  const id_ = upsertLibraryFile(db, { titleId: id, path: `/m/S01E0${episode}.mkv`, size: 2_147_483_648, season: 1, episode, ...extra });
  const audio = [
    { codec: "eac3", language: "de" },
    { codec: "eac3", language: "en" },
  ];
  setFileMedia(db, id_, { size: 2_147_483_648, mtime: 1, resolution: "1080p", audio, subtitles: [] }, []);
  return id_;
};

it("zeigt das Standbild nachladend in festem Format und spielt mit einem Klick darauf", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01", still: "https://img.example/1.jpg" }]);
  withFile(1);
  const html = page(1);
  expect(html).toMatch(/<button[^>]*aria-label="Play Pilot"[^>]*aspect-video/);
  expect(html).toMatch(/<img[^>]*src="https:\/\/img\.example\/1\.jpg"[^>]*loading="lazy"/);
});

it("hat ohne Standbild eine neutrale Kachel und für eine fehlende Folge nichts zum Abspielen", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  const html = page(1);
  expect(html).not.toContain("<img");
  expect(html).toContain("aspect-video");
  expect(html).not.toContain('aria-label="Play Pilot"');
});

it("nennt Folge, Titel, Qualität, Sprachen und Größe, und klappt die Datei über den Pfeil auf", () => {
  syncLibraryEpisodes(db, id, [{ season: 1, episode: 1, title: "Pilot", airDate: "2020-01-01" }]);
  withFile(1);
  const html = page(1);
  expect(html).toContain("Episode 1");
  expect(html).toContain("1080p, German and English, 2.0 GB");
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="File of S01E01 Pilot"/);
});

it("nennt rechts nur, was nicht stimmt", () => {
  syncLibraryEpisodes(
    db,
    id,
    [1, 2, 3].map((episode) => ({ season: 1, episode, title: `Teil ${episode}`, airDate: "2020-01-01" })),
  );
  withFile(1);
  withFile(2, { wrongTarget: "/m/Serie - S01E02.mkv" });
  const [fine, renamed, missing] = page(1).split("<li").slice(1);
  expect(fine).not.toMatch(/Wrong name|Missing/);
  expect(renamed).toContain("Wrong name");
  expect(missing).toContain("Missing");
  // With the date it aired, where the facts of a file would be
  expect(missing).toContain("Aired on Jan 1, 2020");
});
