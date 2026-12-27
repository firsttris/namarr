import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unpacker } from "@namarr/core";
import {
  allItems,
  type Db,
  getJob,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fake7z, RAR_MAGIC } from "../../../packages/core/test/unpack-helpers.ts";
import { EventBus } from "../src/server/events.server.ts";
import { JobService } from "../src/server/jobs.server.ts";
import { LibraryInspector } from "../src/server/library-health.server.ts";
import { QuasarrService } from "../src/server/quasarr.server.ts";

const log = { info: () => {}, warn: () => {}, error: () => {} };
const REL = "Dark.S01E02.German.1080p.WEB.h264-GRP";
const DOTS = "...denn sie wissen nicht, was sie tun";
/** The German title of "Rebel Without a Cause" (1955) begins with three dots. */
class Films extends DemoProvider {
  override async searchMovie() {
    return [{ provider: "tmdb", id: "221", kind: "movie" as const, title: DOTS, year: 1955 }];
  }
}

let tmp: string;
let db: Db;
let jobs: JobService;
let quasarr: QuasarrService;
let cleaned: string[];
const p = (rel: string) => path.join(tmp, rel);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review2-")));
  for (const d of ["bin", "dl/Release", "tv", "mv"]) await fs.mkdir(p(d), { recursive: true });
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: p("dl"), name: "dl", kind: "folder" },
      { path: p("tv"), name: "tv", kind: "series", default: true },
      { path: p("mv"), name: "mv", kind: "movies", default: true },
    ],
    quasarr: { url: "http://quasarr.test", apiKey: "k", afterImport: "delete" },
  });
  cleaned = [];
  const bus = new EventBus();
  const { command } = await fake7z(p("bin"), { list: [{ name: `${REL}.mkv`, size: 5 }] });
  jobs = new JobService({
    db,
    bus,
    provider: () => new Films(),
    log: log as never,
    notify: async () => {},
    notifyInbox: async () => {},
    unpacker: new Unpacker([command]),
    onQuasarrJobDone: (id) => cleaned.push(id),
  });
  quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function importIt(outputPath: string) {
  const row = { id: "d1", releaseId: "r1", title: "x", category: "tv", state: "completed", importReady: true };
  const id = (await quasarr.importDownload(upsertQuasarrDownload(db, { ...row, outputPath })))!;
  await expect.poll(() => getJob(db, id)?.status, { timeout: 4_000 }).toMatch(/^(?:done|ready|failed)$/);
  await jobs.idle();
  return id;
}
async function renameInPlace(id: number) {
  await jobs.recompute(id, { targets: null, targetRoot: null });
  await jobs.executeNow(id, { action: "rename", itemIds: allItems(db, id).map((i) => i.id) });
}

it("ein Film, dessen Titel mit Punkten beginnt, liegt nach dem Umbenennen noch im Download: nicht löschen", async () => {
  // The library has it already, so the import leaves it where it is
  await fs.mkdir(p(`mv/${DOTS} (1955)`));
  await fs.writeFile(p(`mv/${DOTS} (1955)/${DOTS} (1955).mkv`), "alt");
  await fs.writeFile(p("dl/Release/Denn.sie.wissen.nicht.was.sie.tun.1955.German.1080p.WEB.h264-GRP.mkv"), "neu");
  const id = await importIt(p("dl/Release"));
  await renameInPlace(id);
  const [item] = allItems(db, id);
  expect(item).toMatchObject({ state: "done", error: null });
  expect(item!.targetPath).toBe(p(`dl/Release/${DOTS} (1955)/${DOTS} (1955).mkv`));
  expect(cleaned).toEqual([]);
});

it("Download ist ein einzelnes Archiv: das daneben Entpackte hält ihn wie bei einer einzelnen Datei", async () => {
  await fs.mkdir(p("tv/Dark (2017)/Season 01"), { recursive: true });
  await fs.writeFile(p("tv/Dark (2017)/Season 01/Dark (2017) - S01E02 - Lügen.mkv"), "alt");
  await fs.writeFile(p(`dl/${REL}.rar`), RAR_MAGIC);
  const id = await importIt(p(`dl/${REL}.rar`));
  await renameInPlace(id);
  const [item] = allItems(db, id);
  expect(item).toMatchObject({ state: "done", targetPath: expect.stringContaining(p("dl")) });
  expect(cleaned).toEqual([]);
});

it("ein Archiv, das schon entpackt danebenlag, hält den Download nicht für immer", async () => {
  await fs.writeFile(p(`dl/Release/${REL}.rar`), RAR_MAGIC);
  await fs.writeFile(p(`dl/Release/${REL}.mkv`), "video");
  const id = await importIt(p("dl/Release"));
  expect(await fs.readFile(p("tv/Dark (2017)/Season 01/Dark (2017) - S01E02 - Lügen.mkv"), "utf8")).toBe("video");
  expect(
    allItems(db, id)
      .map((i) => i.state)
      .sort(),
  ).toEqual(["done", "skipped"]);
  expect(cleaned).toEqual(["d1"]);
});

it("untersucht auch Filme, deren Ordner mit Punkten beginnt", async () => {
  const file = p(`mv/${DOTS} (1955)/${DOTS} (1955).mkv`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x");
  const { id } = upsertLibraryTitle(db, { provider: "tmdb", externalId: "221", kind: "movie", title: DOTS, rootFolder: p("mv") });
  upsertLibraryFile(db, { titleId: id, path: file, size: 1 });
  const probed: string[] = [];
  await new LibraryInspector({
    db,
    bus: new EventBus(),
    provider: () => undefined,
    hasProbe: async () => true,
    log,
    probe: async (f) => {
      probed.push(f);
      return undefined;
    },
  }).run();
  expect(probed).toEqual([file]);
});
