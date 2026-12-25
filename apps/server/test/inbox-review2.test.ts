import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, getItem, type JobConfig, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as commands from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";

/** The next look at this file takes until `release`, like on a slow network drive. */
const slow = vi.hoisted(() => ({ file: "", reached: () => {}, passed: Promise.resolve() }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const stat = async (file: string, ...rest: []) => {
    if (file === slow.file) {
      slow.file = "";
      slow.reached();
      await slow.passed;
    }
    return real.stat(file, ...rest);
  };
  return { ...real, stat, default: { ...real, stat } };
});

type Deps = ConstructorParameters<typeof JobService>[0];
let tmp: string;
let db: Db;
let jobs: JobService;
const rt = () => ({ db, jobs }) as unknown as Runtime;
const service = (deps: Partial<Deps> = {}) =>
  new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
    ...deps,
  });
const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-inbox-review-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = service();
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

/** One watch job over `source`; its files wait in the inbox. */
async function waiting(source: string, files: string[], extra: Partial<JobConfig> = {}) {
  for (const f of files) {
    await fs.mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
    await fs.writeFile(path.join(tmp, f), f);
  }
  const config: JobConfig = {
    mode: "media",
    preset: "jellyfin",
    action: "move",
    conflictPolicy: "skip",
    targetRoot: path.join(tmp, "media"),
    alwaysReview: true,
    ...extra,
  };
  const job = await jobs.create({ paths: [path.join(tmp, source)], config, kind: "watch" });
  await jobs.idle();
  return allItems(db, job.id);
}
const ep = (show: string, code: string) => `${show}.${code}.German.DL.1080p.WEB.h264-GRP.mkv`;

describe("Eingang: Ignorieren auf einem langsamen Laufwerk", () => {
  it("was währenddessen freigegeben und umbenannt wurde, bleibt erledigt", async () => {
    const [approved, ignored] = await waiting("one", [`one/${ep("Severance", "S02E01")}`, `one/${ep("Severance", "S02E02")}`]);
    let release = () => {};
    slow.passed = new Promise<void>((r) => {
      release = r;
    });
    const reached = new Promise<void>((r) => {
      slow.reached = r;
    });
    slow.file = ignored!.sourcePath;
    const ignoring = commands.ignoreInbox(rt(), { itemIds: [ignored!.id] });
    await reached;
    expect(await commands.approveInbox(rt(), { itemIds: [approved!.id] })).toEqual({ approved: 1, done: 1 });
    release();
    await ignoring;
    expect(await exists(approved!.sourcePath)).toBe(false);
    expect(getItem(db, approved!.id)!.state).toBe("done");
    expect(getItem(db, ignored!.id)).toMatchObject({ excluded: true, state: "skipped" });
  });
});

it("neue Einstellungen, während eine Datei geändert wird: am Ende passen alle Namen zu den neuen", async () => {
  const items = await waiting("dl", [`dl/${ep("Severance", "S02E01")}`, `dl/${ep("Severance", "S02E02")}`]);
  let release = () => {};
  slow.passed = new Promise((r) => {
    release = r;
  });
  const reached = new Promise<void>((r) => {
    slow.reached = r;
  });
  slow.file = items[0]!.sourcePath;
  const change = jobs.updateItem(items[1]!.id, { approve: true });
  await reached;
  await jobs.recompute(items[0]!.jobId, { template: { episode: "neu {s00e00}" } });
  release();
  await change;
  expect(allItems(db, items[0]!.jobId).map((i) => path.basename(i.targetPath!))).toEqual(["neu S02E01.mkv", "neu S02E02.mkv"]);
});
