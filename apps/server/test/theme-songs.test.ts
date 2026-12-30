import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  type Db,
  type JobConfig,
  openDatabase,
  setSettings,
  setTitleIgnored,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLibraryRequest, newApiToken } from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { findTheme } from "~/server/theme.server";
import { filesOf } from "~/server/watched-files.server";

let rt: { db: Db; env: ReturnType<typeof readEnv> };
vi.mock("~/server/runtime.server", () => ({ runtime: () => rt }));

const { Route: themeRoute } = await import("~/routes/api/library.titles.$titleId_.theme");
const { Route: titleRoute } = await import("~/routes/api/library.titles.$titleId");

let tmp: string;
let movies: string;
let series: string;
let db: Db;

const p = (...parts: string[]) => path.join(tmp, ...parts);
async function write(file: string, content = file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}
const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-theme-")));
  movies = p("movies");
  series = p("series");
  await fs.mkdir(movies);
  await fs.mkdir(series);
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: movies, name: "Movies", kind: "movies" },
      { path: series, name: "Series", kind: "series" },
    ],
  });
  rt = { db, env: readEnv({}) };
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

let next = 0;
async function title(kind: "movie" | "series", ...files: string[]) {
  const row = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: String(++next),
    kind,
    title: `Titel ${next}`,
    rootFolder: kind === "movie" ? movies : series,
  });
  for (const file of files) {
    await write(file);
    upsertLibraryFile(db, { titleId: row.id, path: file, size: 1, ...(kind === "series" ? { season: 1, episode: 1 } : {}) });
  }
  return row.id;
}
const show = () => title("series", p("series/Show/Season 01/Show - S01E01.mkv"));
const film = () => title("movie", p("movies/Film (2020)/Film (2020).mkv"));
const found = async (id: number) => {
  const theme = await findTheme(db, id);
  return theme && path.relative(tmp, theme.path);
};

describe("Titelmusik finden", () => {
  it("theme.mp3 im Ordner der Serie, über dem Staffelordner", async () => {
    const id = await show();
    expect(await found(id)).toBeUndefined();
    await write(p("series/Show/theme.mp3"));
    expect(await findTheme(db, id)).toMatchObject({ path: p("series/Show/theme.mp3"), type: "audio/mpeg" });
  });

  it("andere Formate und theme-music, theme.mp3 zuerst", async () => {
    const id = await show();
    await write(p("series/Show/theme-music/b.flac"));
    await write(p("series/Show/theme-music/a10.ogg"));
    await write(p("series/Show/theme-music/a2.ogg"));
    await write(p("series/Show/theme-music/cover.jpg"));
    expect(await found(id)).toBe("series/Show/theme-music/a2.ogg");
    await write(p("series/Show/Theme.M4A"));
    expect(await found(id)).toBe("series/Show/Theme.M4A");
    await write(p("series/Show/theme.mp3"));
    expect(await found(id)).toBe("series/Show/theme.mp3");
  });

  it("kein Format, das ein Browser nicht spielt, und keine leere Datei", async () => {
    const id = await show();
    await write(p("series/Show/theme.wma"));
    await write(p("series/Show/theme.mp3"), "");
    expect(await found(id)).toBeUndefined();
  });

  it("Film: nur aus einem eigenen Ordner", async () => {
    const own = await film();
    await write(p("movies/Film (2020)/theme.mp3"));
    // Extras do not make it a shared folder
    await write(p("movies/Film (2020)/Film (2020)-trailer.mkv"));
    expect(await found(own)).toBe("movies/Film (2020)/theme.mp3");
    // A film the library does not know
    await write(p("movies/Film (2020)/Another Film (2021).mkv"));
    expect(await found(own)).toBeUndefined();
  });

  it("Film: nie aus dem Bibliotheksordner oder einem Ordner mit einem anderen Titel", async () => {
    const loose = await title("movie", p("movies/Loose.mkv"));
    await write(p("movies/theme.mp3"));
    expect(await found(loose)).toBeUndefined();

    const a = await title("movie", p("movies/Both/A.mkv"));
    await title("movie", p("movies/Both/Sub/B.mkv"));
    await write(p("movies/Both/theme.mp3"));
    expect(await found(a)).toBeUndefined();
  });

  it("Serie: nie aus einem Ordner, in dem auch eine andere Serie liegt", async () => {
    const a = await title("series", p("series/Mixed/A - S01E01.mkv"));
    await title("series", p("series/Mixed/B - S01E01.mkv"));
    await write(p("series/Mixed/theme.mp3"));
    expect(await found(a)).toBeUndefined();
  });

  it("kein Link, der aus den Bibliotheksordnern führt, und keiner auf etwas, das kein Ton ist", async () => {
    const id = await show();
    await write(p("outside/secret.mp3"));
    await fs.symlink(p("outside/secret.mp3"), p("series/Show/theme.mp3"));
    expect(await found(id)).toBeUndefined();
    await fs.rm(p("series/Show/theme.mp3"));
    await fs.symlink(p("series/Show/Season 01/Show - S01E01.mkv"), p("series/Show/theme.mp3"));
    expect(await found(id)).toBeUndefined();
    await fs.rm(p("series/Show/theme.mp3"));
    await fs.symlink(p("outside"), p("series/Show/theme-music"));
    expect(await found(id)).toBeUndefined();
  });
});

