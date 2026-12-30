import {
  type Db,
  openDatabase,
  reassignLibraryTitle,
  removeLibraryFileByPath,
  setFileMedia,
  setTitleIgnored,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { beforeEach, describe, expect, it } from "vitest";
import { progressInput, progressResponse, setProgress } from "~/server/library-api.server";

let db: Db;
const NOW = new Date("2026-05-01T12:00:00Z");

const title = (externalId: string, kind: "movie" | "series" = "movie") =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind, title: externalId, rootFolder: "/m" });
const file = (titleId: number, name: string, extra: Partial<Parameters<typeof upsertLibraryFile>[1]> = {}) =>
  upsertLibraryFile(db, { titleId, path: `/m/${name}`, size: 1, ...extra });
const list = async () => ((await progressResponse(db, new Headers()).json()) as { items: Record<string, unknown>[] }).items;
const put = (id: number, body: object, now = NOW) => setProgress(db, id, progressInput.parse(body), now);

beforeEach(() => {
  db = openDatabase(":memory:");
});

describe("Mediathek: wie weit gesehen", () => {
  it("eine Position, ab 93 % gilt es als gesehen und die Position ist weg", async () => {
    const film = title("1");
    const f = file(film.id, "a.mkv");
    expect(put(f.id, { position: 929.9, duration: 1000 })).toEqual({
      items: [
        {
          titleId: film.id,
          season: null,
          episode: null,
          fileId: f.id,
          position: 929.9,
          duration: 1000,
          watched: false,
          at: NOW.toISOString(),
        },
      ],
    });
    expect(put(f.id, { position: 930, duration: 1000 })).toMatchObject({ items: [{ position: null, watched: true }] });
    expect(await list()).toHaveLength(1);
    // Watched again from the start
    expect(put(f.id, { position: 10, duration: 1000 })).toMatchObject({ items: [{ position: 10, watched: false }] });
  });

  it("von Hand als gesehen oder nicht, mit der bekannten Länge", () => {
    const f = file(title("1").id, "a.mkv");
    expect(put(f.id, { watched: true })).toMatchObject({ items: [{ position: null, duration: null, watched: true }] });
    setFileMedia(db, f, { size: 1, mtime: 1, duration: 5000, audio: [], subtitles: [] }, []);
    expect(put(f.id, { watched: false })).toMatchObject({ items: [{ position: null, duration: 5000, watched: false }] });
  });

  it("was früher gesehen wurde, überschreibt nichts; eine vorgehende Uhr sperrt nichts aus", () => {
    const f = file(title("1").id, "a.mkv");
    put(f.id, { position: 500, duration: 1000, at: "2026-04-30T20:00:00+02:00" });
    expect(put(f.id, { watched: true, at: "2026-04-30T17:59:59Z" })).toMatchObject({
      items: [{ position: 500, watched: false, at: "2026-04-30T18:00:00.000Z" }],
    });
    expect(put(f.id, { position: 600, duration: 1000, at: "2030-01-01T00:00:00Z" })).toMatchObject({
      items: [{ position: 600, at: NOW.toISOString() }],
    });
    expect(put(f.id, { position: 700, duration: 1000 }, new Date(NOW.getTime() + 1000))).toMatchObject({ items: [{ position: 700 }] });
  });

  it("je Folge, eine Datei mit mehreren zählt für alle, und eine bessere Datei behält den Stand", async () => {
    const series = title("s", "series");
    const double = file(series.id, "S01E01E02.mkv", { season: 1, episode: 1, episodeEnd: 2 });
    put(double.id, { position: 100, duration: 1000 });
    expect((await list()).map((i) => [i.season, i.episode, i.fileId, i.position])).toEqual([
      [1, 1, double.id, 100],
      [1, 2, double.id, 100],
    ]);
    const better = file(series.id, "S01E02.2160p.mkv", { season: 1, episode: 2 });
    removeLibraryFileByPath(db, double.path);
    expect((await list()).map((i) => [i.episode, i.fileId])).toEqual([
      [1, double.id],
      [2, double.id],
    ]);
    put(better.id, { watched: true }, new Date(NOW.getTime() + 1000));
    expect((await list()).map((i) => [i.episode, i.fileId, i.watched])).toEqual([
      [2, better.id, true],
      [1, double.id, false],
    ]);
  });

  it("das Ende von Teil 1 ist nicht das Ende des Films", () => {
    const film = title("1");
    const [one, two] = [1, 2].map((part) => file(film.id, `cd${part}.mkv`, { part }));
    expect(put(one!.id, { position: 990, duration: 1000 })).toMatchObject({ items: [{ position: null, watched: false }] });
    expect(put(two!.id, { position: 990, duration: 1000 })).toMatchObject({ items: [{ watched: true }] });
    // Another edition has parts of its own
    const cut = file(film.id, "cut-cd1.mkv", { part: 1, edition: "director's cut" });
    expect(put(cut.id, { position: 990, duration: 1000 })).toMatchObject({ items: [{ watched: true }] });
  });

  it("nichts für einen Trailer, eine Folge ohne Nummer oder eine fehlende Datei", () => {
    const film = title("1");
    file(film.id, "a.mkv");
    expect(put(file(film.id, "a-trailer.mkv").id, { watched: true })).toBe("untracked");
    expect(put(file(title("s", "series").id, "extra.mkv").id, { watched: true })).toBe("untracked");
    expect(put(999, { watched: true })).toBe("missing");
  });

  it("streng beim Lesen der Anfrage", () => {
    for (const body of [
      {},
      { position: 1 },
      { position: -1, duration: 10 },
      { position: 1, duration: 0 },
      { position: 12, duration: 10 },
      { position: "1", duration: 10 },
      { position: 1, duration: 10, watched: true },
      { watched: "yes" },
      { watched: true, at: "gestern" },
      { watched: true, user: "a" },
    ])
      expect(progressInput.safeParse(body).success, JSON.stringify(body)).toBe(false);
  });

  it("geht mit dem Titel, zieht beim Zusammenlegen mit um und zeigt nichts Ignoriertes", async () => {
    const [a, b] = [title("1"), title("2")];
    const [fa, fb] = [file(a.id, "a.mkv"), file(b.id, "b.mkv")];
    put(fa.id, { position: 1, duration: 10 }, new Date(NOW.getTime() + 1000));
    put(fb.id, { position: 2, duration: 10 });
    reassignLibraryTitle(db, a.id, { provider: "tmdb", externalId: "2", title: "2" });
    expect((await list()).map((i) => [i.titleId, i.position])).toEqual([[b.id, 1]]);
    setTitleIgnored(db, b.id, true);
    expect(await list()).toEqual([]);
    setTitleIgnored(db, b.id, false);
    removeLibraryFileByPath(db, fa.path);
    removeLibraryFileByPath(db, fb.path);
    const again = title("2");
    file(again.id, "b.mkv");
    expect(await list()).toEqual([]);
  });

  it("eine Datei, die ein neuer Abgleich einem anderen Titel zuordnet, lässt keinen Stand ohne Dateien in der Liste", async () => {
    const [wrong, right] = [title("1"), title("2")];
    put(file(wrong.id, "a.mkv").id, { position: 1, duration: 10 });
    file(right.id, "a.mkv");
    expect(await list()).toEqual([]);
  });

  it("unverändert antwortet die Liste mit 304", () => {
    const f = file(title("1").id, "a.mkv");
    const etag = progressResponse(db, new Headers()).headers.get("etag")!;
    expect(progressResponse(db, new Headers({ "if-none-match": etag })).status).toBe(304);
    put(f.id, { watched: true });
    expect(progressResponse(db, new Headers({ "if-none-match": etag })).status).toBe(200);
  });
});
