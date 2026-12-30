import type { MetadataProvider } from "@namarr/core";
import {
  type Db,
  getLibraryTitle,
  getSettings,
  openDatabase,
  setFilmInfo,
  setSettings,
  setTitleArtwork,
  syncLibraryEpisodes,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { FilmInfo } from "~/server/film-info.server";

const film = (db: Db, externalId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "movie", title: externalId, rootFolder: "/films" });

describe("Genres nachladen", () => {
  it("ein Titel, der im Moment ankommt, in dem der Lauf endet, wird gleich danach nachgesehen", async () => {
    const db = openDatabase(":memory:");
    film(db, "first");
    const asked: string[] = [];
    let late: Promise<void> | undefined;
    const info: FilmInfo = new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_: string, id: string) => {
            asked.push(id);
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      // Called when the run has looked for the last time
      learned: () => {
        if (late) return;
        film(db, "second");
        late = info.fill();
      },
    });
    await info.fill();
    await late;
    expect(asked).toEqual(["first", "second"]);
  });
});

const series = (db: Db, externalId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "series", title: externalId, rootFolder: "/tv" });

/** A source that knows everything about everything, and notes what it was asked. */
function source(asked: string[]) {
  return () =>
    ({
      details: async (kind: string, id: string, opts: { language: string }) => {
        asked.push(`${kind} ${id} ${opts.language}`);
        return { details: { genres: ["Drama"], overview: "Plot", backdrop: `https://image/${id}.jpg` } };
      },
    }) as unknown as MetadataProvider;
}

describe("Hintergrundbilder und Folgenlisten nachladen", () => {
  it("füllt Filme und Serien, auch solche aus der Zeit davor, und fragt danach nicht wieder", async () => {
    const db = openDatabase(":memory:");
    const [a, b] = [film(db, "a"), series(db, "b")];
    // As an earlier version left it: genres noted, no background, no version
    setFilmInfo(db, a, { genres: ["Drama"], language: "de-DE" });
    db.$client.exec("UPDATE library_titles SET info_version = NULL");
    setSettings(db, { language: "de-DE" });
    const asked: string[] = [];
    const listed: number[] = [];
    const info = new FilmInfo({
      db,
      provider: source(asked),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        listed.push(id);
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillAll();
    expect(asked).toEqual(["movie a de-DE", "series b de-DE"]);
    expect(listed).toEqual([b.id]);
    expect([a, b].map((t) => getLibraryTitle(db, t.id)!.backdrop)).toEqual(["https://image/a.jpg", "https://image/b.jpg"]);
    expect(getLibraryTitle(db, b.id)).toMatchObject({ overview: "Plot", genres: ["Drama"] });
    await info.fillAll();
    expect([asked.length, listed.length]).toEqual([2, 1]);
    // Another language: genres, plot and the episodes' texts again
    setSettings(db, { language: "en-US" });
    await info.fillAll();
    expect([asked.length, listed.length]).toEqual([4, 2]);
  });

  it("lässt ein gewähltes Hintergrundbild stehen", async () => {
    const db = openDatabase(":memory:");
    const a = film(db, "a");
    setTitleArtwork(db, a.id, { backdrop: "https://image/chosen.jpg" });
    await new FilmInfo({ db, provider: source([]), log: { warn: () => {} } }).fill();
    expect(getLibraryTitle(db, a.id)!.backdrop).toBe("https://image/chosen.jpg");
  });

  it("eine Folgenliste, die nicht kommt, ist beim nächsten Mal wieder dran, ohne die Details neu zu fragen", async () => {
    const db = openDatabase(":memory:");
    const b = series(db, "b");
    const asked: string[] = [];
    let down = true;
    const info = new FilmInfo({
      db,
      provider: source(asked),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        if (down) throw new Error("down");
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    expect(getLibraryTitle(db, b.id)!.episodesVersion).toBeNull();
    down = false;
    await info.fillSeries();
    expect(getLibraryTitle(db, b.id)!.episodesVersion).toBe(1);
    expect(asked).toHaveLength(1);
  });

  it("Serien, die es bei der Quelle nicht mehr gibt, halten die anderen nicht auf und sind nicht jedes Mal wieder dran", async () => {
    const db = openDatabase(":memory:");
    for (const id of ["1-gone", "2-gone", "3-gone"]) series(db, id);
    const there = series(db, "4-there");
    const gone = (id: string) => id.endsWith("gone");
    const notFound = Object.assign(new Error("not found"), { status: 404 });
    const listed: string[] = [];
    const info = new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_kind: string, id: string) => {
            if (gone(id)) throw notFound;
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        const { externalId } = getLibraryTitle(db, id)!;
        listed.push(externalId);
        if (gone(externalId)) throw notFound;
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    expect(getLibraryTitle(db, there.id)!.genres).toEqual(["Drama"]);
    await info.fillSeries();
    expect(listed).toEqual(["1-gone", "2-gone", "3-gone", "4-there"]);
  });

  it("nach einem Sprachwechsel ist eine Folgenliste, die nicht kam, beim nächsten Mal wieder dran", async () => {
    const db = openDatabase(":memory:");
    series(db, "b");
    setSettings(db, { language: "de-DE" });
    const listed: string[] = [];
    let down = false;
    const info = new FilmInfo({
      db,
      provider: source([]),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        if (down) throw new Error("down");
        listed.push(getSettings(db).language);
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    setSettings(db, { language: "en-US" });
    down = true;
    await info.fillSeries();
    down = false;
    await info.fillSeries();
    expect(listed).toEqual(["de-DE", "en-US"]);
  });
});