type Handler = (input: { request: Request; params: { titleId: string } }) => Promise<Response>;
const handler = (route: unknown, method: string) =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers[method]!;

const call = (id: number | string, headers: Record<string, string> = {}, method = "GET", route: unknown = themeRoute) => {
  const token = newApiToken(db, "tv", "library").token;
  return handler(
    route,
    method,
  )({
    request: new Request(`http://nas:8420/api/library/titles/${id}/theme`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...headers },
    }),
    params: { titleId: String(id) },
  });
};

describe("GET /api/library/titles/:id/theme", () => {
  it("liefert die Datei, Teile davon und 304 für die bekannte", async () => {
    const id = await show();
    await write(p("series/Show/theme.mp3"), "0123456789");

    const whole = await call(id);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("audio/mpeg");
    expect(whole.headers.get("content-length")).toBe("10");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("cache-control")).toBe("private, no-cache");
    expect(await whole.text()).toBe("0123456789");
    const etag = whole.headers.get("etag")!;

    const part = await call(id, { range: "bytes=2-4" });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 2-4/10", "234"]);
    expect((await call(id, { range: "bytes=20-" })).status).toBe(416);
    expect((await call(id, { "if-none-match": etag })).status).toBe(304);
    expect((await call(id, { range: "bytes=2-4", "if-range": etag })).status).toBe(206);
    expect((await call(id, { range: "bytes=2-4", "if-range": '"old"' })).status).toBe(200);

    const head = await call(id, {}, "HEAD");
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, "10", ""]);
  });

  it("401 ohne Token, 400 für keine Nummer, 404 ohne Lied und für einen ignorierten Titel", async () => {
    const id = await show();
    const anonymous = await handler(
      themeRoute,
      "GET",
    )({
      request: new Request("http://nas:8420/x"),
      params: { titleId: String(id) },
    });
    expect(anonymous.status).toBe(401);
    expect((await call("../x")).status).toBe(400);
    expect((await call(id)).status).toBe(404);
    expect((await call(999)).status).toBe(404);
    await write(p("series/Show/theme.mp3"));
    setTitleIgnored(db, id, true);
    expect((await call(id)).status).toBe(404);
  });

  it("ist mit einem Bibliotheks-Token zu erreichen", () => {
    expect(isLibraryRequest("GET", "/api/library/titles/12/theme")).toBe(true);
    expect(isLibraryRequest("HEAD", "/api/library/titles/12/theme")).toBe(true);
    expect(isLibraryRequest("POST", "/api/library/titles/12/theme")).toBe(false);
  });

  it("der Titel sagt, ob es eines gibt", async () => {
    const id = await show();
    const theme = async () => ((await (await call(id, {}, "GET", titleRoute)).json()) as { theme: boolean }).theme;
    expect(await theme()).toBe(false);
    await write(p("series/Show/theme.mp3"));
    expect(await theme()).toBe(true);
  });
});

