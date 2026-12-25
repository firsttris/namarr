import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Action, ConflictPolicy } from "@namarr/core";
import { allItems, type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { recordOperation } from "~/server/job-common.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let root: string;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-other-part-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info() {}, error() {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
  root = path.join(tmp, "media");
  await fs.mkdir(root);
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

type Opt = { policy?: ConflictPolicy; action?: Action; kind?: "manual" | "watch"; execute?: boolean };
async function run(dir: string, names: string[], { policy = "keep-better", action = "copy", kind = "manual", execute = true }: Opt = {}) {
  await fs.mkdir(path.join(tmp, dir), { recursive: true });
  for (const n of names) {
    await fs.mkdir(path.dirname(path.join(tmp, dir, n)), { recursive: true });
    await fs.writeFile(path.join(tmp, dir, n), n);
  }
  const job = await jobs.create({
    paths: [path.join(tmp, dir)],
    kind,
    config: { mode: "media", preset: "plex", action, conflictPolicy: policy, targetRoot: root },
  });
  await jobs.idle();
  if (execute && kind === "manual") await jobs.executeNow(job.id);
  await jobs.idle();
  return { job, item: () => allItems(db, job.id)[0]! };
}
const live = async () => {
  const out: string[] = [];
  for (const e of await fs.readdir(path.join(tmp, "media"), { recursive: true, withFileTypes: true }))
    if (e.isFile() && !e.name.includes("namarr-bak")) out.push(await fs.readFile(path.join(e.parentPath, e.name), "utf8"));
  return out.sort();
};
const n = (x: string, res = "1080p", ext = "mkv") => `Severance.S02E01${x}.German.${res}.WEB.h264-GRP.${ext}`;
const one = n(".T.Teil.1", "720p");
const two = n(".T.Teil.2");

const better = n(".T.Teil.1", "2160p");
const approveAndRun = async (id: number, jobId: number) => {
  await jobs.updateItem(id, { approve: true });
  await jobs.executeNow(jobId);
};

it.each(["overwrite", "keep-better"] as const)(
  "%s: am Ziel liegt Teil 2 aus einem früher angelegten Auftrag: Teil 1 ersetzt ihn nicht ungefragt",
  async (policy) => {
    const early = await run("b", [two], { policy, execute: false });
    await run("a", [one], { policy });
    await jobs.recompute(early.job.id);
    await approveAndRun(early.item().id, early.job.id);
    expect(await live()).toEqual([two]);
    await run("c", [better], { policy });
    expect(await live()).toEqual([two]);
  },
);
it("liegt dort Teil 2 aus einem früher angelegten Auftrag, fragt eine bessere Fassung von Teil 2 nicht", async () => {
  const early = await run("b", [n(".T.Teil.2", "1080p")], { execute: false });
  await run("a", [one]);
  await jobs.recompute(early.job.id);
  await approveAndRun(early.item().id, early.job.id);
  const { item } = await run("c", [n(".T.Teil.2", "2160p")]);
  expect(item().state).toBe("done");
});
it("zwei Fassungen von Teil 2: nach der Freigabe wird nicht endlos gefragt", async () => {
  await run("a", [one]);
  const { job } = await run("b", [two, n(".T.Teil.2", "720p")]);
  const id = allItems(db, job.id).find((i) => i.sourcePath.endsWith(two))!.id;
  const states: string[] = [];
  for (let k = 0; k < 3; k++) {
    await jobs.updateItem(id, { approve: true });
    states.push(`approved: ${allItems(db, job.id).find((i) => i.id === id)!.state}`);
    await jobs.executeNow(job.id);
    const i = allItems(db, job.id).find((i) => i.id === id)!;
    states.push(`${i.state} ${i.conflict} ${i.reasons.map((r) => /(\w+_\w+_\w+)/.exec(r)?.[1])}`);
    if (i.state === "done") break;
  }
  expect(states.at(-1), states.join(" | ")).toMatch(/^done/);
});
it("zwei Fassungen von Teil 2 ohne den anderen Teil am Ziel: die Freigabe reicht", async () => {
  const { job } = await run("b", [two, n(".T.Teil.2", "720p")]);
  const id = allItems(db, job.id).find((i) => i.sourcePath.endsWith(two))!.id;
  await approveAndRun(id, job.id);
  expect(allItems(db, job.id).find((i) => i.id === id)!.state).toBe("done");
});
it("zwei Fassungen von Teil 2, eine ausgeschlossen: die Freigabe reicht", async () => {
  await run("a", [one]);
  const { job } = await run("b", [two, n(".T.Teil.2", "720p")]);
  const items = allItems(db, job.id);
  await jobs.updateItem(items.find((i) => !i.sourcePath.endsWith(two))!.id, { excluded: true });
  const id = items.find((i) => i.sourcePath.endsWith(two))!.id;
  await approveAndRun(id, job.id);
  expect(allItems(db, job.id).find((i) => i.id === id)!.state).toBe("done");
});
it("die Freigabe galt Teil 1; inzwischen liegt dort Teil 3, und der wird nicht ungefragt ersetzt", async () => {
  await run("a", [one]);
  const { job, item } = await run("b", [two]);
  await jobs.updateItem(item().id, { approve: true });
  const third = n(".T.Teil.3", "2160p");
  const c = await run("c", [third], { policy: "overwrite" });
  await approveAndRun(c.item().id, c.job.id);
  expect(await live()).toEqual([third]);
  await jobs.executeNow(job.id, { conflictPolicy: "overwrite" });
  expect(await live()).toEqual([third]);
});
it("ein Ziel von Hand und Freigabe zusammen: danach läuft er", async () => {
  await run("a", [one]);
  const { job, item } = await run("b", [two]);
  const target = item().targetPath!;
  await jobs.updateItem(item().id, { targetPath: target, approve: true });
  await jobs.executeNow(job.id);
  if (item().state !== "done") await approveAndRun(item().id, job.id);
  expect(item().state).toBe("done");
});
it("gleichzeitig freigegeben und neu berechnet: nichts wird ungefragt ersetzt, und eine zweite Freigabe reicht", async () => {
  const { job, item } = await run("b", [two], { execute: false });
  await run("a", [one]);
  await Promise.all([jobs.recompute(job.id), jobs.updateItem(item().id, { approve: true }), jobs.recompute(job.id)]);
  await jobs.executeNow(job.id);
  expect(await live()).toEqual([one]);
  await approveAndRun(item().id, job.id);
  expect(item().state).toBe("done");
});
it("der Untertitel von Teil 2 bleibt, wenn Teil 1 aus einem später angelegten Auftrag kommt", async () => {
  const sub = n(".T.Teil.2", "1080p", "de.srt");
  const early = await run("b", [two, sub], { policy: "overwrite", execute: false });
  await run("a", [n(".T.Teil.1", "720p", "avi")], { policy: "overwrite" });
  await jobs.executeNow(early.job.id);
  await run("c", [n(".T.Teil.1", "2160p", "avi"), n(".T.Teil.1", "2160p", "de.srt")], { policy: "overwrite" });
  expect(await live()).toContain(sub);
});
it("abgekürzte Dateien heißen in jedem Teil gleich: die Freigabe für Teil 1 gilt nicht für Teil 3", async () => {
  const short = (k: number) => `Severance.S02E01.T.Teil.${k}.German.1080p.WEB.h264-GRP/grp-severance-s02e01.mkv`;
  await run("a", [short(1)], { policy: "overwrite" });
  const { job, item } = await run("b", [short(2)], { policy: "overwrite" });
  expect(item().state).toBe("needs_review");
  await jobs.updateItem(item().id, { approve: true });
  const c = await run("c", [short(3)], { policy: "overwrite" });
  await approveAndRun(c.item().id, c.job.id);
  expect(await live()).toEqual([short(3)]);
  await jobs.executeNow(job.id);
  expect(await live()).toEqual([short(3)]);
});
it("Absturz zwischen Video und Untertitel: die Freigabe gilt beim Fortsetzen auch für den Untertitel", async () => {
  await run("a", [one, n(".T.Teil.1", "720p", "de.srt")], { policy: "overwrite" });
  const sub = n(".T.Teil.2", "1080p", "de.srt");
  const { job, item } = await run("b", [two, sub], { policy: "overwrite" });
  await jobs.updateItem(item().id, { approve: true });
  const { sourcePath: from, targetPath } = item();
  const to = targetPath!;
  const backup = `${to}.namarr-bak-1`;
  await fs.rename(to, backup);
  await fs.copyFile(from, to);
  const { ino: inode, size } = await fs.stat(to);
  recordOperation({ db } as never, job.id, item().id, { action: "copy", from, to, size, inode, backup, createdDirs: [] });
  await jobs.executeNow(job.id);
  expect(item().state).toBe("done");
  expect(await live()).toEqual([sub, two].sort());
});
it.each(["copy", "move"] as const)("%s: bloße Zahlen: nach der Freigabe wird nicht endlos gefragt", async (action) => {
  await run("a", [n(".Apollo.1", "720p")], { policy: "overwrite", action });
  const { job, item } = await run("b", [n(".Apollo.2")], { policy: "overwrite", action });
  for (let k = 0; k < 3 && item().state !== "done"; k++) await approveAndRun(item().id, job.id);
  const at = async (d: string) => (await fs.readdir(path.join(tmp, d))).join();
  expect([item().state, item().error, item().reasons.length, await at("a"), await at("b")].join(" | ")).toMatch(/^done/);
});
