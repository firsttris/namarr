import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, inboxGroups, inboxIdsFrom, inboxShares, listLibraryFiles, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_APPROVE } from "~/lib/constants";
import { localizeIn } from "~/lib/i18n";
import { approveInbox } from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { startCheck } from "~/server/library-check.server";
import type { Runtime } from "~/server/runtime.server";

// The demo's Severance: season 2 has 10 episodes of 50 minutes.
let tmp: string;
let db: Db;
let jobs: JobService;
/** Minutes by file name; unnamed files run as long as an episode. */
let minutes: (name: string) => number | undefined;
const probe = vi.fn(async (file: string) => {
  const m = minutes(path.basename(file));
  return { resolution: "1080p", videoCodec: "H.264", audio: [], duration: m === undefined ? undefined : m * 60 };
});
const log = { info() {}, warn() {}, error() {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-doubt-")));
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: path.join(tmp, "lib"), name: "lib", kind: "series", default: true },
    ],
  });
  jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, probe, notifyInbox: async () => {} });
  minutes = () => 50;
  probe.mockClear();
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const name = (e: number, more = "") => `Severance.S02E${String(e).padStart(2, "0")}${more}.1080p.WEB.h264-GRP.mkv`;
const episodes = (n: number) => Array.from({ length: n }, (_, i) => name(i + 1));

async function run(names: string[], kind: "manual" | "watch" = "manual", dir = "in") {
  await fs.mkdir(path.join(tmp, dir), { recursive: true });
  for (const n of names) await fs.writeFile(path.join(tmp, dir, n), n);
  const job = await jobs.create({
    paths: [path.join(tmp, dir)],
    kind,
    config: { mode: "media", preset: "kodi", action: "move", conflictPolicy: "skip", targetRoot: path.join(tmp, "lib") },
  });
  await jobs.idle();
  const items = () => allItems(db, job.id).sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  return { job, items };
}
const states = (items: { state: string }[]) => [...new Set(items.map((i) => i.state))];
const said = (item: { reasons: string[] }) => localizeIn(item.reasons[0]!, "en");