describe("Titelmusik beim Löschen", () => {
  const going = async (kind: "movie" | "series", videos: string[], others: string[] = []) =>
    (await filesOf({ kind, videos, others, roots: [movies, series] })).map((f) => path.relative(tmp, f.path));

  it("geht mit dem Ordner des Films", async () => {
    const video = await write(p("movies/Film/Film.mkv"));
    await write(p("movies/Film/theme.mp3"));
    await write(p("movies/Film/theme-music/a.flac"));
    expect(await going("movie", [video])).toEqual(["movies/Film/Film.mkv", "movies/Film/theme-music/a.flac", "movies/Film/theme.mp3"]);
  });

  it("bleibt in einem Ordner, den sich Filme teilen, und im Ordner der Serie, solange nur eine Staffel geht", async () => {
    const a = await write(p("movies/Two/A.mkv"));
    const b = await write(p("movies/Two/B.mkv"));
    await write(p("movies/Two/theme.mp3"));
    expect(await going("movie", [a], [b])).toEqual(["movies/Two/A.mkv"]);

    const episode = await write(p("series/Show/Season 01/Show - S01E01.mkv"));
    await write(p("series/Show/theme.mp3"));
    expect(await going("series", [episode])).toEqual(["series/Show/Season 01/Show - S01E01.mkv"]);
  });
});

