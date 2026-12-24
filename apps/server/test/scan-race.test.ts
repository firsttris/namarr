import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { listJobs, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

/** Holds the scan of the second job between listing the folder and reading the file. */
const hook = vi.hoisted(() => ({ before: undefined as ((p: string) => Promise<void>) | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    stat: async (p: string, o?: never) => {
      await hook.before?.(String(p));
      return real.stat(p, o);
    },
  };
});

it("eine Datei, die der laufende Job gerade wegräumt, lässt den nächsten Job des Ordners nicht scheitern", async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-scan-")));
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  const jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info() {}, error() {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
  const dir = path.join(tmp, "dl/pack");
  const file = (n: number) => path.join(dir, `Severance.S02E0${n}.German.DL.1080p.WEB.h264-GRP.mkv`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file(1), "eins");
  const config = {
    mode: "media",
    preset: "jellyfin",
    action: "move",
    conflictPolicy: "skip",
    targetRoot: path.join(tmp, "media"),
    autoThreshold: 0.9,
  } as const;
  const one = await jobs.create({ paths: [dir], config, kind: "manual" });
  await jobs.idle();
  await fs.writeFile(file(2), "zwei");
  // Between listing the folder and reading the file, the first job moves it away (one queue: it has to wait)
  hook.before = async (p) => {
    if (p !== file(1)) return;
    hook.before = undefined;
    await Promise.race([jobs.executeNow(one.id), new Promise((r) => setTimeout(r, 500))]);
  };
  await jobs.create({ paths: [dir], config, kind: "watch" });
  await jobs.idle();
  hook.before = undefined;
  const left = await fs.readdir(dir).catch(() => []);
  await fs.rm(tmp, { recursive: true, force: true });
  expect(left).toEqual([]);
  expect(listJobs(db).map((j) => [j.status, j.error])).toEqual([
    ["done", null],
    ["done", null],
  ]);
});