describe("eine Staffel mit zweifelhaften Nummern", () => {
  it("wartet ganz, wenn jede Datei zwei Folgen lang ist, mit einem Grund für alle", async () => {
    minutes = () => 100;
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["needs_review"]);
    expect(new Set(items().map(said)).size).toBe(1);
    expect(said(items()[0]!)).toContain("5 of 5 files run about 2 times as long");
    expect(items().every((i) => i.confidence <= 0.85)).toBe(true);
  });

  it("läuft nach der Bestätigung, die nur für diesen Stand gilt", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5));
    await jobs.approve(items().map((i) => i.id));
    expect(states(items())).toEqual(["ready"]);
    await jobs.recompute(job.id);
    expect(states(items())).toEqual(["ready"]);
    // Another state of the season: one file less
    await jobs.updateItem(items()[4]!.id, { excluded: true });
    expect(states(items().slice(0, 4))).toEqual(["needs_review"]);
  });

  it("läuft aus dem überwachten Ordner nie von selbst, auch nicht ab einer Sicherheit", async () => {
    minutes = () => 100;
    const { items } = await run(episodes(5), "watch");
    expect(states(items())).toEqual(["needs_review"]);
    expect(inboxIdsFrom(db, 0)).toHaveLength(5);
    // Not counted as sure, on the start page and in the inbox
    expect(inboxGroups(db, AUTO_APPROVE).sure).toBe(0);
    expect(inboxShares(db, AUTO_APPROVE)).toEqual({ sure: 0, check: 5, unmatched: 0 });
    const rt = { db, jobs, log } as unknown as Runtime;
    expect(await approveInbox(rt, { minConfidence: AUTO_APPROVE })).toEqual({ approved: 0, done: 0 });
    expect(states(items())).toEqual(["needs_review"]);
    // Named one by one, the user has decided
    expect(await approveInbox(rt, { itemIds: items().map((i) => i.id) })).toEqual({ approved: 5, done: 5 });
  });

  it("lässt sich der Reihe nach als Doppelfolgen nummerieren, als Vorschlag", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5));
    expect(said(items()[0]!)).toContain("The source lists 10 episodes, exactly 2 per file");
    await jobs.numberInOrder(job.id, items()[0]!.id);
    expect(items().map((i) => /S02E\d\d-E\d\d|2x\d\d-\d\d/.exec(path.basename(i.targetPath!))?.[0])).toEqual([
      "2x01-02",
      "2x03-04",
      "2x05-06",
      "2x07-08",
      "2x09-10",
    ]);
    expect(states(items())).toEqual(["needs_review"]);
    expect(await fs.readdir(path.join(tmp, "in"))).toHaveLength(5);
    await jobs.approve(items().map((i) => i.id));
    await jobs.executeNow(job.id);
    expect(states(items())).toEqual(["done"]);
  });

  it("der Vorschlag wartet auch bei niedriger Schwelle auf die Bestätigung", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(5), "watch");
    db.$client.run("UPDATE jobs SET config_json = json_set(config_json, '$.autoThreshold', 0.5)");
    await jobs.numberInOrder(job.id, items()[0]!.id);
    expect(states(items())).toEqual(["needs_review"]);
    const rt = { db, jobs, log } as unknown as Runtime;
    expect(await approveInbox(rt, { minConfidence: AUTO_APPROVE })).toEqual({ approved: 0, done: 0 });
  });

  it("bietet das nur an, wenn die Folgen der Quelle genau aufgehen", async () => {
    minutes = () => 100;
    const { job, items } = await run(episodes(4));
    expect(said(items()[0]!)).not.toContain("exactly");
    await expect(jobs.numberInOrder(job.id, items()[0]!.id)).rejects.toThrow();
  });

  it("eine normale Staffel läuft wie bisher", async () => {
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["ready"]);
  });

  it("ohne Laufzeiten wird nichts gesagt", async () => {
    minutes = () => undefined;
    const { items } = await run(episodes(5));
    expect(states(items())).toEqual(["ready"]);
  });

  it("von einer großen Staffel werden nur wenige Dateien gelesen, und jede nur einmal", async () => {
    const { job } = await run(episodes(10));
    const first = probe.mock.calls.length;
    expect(first).toBeLessThanOrEqual(4);
    await jobs.recompute(job.id);
    expect(probe).toHaveBeenCalledTimes(first);
  });
});

describe("Teile", () => {
  const two = [name(1, ".cd1"), name(1, ".cd2")];
  it("ganze Folgen auf einer Nummer werden nie still cd1 und cd2", async () => {
    const { items } = await run(two, "watch");
    expect(states(items())).toEqual(["needs_review"]);
    expect(said(items()[0]!)).toContain("parts");
  });
  it("echte Teile bleiben", async () => {
    minutes = () => 25;
    const { items } = await run(two);
    expect(states(items())).toEqual(["ready"]);
    expect(items().map((i) => path.basename(i.targetPath!))).toEqual([expect.stringContaining("cd1"), expect.stringContaining("cd2")]);
  });
});

describe("Mediathek", () => {
  it("behält abgelegte Dateien mit Zweifel und weist an der Staffel darauf hin", async () => {
    minutes = () => 100;
    const dir = path.join(tmp, "lib", "Severance (2022)", "Season 02");
    await fs.mkdir(dir, { recursive: true });
    for (const n of episodes(3)) await fs.writeFile(path.join(dir, n), n);
    const job = await startCheck({ db, jobs } as unknown as Runtime, path.join(tmp, "lib"));
    await jobs.idle();
    const library = new LibraryService({ db, jobs, bus: new EventBus(), log, provider: () => new DemoProvider() } as never);
    await library.syncFromCheckJob(job.id);
    const files = listLibraryFiles(db);
    expect(files).toHaveLength(3);
    // No doubtful name is offered as the right one
    expect(files.map((f) => f.wrongTarget)).toEqual([null, null, null]);
    // What the inspector reads in the background
    db.$client.run(`UPDATE library_files SET media_json = '{"size":1,"mtime":1,"audio":[],"subtitles":[],"duration":6000}'`);
    const [title] = library.listOverview();
    expect(library.getTitleDetail(title!.id)!.doubtful).toEqual([{ season: 2, files: 3, long: 3, times: 2, parts: 0 }]);
  });
});
