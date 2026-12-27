import { type MetadataProvider, parseFfprobe } from "@namarr/core";
import { type Db, listCollections, openDatabase, setFileMedia, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { TmdbProvider } from "@namarr/providers";
import { beforeEach, expect, it } from "vitest";
import { affected } from "../src/lib/library-health.ts";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { LibraryInspector } from "../src/server/library-health.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };
let db: Db;
let library: LibraryService;
beforeEach(() => {
  db = openDatabase(":memory:");
  library = new LibraryService({ db, bus: new EventBus(), jobs: { create: async () => Promise.reject() }, provider: () => undefined, log });
});
const movie = (externalId: string, title: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "movie", title, rootFolder: "/m" });
const health = (id: number) => library.listOverview().find((t) => t.id === id)!.health;

/** TMDB answers for every film but the ones it deleted: those are a 404 forever. */
const tmdb = () =>
  new TmdbProvider({
    apiKey: "k",
    language: "de-DE",
    baseUrl: "https://api.test/3",
    fetch: (async (input: string) => {
      const at = new URL(input).pathname;
      if (at === "/3/movie/603")
        return Response.json({ id: 603, title: "The Matrix", runtime: 136, belongs_to_collection: { id: 2344, name: "Matrix" } });
      if (at === "/3/collection/2344")
        return Response.json({
          id: 2344,
          name: "Matrix",
          parts: [
            { id: 603, title: "The Matrix", release_date: "1999-03-31" },
            { id: 604, title: "The Matrix Reloaded", release_date: "2003-05-15" },
          ],
        });
      return Response.json({ success: false, status_code: 34, status_message: "not found" }, { status: 404 });
    }) as unknown as typeof fetch,
  }) as MetadataProvider;

it("drei Filme, die TMDB gelöscht hat, halten die Filmreihen der anderen nicht dauerhaft auf", async () => {
  for (const [id, title] of [
    ["901", "Alt A"],
    ["902", "Alt B"],
    ["903", "Alt C"],
    ["603", "The Matrix"],
  ])
    movie(id!, title!);
  const inspector = new LibraryInspector({
    db,
    bus: new EventBus(),
    provider: () => tmdb(),
    probe: async () => undefined,
    hasProbe: async () => false,
    log,
  });
  // As often as it likes: the answer never changes
  for (let i = 0; i < 3; i++) await inspector.run();
  expect(listCollections(db).map((c) => c.name)).toEqual(["Matrix"]);
});

it("auch nicht, wenn sie verstreut sind: nach dem ersten Lauf stehen nur noch sie an", async () => {
  // Every title but "Weg …" is known; the first run gets through, "The Matrix" comes later
  const real = tmdb();
  const provider = Object.assign(Object.create(real) as MetadataProvider, {
    details: (...a: Parameters<MetadataProvider["details"]>) =>
      a[1].startsWith("9") || a[1] === "603"
        ? real.details(...a)
        : Promise.resolve({ provider: "tmdb", id: a[1], kind: "movie" as const, title: "x" }),
    collection: real.collection!.bind(real),
  });
  for (const [id, title] of [
    ["901", "A weg"],
    ["11", "B"],
    ["902", "C weg"],
    ["12", "D"],
    ["903", "E weg"],
    ["13", "F"],
  ])
    movie(id!, title!);
  const inspector = new LibraryInspector({
    db,
    bus: new EventBus(),
    provider: () => provider,
    probe: async () => undefined,
    hasProbe: async () => false,
    log,
  });
  await inspector.run();
  movie("603", "The Matrix");
  await inspector.run();
  await inspector.run();
  expect(listCollections(db).map((c) => c.name)).toEqual(["Matrix"]);
});

it("ein Film in 1080p im Format 4:3 gilt nicht als unter 1080p", () => {
  const { id } = movie("1", "Film");
  const f = upsertLibraryFile(db, { titleId: id, path: "/m/Film.1080p.mkv", size: 1, quality: "1080p" });
  const { resolution } = parseFfprobe({ streams: [{ codec_type: "video", codec_name: "h264", width: 1440, height: 1080 }] });
  setFileMedia(db, f, { size: 1, mtime: 1, resolution, audio: [], subtitles: [] }, []);
  expect(affected(health(id), "lowres", "de")).toBe(0);
});

it("eine abgeschnittene Datei, die niemand lesen konnte, gilt nicht als ohne Untertitel", () => {
  const { id } = movie("1", "Film");
  const f = upsertLibraryFile(db, { titleId: id, path: "/m/Film.mp4", size: 1 });
  setFileMedia(db, f, { size: 1, mtime: 1, problem: "truncated", audio: [], subtitles: [] }, []);
  expect(affected(health(id), "damaged", "de")).toBe(1);
  expect(affected(health(id), "subtitles", "de")).toBe(0);
});
