import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unpacker } from "@namarr/core";
import {
  allItems,
  createWatchFolder,
  type Db,
  insertOperation,
  listJobs,
  openDatabase,
  setSettings,
  setStep,
  updateWatchFolder,
  type WatchOptions,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";
import { fake7z, RAR_MAGIC } from "../../../packages/core/test/unpack-helpers.ts";

// A watch folder without a library: what namarr puts there is its own work, not a new download.

const REL = "Dark.S01E01.German.1080p.WEB.h264-GRP";
const NAMED = "Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv";

let tmp: string;
let db: Db;
let jobs: JobService;
let watch: WatchService | undefined;
let unpacker: Unpacker;
const log = { info: () => {}, error: () => {} };
const p = (rel: string) => path.join(tmp, rel);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watched = () => listJobs(db).filter((j) => j.kind === "watch");
const exists = (rel: string) =>
  fs.access(p(rel)).then(
    () => true,
    () => false,
  );
const videos = async () => (await fs.readdir(p("dl"), { recursive: true })).filter((f) => f.endsWith(".mkv")).sort();

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-output-")));
  for (const d of ["bin", "dl"]) await fs.mkdir(p(d));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  unpacker = new Unpacker([(await fake7z(p("bin"), { list: [{ name: `${REL}.mkv`, size: 5 }] })).command]);
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    unpacker,
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

const folder = (options: WatchOptions = {}) => createWatchFolder(db, { name: "L", path: p("dl"), options, stableSeconds: 1 });
async function start() {
  await watch?.stop();
  watch = new WatchService({ db, bus: new EventBus(), jobs, log, unpacker }, 50, 200, async () => false);
  await watch.reload();
  await pause(300);
}
async function write(rel: string, content: string | Buffer = "video") {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
}
/** Running on, and once more after a restart: nothing happens any more. */
async function staysAt(count: number) {
  await pause(3000);
  expect(watched()).toHaveLength(count);
  await start();
  await pause(3000);
  expect(watched()).toHaveLength(count);
}
async function renamed(rel = `dl/Rel/${NAMED}`) {
  await expect.poll(() => exists(rel), { timeout: 8000 }).toBe(true);
  await jobs.idle();
}

describe("Überwachungsordner ohne Bibliothek", () => {
  it.each([
    ["Verschieben", { action: "move" }, [NAMED]],
    ["Kopieren", { action: "copy" }, [NAMED, `${REL}.mkv`]],
    ["Verschieben, regelmäßig nachgesehen", { action: "move", poll: true }, [NAMED]],
    ["Kopieren, regelmäßig nachgesehen", { action: "copy", poll: true }, [NAMED, `${REL}.mkv`]],
  ] as const)("die eigene Ausgabe ist kein neuer Download: %s", { timeout: 25_000 }, async (_, options, left) => {
    folder(options);
    await start();
    await write(`dl/Rel/${REL}.mkv`);
    await renamed();
    await staysAt(1);
    expect(await videos()).toEqual(left.map((f) => `Rel/${f}`));
  });

  it.each([
    ["gemeldet", {}],
    ["regelmäßig nachgesehen", { poll: true }],
  ])("auch nicht die aus einem Archiv (%s)", { timeout: 25_000 }, async (_, options) => {
    folder({ unpack: true, ...options });
    await start();
    await write("dl/Rel/x.rar", RAR_MAGIC);
    await renamed();
    await staysAt(1);
    expect(await videos()).toEqual([`Rel/${NAMED}`]);
  });

  it("kommt später noch eine Folge in den Release-Ordner, bleibt die fertige unberührt", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/Rel/${REL}.mkv`);
    await renamed();
    await write(`dl/Rel/${REL.replace("E01", "E02")}.mkv`);
    await expect.poll(async () => (await videos()).filter((f) => f.includes("Dark (2017) - S01E02")).length, { timeout: 8000 }).toBe(1);
    await jobs.idle();
    expect(watched()).toHaveLength(2);
    expect(allItems(db, watched()[0]!.id).map((i) => i.sourcePath)).toEqual([p(`dl/Rel/${REL.replace("E01", "E02")}.mkv`)]);
    expect(await videos()).toHaveLength(2);
  });

  it("eine andere Datei an derselben Stelle ist wieder neu, wird aber nicht verschachtelt", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/Rel/${REL}.mkv`);
    await renamed();
    await pause(1500);
    await fs.rm(p(`dl/Rel/${NAMED}`));
    await pause(300);
    await write(`dl/Rel/${NAMED}`, "ein anderes Video");
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(2);
    await jobs.idle();
    await staysAt(2);
    expect(await videos()).toEqual([`Rel/${NAMED}`]);
  });

  it("an Ort und Stelle bearbeitet, bei gleicher Größe: beim nächsten Start neu, danach nicht mehr", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/Rel/${REL}.mkv`);
    await renamed();
    await pause(2500);
    await fs.writeFile(p(`dl/Rel/${NAMED}`), "VIDEO");
    await start();
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(2);
    await jobs.idle();
    await staysAt(2);
    expect(await videos()).toEqual([`Rel/${NAMED}`]);
  });

  it("eine neue Datei, die schon richtig heißt und liegt, bleibt, wo sie ist", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/${NAMED}`);
    await expect.poll(() => watched()[0]?.status, { timeout: 8000 }).toBe("done");
    await staysAt(1);
    expect(allItems(db, watched()[0]!.id)).toMatchObject([{ state: "skipped", targetPath: p(`dl/${NAMED}`) }]);
    expect(await videos()).toEqual([NAMED]);
  });

  it("liegt sie nur im richtigen Serienordner, kommt bloß die Staffel dazu", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/Dark (2017)/${REL}.mkv`);
    await renamed(`dl/${NAMED}`);
    await staysAt(1);
  });

  it("in der Werkbank am Ort umbenannt: auch das ist kein neuer Download", { timeout: 25_000 }, async () => {
    await write(`dl/Rel/${REL}.mkv`);
    // The folder knows only whole seconds of when it was created
    await pause(3500);
    folder();
    await start();
    const job = await jobs.create({
      paths: [p("dl/Rel")],
      config: { mode: "media", preset: "jellyfin", action: "rename", conflictPolicy: "skip", autoThreshold: 0.9 },
    });
    await jobs.idle();
    await jobs.executeNow(job.id);
    expect(await videos()).toEqual([`Rel/${NAMED}`]);
    await staysAt(0);
    expect(await videos()).toEqual([`Rel/${NAMED}`]);
  });

  it.each([
    ["eine eigene von früher", true],
    ["eine des Nutzers", false],
  ])("nach dem Rückgängigmachen bleiben der Download und die ersetzte Datei liegen: %s", { timeout: 30_000 }, async (_, own) => {
    if (own) {
      folder({ conflictPolicy: "overwrite" });
      await start();
      await write(`dl/${REL}.mkv`, "die alte");
      await renamed(`dl/${NAMED}`);
    } else {
      await write(`dl/${NAMED}`, "die alte");
      // The folder knows only whole seconds of when it was created
      await pause(3500);
      folder({ conflictPolicy: "overwrite" });
      await start();
    }
    const before = watched().length;
    await write(`dl/${REL.replace("1080p", "2160p")}.mkv`);
    await expect.poll(() => fs.readFile(p(`dl/${NAMED}`), "utf8"), { timeout: 8000 }).toBe("video");
    await jobs.idle();
    await pause(1500);
    expect(await jobs.undo({ jobId: watched()[0]!.id })).toMatchObject({ undone: 1 });
    await staysAt(before + 1);
    expect(await videos()).toEqual([NAMED, `${REL.replace("1080p", "2160p")}.mkv`]);
    expect(await fs.readFile(p(`dl/${NAMED}`), "utf8")).toBe("die alte");
  });

  it.each(["move", "copy", "rename", "hardlink"])(
    "kennt auch, was eine frühere Version abgelegt hat (%s)",
    { timeout: 15_000 },
    async (action) => {
      // Its history has no modification time, and the drive may give out other inodes after a mount
      folder();
      await write(`dl/Rel/${NAMED}`);
      insertOperation(db, { action, fromPath: p(`dl/Rel/${REL}.mkv`), toPath: p(`dl/Rel/${NAMED}`), size: 5, inode: 1 });
      await start();
      await pause(2500);
      expect(watched()).toEqual([]);
    },
  );

  it("ein Download mit einem Datum in der Zukunft läuft nicht im Kreis", { timeout: 25_000 }, async () => {
    folder();
    await start();
    await write(`dl/Rel/${REL}.mkv`);
    const later = new Date(Date.now() + 86_400_000);
    await fs.utimes(p(`dl/Rel/${REL}.mkv`), later, later);
    await renamed();
    await staysAt(1);
  });
});

describe("Von Hand zurückgelegt", () => {
  it("was namarr dort abgelegt und später weggeräumt hat, ist neu", { timeout: 20_000 }, async () => {
    const file = `dl/${REL}.mkv`;
    await write(file);
    const { size, ino: inode, mtimeMs: mtime } = await fs.stat(p(file));
    insertOperation(db, { action: "move", fromPath: p("data/x.mkv"), toPath: p(file), size, inode, mtime });
    insertOperation(db, { action: "move", fromPath: p(file), toPath: p("lib.mkv"), size, inode, mtime });
    await fs.rename(p(file), p("lib.mkv"));
    folder();
    await start();
    await fs.rename(p("lib.mkv"), p(file));
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(1);
  });
});

describe("Überwachungsordner hintereinander", () => {
  const named = (name: string, targets?: string, options: WatchOptions = {}) =>
    createWatchFolder(db, { name, path: p(name), options, stableSeconds: 1, ...(targets ? { targets: { series: p(targets) } } : {}) });
  const jobsOf = () =>
    watched()
      .reverse()
      .map((j) => path.relative(tmp, allItems(db, j.id)[0]!.sourcePath).split("/")[0]);
  beforeEach(async () => {
    for (const d of ["a", "b", "media"]) await fs.mkdir(p(d));
  });

  it.each([
    ["gemeldet", {}],
    ["regelmäßig nachgesehen", { poll: true }],
  ])("was ein anderer Ordner hineinlegt, ist neu, einmal (%s)", { timeout: 30_000 }, async (_, options) => {
    named("a", "b", options);
    named("b", "media", options);
    await start();
    await write(`a/${REL}.mkv`);
    await expect.poll(() => exists(`media/${NAMED}`), { timeout: 12_000 }).toBe(true);
    await jobs.idle();
    await staysAt(2);
    expect(jobsOf()).toEqual(["a", "b"]);
  });

  it("auch nach einem Neustart dazwischen", { timeout: 30_000 }, async () => {
    named("a", "b");
    const b = named("b", "media");
    updateWatchFolder(db, b.id, { enabled: false });
    await start();
    await write(`a/${REL}.mkv`);
    await expect.poll(() => exists(`b/${NAMED}`), { timeout: 8000 }).toBe(true);
    await jobs.idle();
    updateWatchFolder(db, b.id, { enabled: true });
    await start();
    await expect.poll(() => exists(`media/${NAMED}`), { timeout: 8000 }).toBe(true);
    await jobs.idle();
    await staysAt(2);
  });

  it("wartet, solange die Datei gerade abgelegt wird, statt sie zu vergessen", { timeout: 30_000 }, async () => {
    named("b", "media");
    await start();
    setStep(db, { action: "move", from: p("a/x.mkv"), to: p(`b/${REL}.mkv`), size: 5, part: p("b/.p"), jobId: 1, itemId: 1 });
    await write(`b/${REL}.mkv`);
    await new Promise((r) => setTimeout(r, 4000));
    expect(watched()).toHaveLength(0);
    setStep(db, undefined);
    await expect.poll(() => exists(`media/${NAMED}`), { timeout: 8000 }).toBe(true);
  });

  it("mit demselben Format am Ort ist nach einem Job Schluss", { timeout: 30_000 }, async () => {
    named("a", "b");
    named("b");
    await start();
    await write(`a/${REL}.mkv`);
    await expect.poll(() => watched().length, { timeout: 12_000 }).toBe(2);
    await jobs.idle();
    await staysAt(2);
    expect(await exists(`b/${NAMED}`)).toBe(true);
  });

  it.each([
    ["Verschieben", "move"],
    ["Kopieren", "copy"],
  ] as const)("zwei, die sich gegenseitig beliefern, enden nach einer Runde: %s", { timeout: 30_000 }, async (_, action) => {
    named("a", "b", { action });
    named("b", "a", { action });
    await start();
    await write(`a/${REL}.mkv`);
    await expect.poll(() => exists(`a/${NAMED}`), { timeout: 12_000 }).toBe(true);
    await jobs.idle();
    await staysAt(2);
    expect(jobsOf()).toEqual(["a", "b"]);
  });
});
