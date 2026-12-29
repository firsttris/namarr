import { MEDIA_VERSION, type MetadataProvider } from "@namarr/core";
import {
  type Db,
  getLibraryTitle,
  openDatabase,
  replaceImdbRatings,
  setFileMedia,
  setFilmInfo,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
import { FilmInfo } from "../src/server/film-info.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };
let db: Db;
let library: LibraryService;
beforeEach(() => {
  db = openDatabase(":memory:");
  library = new LibraryService({ db, bus: new EventBus(), jobs: { create: async () => Promise.reject() }, provider: () => undefined, log });
});

const title = (externalId: string, kind: "movie" | "series", name = externalId, imdbId?: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind, title: name, imdbId, rootFolder: "/m" });

const file = (titleId: number, path: string, mtime?: number) => {
  const row = upsertLibraryFile(db, { titleId, path, size: 1 });
  if (mtime !== undefined) setFileMedia(db, row, { version: MEDIA_VERSION, size: 1, mtime, audio: [], subtitles: [] }, []);
};

const of = (id: number) => library.listOverview().find((t) => t.id === id)!;

describe("Übersicht der Mediathek", () => {
  it("nennt Genres, soweit bekannt, und die IMDb-Bewertung, soweit geladen", () => {
    const rated = title("1", "movie", "A", "tt1");
    const plain = title("2", "series");
    setFilmInfo(db, rated, { genres: ["Krimi"] });
    replaceImdbRatings(db, [{ imdbId: "tt1", rating: 7.4, votes: 100 }]);
    expect(of(rated.id)).toMatchObject({ genres: ["Krimi"], rating: 7.4 });
    expect(of(plain.id).genres).toBeUndefined();
    expect(of(plain.id).rating).toBeUndefined();
  });

  it("nimmt als Zugang das Datum der ältesten bekannten Datei", () => {
    const two = title("1", "series");
    file(two.id, "/m/a.mkv", 3000);
    file(two.id, "/m/b.mkv", 1000);
    const unread = title("2", "movie");
    file(unread.id, "/m/c.mkv");
    expect(of(two.id).added).toBe(1000);
    expect(of(unread.id).added).toBeUndefined();
  });
});

describe("Genres von Serien", () => {
  const demo = new DemoProvider();
  /** Which titles were asked for, in order. */
  const asked: string[] = [];
  const provider = () =>
    ({
      details: async (kind: "movie" | "series", id: string) => {
        asked.push(`${kind}:${id}`);
        return demo.details(kind, id, { full: true });
      },
    }) as unknown as MetadataProvider;
  const info = () => new FilmInfo({ db, provider, log, pause: async () => {} });
  beforeEach(() => {
    asked.length = 0;
  });

  it("werden im Hintergrund nachgetragen, eine Serie nach der anderen und nur einmal", async () => {
    const series = title("95396", "series");
    title("438631", "movie");
    await info().fillSeries();
    expect(asked).toEqual(["series:95396"]);
    expect(getLibraryTitle(db, series.id)!.genres).toEqual(["Drama", "Mystery", "Sci-Fi & Fantasy"]);
    await info().fillSeries();
    expect(asked).toHaveLength(1);
  });

  it("fragt AniDB nicht: es nennt keine Genres und sperrt, wer viel fragt", async () => {
    upsertLibraryTitle(db, { provider: "anidb", externalId: "1", kind: "series", title: "x", rootFolder: "/m" });
    await info().fillSeries();
    expect(asked).toEqual([]);
  });

  it("warten, wenn die Quelle nicht antwortet", async () => {
    for (const id of ["1", "2", "3", "4"]) title(id, "series");
    let calls = 0;
    await new FilmInfo({
      db,
      log,
      pause: async () => {},
      provider: () =>
        ({
          details: async () => {
            calls++;
            throw new Error("offline");
          },
        }) as unknown as MetadataProvider,
    }).fillSeries();
    expect(calls).toBe(3);
  });
});
