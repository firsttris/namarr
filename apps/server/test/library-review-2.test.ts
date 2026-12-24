import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, createJob, type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { firstSteps } from "~/server/first-steps.server";
import { JobService } from "~/server/jobs.server";
import { libraryReport, startCheck } from "~/server/library-check.server";

let tmp: string;
let db: Db;
let jobs: JobService;
const provider = new DemoProvider();
const lib = (...p: string[]) => path.join(tmp, "lib", ...p);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review2-")));
  db = openDatabase(":memory:");
  await fs.mkdir(lib());
  await fs.mkdir(path.join(tmp, "dl"));
  setSettings(db, {
    folders: [
      { path: lib(), name: "lib", kind: "movies", default: true },
      { path: lib(), name: "lib", kind: "series", default: true },
      { path: path.join(tmp, "dl"), name: "dl", kind: "folder" },
    ],
  });
  const log = { info: () => {}, error: () => {} };
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log, notify: async () => {} });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function put(file: string, content = file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}
async function run(source: string, match?: { id: string; kind: "movie" }) {
  const job = await jobs.create({
    paths: [source],
    config: { mode: "media", action: "test", conflictPolicy: "skip", targets: { movie: lib() } },
  });
  await jobs.idle();
  const item = allItems(db, job.id)[0]!;
  await jobs.updateItem(item.id, { match, approve: true });
  await jobs.executeNow(job.id, { action: "move", conflictPolicy: "overwrite" });
  return allItems(db, job.id)[0]!;
}

it("nach einem falschen Treffer ist die Sicherung die letzte Kopie des ersetzten Films und bleibt", async () => {
  // Dune is in the library; a file that really is The Matrix was taken for Dune and replaced it
  const first = await run(await put(path.join(tmp, "dl", "Dune.2021.1080p.mkv"), "der echte Film Dune"));
  const wrong = await run(await put(path.join(tmp, "dl", "Dune.2021.720p.mkv"), "in Wahrheit The Matrix"));
  expect(wrong.targetPath).toBe(first.targetPath);
  // The user gives it the right name: Dune now exists only as the backup
  const right = await run(wrong.targetPath!, { id: "603", kind: "movie" });
  expect(path.basename(right.targetPath!)).toContain("Matrix");
  const [backup] = await listBackups(db);
  expect(await fs.readFile(backup!.path, "utf8")).toBe("der echte Film Dune");
  await jobs.deleteBackups({ olderThanDays: 0 });
  expect(await fs.readFile(backup!.path, "utf8").catch(() => "gelöscht")).toBe("der echte Film Dune");
});

it("Gegenprobe: derselbe Film unter neuem Namen ersetzt die Sicherung weiterhin", async () => {
  await run(await put(path.join(tmp, "dl", "Dune.2021.1080p.mkv"), "alt"));
  const second = await run(await put(path.join(tmp, "dl", "Dune.2021.720p.mkv"), "neu"));
  const job = await jobs.create({
    paths: [second.targetPath!],
    config: { mode: "media", action: "test", conflictPolicy: "skip", template: { movie: "Anders/{n}" }, targets: { movie: lib() } },
  });
  await jobs.idle();
  await jobs.approve(allItems(db, job.id).map((i) => i.id));
  await jobs.executeNow(job.id, { action: "move" });
  expect(allItems(db, job.id)[0]).toMatchObject({ state: "done" });
  expect(await listBackups(db)).toMatchObject([{ replaced: true }]);
});

it("eine Folge, deren Titel auf „-Interview“ endet, ist kein Extra und fehlt nicht", async () => {
  for (const n of [1, 2, 3, 4, 5]) await put(lib(`Dark (2017)/Season 01/Dark (2017) - S01E0${n}.mkv`));
  await put(lib("Dark (2017)/Season 01/Dark (2017) - S01E06 - Das Blind-Interview.mkv"));
  const rt = { db, jobs, provider: () => provider };
  const job = await startCheck(rt, lib());
  await jobs.idle();
  expect(await libraryReport(rt, job.id)).toMatchObject({ files: 6, unsure: 0, missing: { shown: [] } });
});

it("nach vielen Prüfungen kommen die ersten Schritte nicht wieder", () => {
  const config = { mode: "media", action: "test", conflictPolicy: "skip" } as const;
  createJob(db, { sourcePaths: ["/dl"], config });
  for (let i = 0; i < 50; i++) createJob(db, { sourcePaths: [lib()], config: { ...config, check: lib() } });
  expect(firstSteps({ db, env: { demo: false } })).toBeNull();
});