describe("Titelmusik beim Umbenennen", () => {
  let jobs: JobService;
  const log = { info: () => {}, error: () => {}, warn: () => {} };
  beforeEach(() => {
    jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, notify: async () => {} });
  });

  const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
    mode: "media",
    preset: "jellyfin",
    action: "move",
    conflictPolicy: "overwrite",
    autoThreshold: 0.5,
    targetRoot: movies,
    ...extra,
  });
  async function analyse(folder: string, extra: Partial<JobConfig> = {}) {
    const job = await jobs.create({ paths: [folder], config: config(extra) });
    await jobs.idle();
    const items = allItems(db, job.id);
    const carried = items.flatMap((i) => i.companions.filter((c) => c.album));
    return { id: job.id, items, carried: carried.map((c) => [path.relative(tmp, c.from), path.relative(tmp, c.to)]) };
  }

  it("ein umbenannter Filmordner nimmt sie mit: in der Vorschau, beim Lauf und zurück beim Rückgängigmachen", async () => {
    const old = p("movies/matrix");
    await write(p("movies/matrix/The.Matrix.1999.1080p.mkv"));
    await write(p("movies/matrix/theme.mp3"), "song");
    await write(p("movies/matrix/theme-music/more.mp3"), "more");
    const { id, items, carried } = await analyse(old);
    const folder = path.relative(tmp, path.dirname(items[0]!.targetPath!));
    expect(carried).toEqual([
      ["movies/matrix/theme.mp3", `${folder}/theme.mp3`],
      ["movies/matrix/theme-music/more.mp3", `${folder}/theme-music/more.mp3`],
    ]);

    await jobs.executeNow(id);
    expect(await fs.readFile(p(folder, "theme.mp3"), "utf8")).toBe("song");
    expect(await exists(p(folder, "theme-music/more.mp3"))).toBe(true);
    // The folder chosen for the job stays, empty
    expect(await fs.readdir(old)).toEqual([]);

    expect((await jobs.undo({ jobId: id })).failed).toEqual([]);
    expect(await fs.readFile(p("movies/matrix/theme.mp3"), "utf8")).toBe("song");
    expect(await exists(p("movies/matrix/theme-music/more.mp3"))).toBe(true);
    expect(await exists(p(folder, "theme.mp3"))).toBe(false);
  });

  it("die einer Serie erst, wenn alle ihre Folgen gehen", async () => {
    const one = await write(p("series/sev/Severance.S02E01.1080p.mkv"));
    const two = await write(p("series/sev/Severance.S02E02.1080p.mkv"));
    await write(p("series/sev/theme.mp3"), "song");

    const single = await analyse(one, { targetRoot: series });
    expect(single.carried).toEqual([]);

    const { id, carried, items } = await analyse(p("series/sev"), { targetRoot: series });
    const folder = path.dirname(path.dirname(items[0]!.targetPath!));
    expect(carried).toEqual([["series/sev/theme.mp3", path.relative(tmp, path.join(folder, "theme.mp3"))]]);

    // Only one of the two runs: the song stays
    await jobs.executeNow(id, { itemIds: [items.find((i) => i.sourcePath === one)!.id] });
    expect(await exists(p("series/sev/theme.mp3"))).toBe(true);
    await jobs.executeNow(id, { itemIds: [items.find((i) => i.sourcePath === two)!.id] });
    expect(await fs.readFile(path.join(folder, "theme.mp3"), "utf8")).toBe("song");
    expect(await fs.readdir(p("series/sev"))).toEqual([]);
  });

  it("nie in einen Ordner, den sich Filme teilen, und nie anstelle einer vorhandenen", async () => {
    await write(p("movies/matrix/The.Matrix.1999.1080p.mkv"));
    await write(p("movies/matrix/theme.mp3"), "song");
    expect((await analyse(p("movies/matrix"), { template: { movie: "{n} ({y})" } })).carried).toEqual([]);

    await write(p("movies/The Matrix (1999)/theme.mp3"), "there");
    const { id, carried } = await analyse(p("movies/matrix"), { template: { movie: "{n} ({y})/{n} ({y})" } });
    expect(carried).toEqual([]);
    await jobs.executeNow(id);
    expect(await fs.readFile(p("movies/The Matrix (1999)/theme.mp3"), "utf8")).toBe("there");
    expect(await fs.readFile(p("movies/matrix/theme.mp3"), "utf8")).toBe("song");
  });

  it("nicht aus einem Ordner, in dem ein anderes Video bleibt", async () => {
    await write(p("movies/mixed/The.Matrix.1999.1080p.mkv"));
    await write(p("movies/mixed/Unknown.Home.Video.mkv"));
    await write(p("movies/mixed/theme.mp3"), "song");
    expect((await analyse(p("movies/mixed"))).carried).toEqual([]);
  });

  it("nicht aus einem Bibliotheksordner", async () => {
    await write(p("movies/The.Matrix.1999.1080p.mkv"));
    await write(p("movies/theme.mp3"), "song");
    expect((await analyse(movies)).carried).toEqual([]);
  });

  it("nicht in einen Ordner, in dem schon ein anderes Video liegt oder die Bibliothek einen anderen Titel kennt", async () => {
    await write(p("movies/matrix/The.Matrix.1999.1080p.mkv"));
    await write(p("movies/matrix/theme.mp3"), "song");
    await write(p("movies/The Matrix (1999)/Home.Video.mkv"));
    const template = { movie: "{n} ({y})/{n} ({y})" };
    expect((await analyse(p("movies/matrix"), { template })).carried).toEqual([]);
    // Known to the library only: the drive with it is not there
    await fs.rm(p("movies/The Matrix (1999)"), { recursive: true });
    const other = await title("movie");
    upsertLibraryFile(db, { titleId: other, path: p("movies/The Matrix (1999)/Other.mkv"), size: 1 });
    expect((await analyse(p("movies/matrix"), { template })).carried).toEqual([]);
  });

  it("nicht, wenn die Videos eines Ordners zu zwei Titeln gehören", async () => {
    await write(p("movies/two/The.Matrix.1999.mkv"));
    await write(p("movies/two/Dune.2021.mkv"));
    await write(p("movies/two/theme.mp3"), "song");
    const { items, carried } = await analyse(p("movies/two"), { template: { movie: "Both/{n} ({y})" } });
    expect(new Set(items.map((i) => path.dirname(i.targetPath!))).size).toBe(1);
    expect(carried).toEqual([]);
  });

  it("zwei Lieder für denselben Namen: nur eines geht, das andere bleibt", async () => {
    await write(p("series/a/Severance.S02E01.1080p.mkv"));
    await write(p("series/a/theme.mp3"), "one");
    await write(p("series/b/Severance.S02E02.1080p.mkv"));
    await write(p("series/b/theme.mp3"), "two");
    const job = await jobs.create({ paths: [p("series/a"), p("series/b")], config: config({ targetRoot: series }) });
    await jobs.idle();
    const carried = allItems(db, job.id).flatMap((i) => i.companions.filter((c) => c.album));
    expect(carried).toHaveLength(1);
    await jobs.executeNow(job.id);
    expect(await fs.readFile(carried[0]!.to, "utf8")).toMatch(/one|two/);
    expect([await exists(p("series/a/theme.mp3")), await exists(p("series/b/theme.mp3"))].filter(Boolean)).toHaveLength(1);
  });
});
