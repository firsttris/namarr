import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, listOperations, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

/** Called once right after a video got its new name. */
const drive = vi.hoisted(() => ({ goes: undefined as (() => Promise<void>) | undefined, other: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      if (drive.other && path.dirname(from).endsWith("/dl")) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      await real.rename(from, to);
      const { goes } = drive;
      if (!goes || !String(to).endsWith(".mkv")) return;
      drive.goes = undefined;
      await goes();
    },
    // Between two drives the move ends with deleting the source
    rm: async (file: string, options?: object) => {
      await real.rm(file, options);
      const { goes } = drive;
      if (!drive.other || !goes || !file.endsWith(".mkv")) return;
      drive.goes = undefined;
      await goes();
    },
  };
  return { ...mocked, default: mocked };
});

let tmp: string;
let db: Db;
let jobs: JobService;
const VIDEO = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv";
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-drive-")));
  await fs.mkdir(path.join(tmp, "root/dl"), { recursive: true });
  await fs.writeFile(path.join(tmp, "root/dl", VIDEO), "video");
  await fs.writeFile(path.join(tmp, "root/dl", VIDEO.replace(".mkv", ".de.srt")), "subtitle");
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: path.join(tmp, "root"), name: "root", kind: "folder" }] });
  const quiet = { info: () => {}, error: () => {} };
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: quiet,
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const files = async () => (await fs.readdir(path.join(tmp, "root"), { recursive: true })).filter((f) => /\.(mkv|srt)$/.test(f)).sort();

it("verschwindet das Laufwerk gleich nach dem Umbenennen, steht es im Verlauf und lässt sich rückgängig machen", async () => {
  const before = await files();
  const job = await jobs.create({
    paths: [path.join(tmp, "root/dl")],
    config: {
      mode: "media",
      preset: "jellyfin",
      action: "move",
      conflictPolicy: "skip",
      targetRoot: path.join(tmp, "root/media"),
      autoThreshold: 0.9,
    },
  });
  await jobs.idle();
  const [item] = allItems(db, job.id);
  drive.goes = () => fs.rename(path.join(tmp, "root"), path.join(tmp, "away"));
  await jobs.executeNow(job.id, { itemIds: [item!.id] });
  await fs.rm(path.join(tmp, "root"), { recursive: true, force: true });
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "root"));

  expect(await files()).not.toEqual(before);
  expect(listOperations(db, { jobId: job.id })).toHaveLength(1);
  // The subtitle could not follow: the entry says so
  expect(allItems(db, job.id)[0]).toMatchObject({ state: "done", error: expect.stringContaining(".srt") });
  expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
  expect(await files()).toEqual(before);
});

it("bleibt vom Laufwerk der Bibliothek nur der leere Einhängepunkt, landet der Untertitel nicht darin", async () => {
  drive.other = true;
  const [media, away] = [path.join(tmp, "root/media"), path.join(tmp, "away")];
  await fs.mkdir(media);
  const job = await jobs.create({
    paths: [path.join(tmp, "root/dl")],
    config: { mode: "media", preset: "jellyfin", action: "move", conflictPolicy: "skip", targetRoot: media, autoThreshold: 0.9 },
  });
  await jobs.idle();
  const [item] = allItems(db, job.id);
  drive.goes = async () => {
    await fs.rename(media, away);
    await fs.mkdir(media);
  };
  await jobs.executeNow(job.id, { itemIds: [item!.id] });
  drive.other = false;
  // The system disk below the mount point; hidden as soon as the drive is back
  expect((await fs.readdir(media, { recursive: true })).filter((f) => f.endsWith(".srt"))).toEqual([]);
  expect(await fs.readdir(path.join(tmp, "root/dl"))).toEqual([VIDEO.replace(".mkv", ".de.srt")]);
  expect(allItems(db, job.id)[0]).toMatchObject({ state: "done", error: expect.stringContaining(".srt") });
  await fs.rm(media, { recursive: true });
  await fs.rename(away, media);
  expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
});
