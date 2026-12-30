import type { MetadataProvider } from "@namarr/core";
import {
  type Db,
  getLibraryTitle,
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
});
