import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let jobs: JobService;
const log = { info: () => {}, error: () => {} };
const touch = async (rel: string, c = rel) => {
  const f = path.join(tmp, rel);
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, c);
  return f;
};
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-zz-")));
  db = openDatabase(":memory:");
  await fs.mkdir(path.join(tmp, "media"));
  await fs.mkdir(path.join(tmp, "dl"));
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: path.join(tmp, "media"), name: "tv", kind: "series", default: true },
    ],
  });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const shift = [
  { type: "replace", find: "E03", replace: "E04" },
  { type: "replace", find: "E02", replace: "E03" },
  { type: "replace", find: "E01", replace: "E02" },
];
for (const policy of ["skip", "overwrite"] as const)
  it(`Regel-Modus, Folgen um eins verschieben (${policy})`, async () => {
    for (const n of ["E01", "E02", "E03"]) await touch(`dl/${n}.mkv`, `Inhalt ${n}`);
    const job = await jobs.create({
      paths: [path.join(tmp, "dl")],
      config: { mode: "rules", rules: shift as never, action: "rename", conflictPolicy: policy },
    });
    await jobs.idle();
    // Only the last one takes a new name, and nothing stands in the way of the others
    expect(allItems(db, job.id).map((i) => i.conflict)).toEqual([null, null, null]);
    await jobs.executeNow(job.id);
    const out: Record<string, string> = {};
    for (const n of (await fs.readdir(path.join(tmp, "dl"))).sort())
      out[n.replace(/bak-\d+/, "bak")] = await fs.readFile(path.join(tmp, "dl", n), "utf8");
    expect(out).toEqual({ "E02.mkv": "Inhalt E01", "E03.mkv": "Inhalt E02", "E04.mkv": "Inhalt E03" });
  });

it("Undo stellt nach dem Verschieben mit overwrite alles wieder her", async () => {
  for (const n of ["E01", "E02", "E03"]) await touch(`dl/${n}.mkv`, `Inhalt ${n}`);
  const job = await jobs.create({
    paths: [path.join(tmp, "dl")],
    config: { mode: "rules", rules: shift as never, action: "rename", conflictPolicy: "overwrite" },
  });
  await jobs.idle();
  await jobs.executeNow(job.id);
  const r = await jobs.undo({ jobId: job.id });
  const out: Record<string, string> = {};
  for (const n of (await fs.readdir(path.join(tmp, "dl"))).sort()) out[n] = await fs.readFile(path.join(tmp, "dl", n), "utf8");
  expect({ failed: r.failed, out }).toEqual({
    failed: [],
    out: { "E01.mkv": "Inhalt E01", "E02.mkv": "Inhalt E02", "E03.mkv": "Inhalt E03" },
  });
});

it.each(["overwrite", "skip"] as const)("im Kreis getauschte Namen (%s): keine Datei bekommt den Inhalt einer anderen", async (policy) => {
  await touch("dl/A.mkv", "Inhalt A");
  await touch("dl/B.mkv", "Inhalt B");
  const rules = [
    { type: "replace", find: "A", replace: "X" },
    { type: "replace", find: "B", replace: "A" },
    { type: "replace", find: "X", replace: "B" },
  ];
  const job = await jobs.create({
    paths: [path.join(tmp, "dl")],
    config: { mode: "rules", rules: rules as never, action: "rename", conflictPolicy: policy },
  });
  await jobs.idle();
  expect(allItems(db, job.id).map((i) => i.conflict)).toEqual(["exists", "exists"]);
  await jobs.executeNow(job.id);
  expect(allItems(db, job.id).map((i) => i.state)).toEqual(Array(2).fill(policy === "skip" ? "skipped" : "failed"));
  expect(await fs.readFile(path.join(tmp, "dl/A.mkv"), "utf8")).toBe("Inhalt A");
  expect(await fs.readFile(path.join(tmp, "dl/B.mkv"), "utf8")).toBe("Inhalt B");
});
