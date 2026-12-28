import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { localize } from "@namarr/core/i18n";
import { openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PEER_HEADER, tagPeer } from "~/server/auth.server";
import { setDesktop } from "~/server/desktop.server";
import { readEnv } from "~/server/env.server";
import { openLocally } from "~/server/open-local.server";

let dir = "";
let db: ReturnType<typeof openDatabase>;
const ids: Record<string, number> = {};
const open = vi.fn(async (_file: string) => true);

/** The headers as `server.ts` hands them on for a request from `peer`. */
const from = (peer: string, extra: Record<string, string> = {}) =>
  tagPeer(new Request("http://127.0.0.1:8420/", { headers: extra }), peer, readEnv({})).req.headers;
const run = (id: number, headers = from("127.0.0.1")) =>
  openLocally({ db }, id, headers, open).then(
    () => "opened",
    (err: Error) => localize(err.message, "en", (key) => key),
  );

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-local-")));
  const movies = path.join(dir, "movies");
  await fs.mkdir(movies);
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: movies, name: "movies", kind: "movies" }] });
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: movies });
  const outside = path.join(dir, "outside.mkv");
  await fs.writeFile(outside, "x");
  await fs.writeFile(path.join(movies, "film.mkv"), "x");
  await fs.writeFile(path.join(movies, "run.desktop"), "x");
  await fs.symlink(path.join(movies, "run.desktop"), path.join(movies, "trick.mkv"));
  for (const [name, file] of [
    ["film", path.join(movies, "film.mkv")],
    ["gone", path.join(movies, "gone.mkv")],
    ["outside", outside],
    ["program", path.join(movies, "run.desktop")],
    ["trick", path.join(movies, "trick.mkv")],
  ] as const)
    ids[name] = upsertLibraryFile(db, { titleId: title.id, path: file, size: 1 }).id;
  open.mockClear();
  setDesktop({ dataDir: dir, command: [], quit: () => {} });
});
afterEach(async () => {
  setDesktop(undefined);
  await fs.rm(dir, { recursive: true, force: true });
});

describe("Am Desktop öffnen", () => {
  it("gibt die Datei der Bibliothek an das Programm des Systems", async () => {
    expect(from("127.0.0.1").get(PEER_HEADER)).toBe("127.0.0.1");
    expect(await run(ids.film!)).toBe("opened");
    expect(open).toHaveBeenCalledExactlyOnceWith(path.join(dir, "movies", "film.mkv"));
  });

  it("nie auf einem Server", async () => {
    setDesktop(undefined);
    expect(await run(ids.film!)).toBe("player_error_notLocal");
    expect(open).not.toHaveBeenCalled();
  });

  it("nie für einen Rechner von außen, auch nicht hinter einem Proxy auf diesem", async () => {
    expect(await run(ids.film!, from("192.168.1.20"))).toBe("player_error_notLocal");
    expect(await run(ids.film!, from("127.0.0.1", { "x-forwarded-for": "192.168.1.20" }))).toBe("player_error_notLocal");
    expect(await run(ids.film!, from("127.0.0.1", { "x-forwarded-for": "127.0.0.1" }))).toBe("player_error_notLocal");
    expect(await run(ids.film!, from("127.0.0.1", { forwarded: "for=192.168.1.20" }))).toBe("player_error_notLocal");
    expect(await run(ids.film!, new Headers())).toBe("player_error_notLocal");
    expect(open).not.toHaveBeenCalled();
  });

  it("nur Videos der Bibliothek in den erlaubten Ordnern", async () => {
    expect(await run(999)).toBe("player_error_noFile");
    for (const name of ["gone", "outside", "program", "trick"]) expect(await run(ids[name]!)).toBe("player_error_noFile");
    expect(open).not.toHaveBeenCalled();
  });

  it("sagt es, wenn kein Programm die Datei öffnet", async () => {
    open.mockResolvedValueOnce(false);
    expect(await run(ids.film!)).toBe("player_error_noProgram");
  });
});
