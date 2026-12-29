import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MetadataProvider } from "@namarr/core";
import { type Db, listOperations, openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { NfoService, settleNfo } from "~/server/nfo.server";

/**
 * Writing an info file anew and taking that back, when the disk fails, the user saves in the same instant, or the server
 * stops at any change.
 */

const fault = vi.hoisted(() => ({
  before: undefined as undefined | ((call: string, file: string) => Promise<void> | void),
  /** Changes of the disk until the server stops; from then on nothing it asks for happens any more. */
  left: Number.POSITIVE_INFINITY,
  after: false,
  dead: false,
  hit: () => {},
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const never = () => new Promise<never>(() => {});
  const guard =
    <A extends unknown[], R>(call: string, change: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (fault.dead) return never();
      await fault.before?.(call, String(args[0]));
      if (--fault.left > 0) return change(...args);
      fault.dead = true;
      if (fault.after) await change(...args).catch(() => {});
      fault.hit();
      return never();
    };
  return {
    ...real,
    rm: guard("rm", real.rm),
    unlink: guard("unlink", real.unlink),
    rename: guard("rename", real.rename),
    link: guard("link", real.link),
    writeFile: guard("writeFile", real.writeFile),
    utimes: guard("utimes", real.utimes),
  };
});

let title = "First";
const provider: MetadataProvider = {
  name: "tvdb",
  searchMovie: async () => [],
  searchSeries: async () => [],
  details: async () => ({ provider: "tvdb", id: "7", kind: "series", title: "Show" }),
  episodes: async () => [{ season: 1, episode: 1, title, id: "1" }],
};
const log = { info: () => {}, error: () => {} };

let tmp: string;
let db: Db;
let jobs: JobService;
let nfo: NfoService;
let titleId: number;
let old: string;
const info = () => path.join(tmp, "Show - S01E01.nfo");

const reset = () => Object.assign(fault, { before: undefined, left: Number.POSITIVE_INFINITY, dead: false });

/** A series whose info file namarr wrote, and whose source has another title by now. */
async function setUp() {
  reset();
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-fault-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  titleId = upsertLibraryTitle(db, { provider: "tvdb", externalId: "7", kind: "series", title: "Show", rootFolder: tmp }).id;
  const video = path.join(tmp, "Show - S01E01.mkv");
  await fs.writeFile(video, "video");
  upsertLibraryFile(db, { titleId, path: video, size: 5, season: 1, episode: 1 });
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log });
  nfo = new NfoService({ db, log, provider: () => provider, inFileQueue: (w) => jobs.inFileQueue(w), refresh: async () => {} });
  title = "First";
  await write();
  old = await fs.readFile(info(), "utf8");
  title = "Second";
}
async function write() {
  const [row] = (await nfo.preview(titleId)).rows;
  return nfo.write(titleId, [{ fileId: row!.fileId, digest: row!.digest! }]);
}
const undo = () => jobs.undo({ operationIds: [listOperations(db)[0]!.id] });
const everything = async () => Promise.all((await fs.readdir(tmp)).map((n) => fs.readFile(path.join(tmp, n), "utf8")));
const files = async () => (await fs.readdir(tmp)).filter((n) => !n.includes(".namarr-bak-")).sort();

beforeEach(setUp);
afterEach(async () => {
  reset();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("Infodatei neu schreiben und zurücknehmen", () => {
  it.each(["ENOSPC", "EROFS"])("%s: die alte bleibt, wie sie war", async (code) => {
    fault.before = (call, file) => {
      if (call === "writeFile" && file.endsWith(".part")) throw Object.assign(new Error(`${code}: no`), { code });
    };
    expect((await write()).written).toBe(0);
    reset();
    expect(await fs.readFile(info(), "utf8")).toBe(old);
    expect(await files()).toEqual(["Show - S01E01.mkv", "Show - S01E01.nfo"]);
  });

  it.each(["schreiben", "zurücknehmen"])("im letzten Augenblick geändert (%s): die Änderung bleibt am Namen", async (when) => {
    if (when === "zurücknehmen") await write();
    let hit = false;
    fault.before = async (call, file) => {
      if (hit || !["rm", "unlink", "rename"].includes(call) || file !== info()) return;
      hit = true;
      const handle = await fs.open(file, "w");
      await handle.writeFile("von Hand");
      await handle.close();
    };
    if (when === "schreiben") await write();
    else await undo();
    reset();
    expect(hit).toBe(true);
    expect(await fs.readFile(info(), "utf8")).toBe("von Hand");
  });

  it("scheitert das Zurücklegen beim Zurücknehmen, bleibt die Datei unter ihrem Namen", async () => {
    await write();
    const before = await fs.readFile(info(), "utf8");
    const backup = listOperations(db)[0]!.backupPath!;
    fault.before = (call, file) => {
      if (["link", "rename"].includes(call) && file === backup) throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    expect((await undo()).failed).toHaveLength(1);
    reset();
    expect(await fs.readFile(info(), "utf8")).toBe(before);
  });

  it.each(["schreiben", "zurücknehmen"])(
    "Stopp an jeder Stelle (%s): die Datei ist ganz die alte oder ganz die neue",
    async (when) => {
      let cases = 0;
      for (const after of [false, true]) {
        for (let k = 1; ; k++) {
          await setUp();
          if (when === "zurücknehmen") await write();
          const stopped = new Promise<true>((resolve) => Object.assign(fault, { left: k, after, hit: () => resolve(true) }));
          const work = (when === "schreiben" ? write() : undo()).then(
            () => false,
            () => false,
          );
          const hit = await Promise.race([stopped, work]);
          reset();
          if (!hit) break;
          cases++;
          const context = `${when}, ${after ? "nach" : "vor"} Schritt ${k}`;
          jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log });
          await settleNfo(db);
          const now = await fs.readFile(info(), "utf8").catch(() => undefined);
          // Stopped inside an undo, the file may still lie aside: taking it back once more brings it
          if (now === undefined) await undo();
          const text = await fs.readFile(info(), "utf8");
          expect(text === old || text.includes("<title>Second</title>"), context).toBe(true);
          expect(await everything(), context).toContain(old);
          expect(
            (await files()).filter((n) => n.endsWith(".part")),
            context,
          ).toEqual([]);
        }
      }
      expect(cases).toBeGreaterThan(4);
    },
    30_000,
  );
});
