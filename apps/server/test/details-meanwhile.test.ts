import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, getJob, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

const FOLDER = "{?collection}{collection}/{/}{n} ({y})";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let tmp: string;
let db: Db;
let jobs: JobService;
/** How long the source takes, what it was asked for, what it answers instead, and whether it is set up. */
let wait = 0;
let asked: string[];
let fail: unknown;
let gone: boolean;
let events: { type: string }[];
class Source extends DemoProvider {
  override async details(...a: Parameters<DemoProvider["details"]>) {
    asked.push(`${a[1]}${a[2]?.full ? " full" : ""}`);
    if (wait) await sleep(wait);
    if (fail) throw fail;
    return super.details(...a);
  }
}
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-details-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  wait = 0;
  asked = [];
  fail = undefined;
  gone = false;
  events = [];
  const s = new Source();
  const bus = new EventBus();
  const emit = bus.emit.bind(bus);
  bus.emit = (e) => {
    events.push(e);
    return emit(e);
  };
  jobs = new JobService({
    db,
    bus,
    provider: (_s, c) => (c?.movies && gone ? undefined : s),
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
  await fs.mkdir(path.join(tmp, "dl"));
  await fs.writeFile(path.join(tmp, "dl/The.Matrix.1999.1080p.BluRay.mkv"), "x");
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
async function job(movie: string, kind: "manual" | "watch" = "manual", extra = {}) {
  const j = await jobs.create({
    paths: [path.join(tmp, "dl")],
    kind,
    config: { mode: "media", template: { movie }, action: "move", conflictPolicy: "skip", targetRoot: tmp, ...extra },
  });
  await jobs.idle();
  return j.id;
}
const only = (id: number) => allItems(db, id)[0]!;

describe("Angaben zum Titel laden, und währenddessen passiert etwas", () => {
  it("die spätere Vorlage gewinnt gegen eine frühere, die noch auf die Quelle wartet", async () => {
    const id = await job("{n} ({y})");
    wait = 200;
    const early = jobs.recompute(id, { template: { movie: FOLDER } });
    await sleep(50);
    const late = jobs.recompute(id, { template: { movie: "{n}" } });
    await Promise.all([early, late]);
    expect(getJob(db, id)!.config.template).toEqual({ movie: "{n}" });
    expect(only(id).targetPath).toBe(path.join(tmp, "The Matrix.mkv"));
  });
  it("eine wieder ausgewählte Datei bekommt ihre Angaben auch", async () => {
    await fs.writeFile(path.join(tmp, "dl/Dune.2021.1080p.mkv"), "x");
    const id = await job("{n} ({y})");
    const dune = allItems(db, id).find((i) => i.sourcePath.includes("Dune"))!;
    await jobs.updateItem(dune.id, { excluded: true });
    wait = 150;
    const a = jobs.recompute(id, { template: { movie: "{n} [{imdb}]" } });
    await sleep(40);
    const b = jobs.updateItem(dune.id, { excluded: false });
    await Promise.all([a, b]);
    expect(
      allItems(db, id)
        .map((i) => path.basename(i.targetPath ?? "-"))
        .sort(),
    ).toEqual(["Dune [tt1160419].mkv", "The Matrix [tt0133093].mkv"]);
  });
  it("abgebrochen, während die Angaben laden: nichts wird verschoben", async () => {
    wait = 300;
    const j = await jobs.create({
      paths: [path.join(tmp, "dl")],
      kind: "watch",
      config: { mode: "media", template: { movie: FOLDER }, action: "move", conflictPolicy: "skip", targetRoot: tmp },
    });
    while (!asked.length) await sleep(5);
    expect(jobs.cancel(j.id)).toBe(true);
    await jobs.idle();
    expect({
      stillThere: await fs.exists(path.join(tmp, "dl/The.Matrix.1999.1080p.BluRay.mkv")),
      status: getJob(db, j.id)!.status,
    }).toEqual({ stillThere: true, status: "cancelled" });
  });
  it("404 zählt für IDs, die Reihe wird einmal nachgefragt, dann nie wieder", async () => {
    fail = Object.assign(new Error("gone"), { status: 404 });
    const id = await job("{n}{?imdb} [{imdb}]{/}");
    await jobs.recompute(id, { template: { movie: FOLDER } });
    await jobs.recompute(id);
    await jobs.recompute(id, { template: { movie: "{n}{?imdb} [{imdb}]{/}" } });
    expect(asked).toEqual(["603", "603 full"]);
    expect(only(id).targetPath).toBe(path.join(tmp, "The Matrix.mkv"));
  });
  it("nachholen ohne Quelle: kein Aufruf, keine Meldung, Datei bleibt; dann noAnswer, dann fertig", async () => {
    fail = new Error("fetch failed");
    const id = await job(FOLDER, "watch");
    gone = true;
    asked = [];
    events = [];
    for (let i = 0; i < 5; i++) expect(await jobs.retryUnavailable()).toBe(1);
    expect(asked).toEqual([]);
    expect(only(id).reasons[0]).toContain("detailsNoSource");
    expect(events.filter((e) => e.type === "inbox.added")).toEqual([]);
    expect(getJob(db, id)!.status).not.toBe("matching");
    gone = false;
    await jobs.retryUnavailable();
    expect(asked).toHaveLength(1);
    expect(only(id).reasons[0]).toContain("detailsFailed");
    fail = undefined;
    expect(await jobs.retryUnavailable()).toBe(0);
    await jobs.idle();
    expect(only(id).state).toBe("done");
    expect(await jobs.retryUnavailable()).toBe(0);
  });
});
