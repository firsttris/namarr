import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { orderMoves } from "@namarr/core";
import {
  allItems,
  backupDatabase,
  createJob,
  type Db,
  dailyBackup,
  findDoneItemByTarget,
  insertItems,
  openDatabase,
  setSettings,
  updateItem,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { crossSiteRefusal } from "~/server/auth.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { notificationRequest } from "~/server/notify.server";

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

const rules = (...p: [string, string][]) => p.map(([find, replace]) => ({ type: "replace", find, replace }));
const shift3 = rules(["E03", "E04"], ["E02", "E03"], ["E01", "E02"]);
const make = async (
  r: unknown[],
  conflictPolicy: "skip" | "overwrite" | "suffix" | "keep-better",
  action: "test" | "rename" | "move" | "copy" = "test",
) => {
  const job = await jobs.create({ paths: [path.join(tmp, "dl")], config: { mode: "rules", rules: r as never, action, conflictPolicy } });
  await jobs.idle();
  return job;
};
const dl = async () => {
  const out: Record<string, string> = {};
  for (const n of (await fs.readdir(path.join(tmp, "dl"))).sort())
    out[n.replace(/bak-\d+/, "bak")] = await fs.readFile(path.join(tmp, "dl", n), "utf8");
  return out;
};
const three = async () => {
  for (const n of ["E01", "E02", "E03"]) await touch(`dl/${n}.mkv`, `Inhalt ${n}`);
};
const item = (id: number, n: string) => allItems(db, id).find((i) => i.sourcePath.endsWith(`${n}.mkv`))!;

it("Testlauf mit overwrite lässt verschobene Dateien bereit", async () => {
  await three();
  const job = await make(shift3, "overwrite");
  await jobs.executeNow(job.id, { action: "test" });
  expect(allItems(db, job.id).map((i) => [i.state, i.error])).toEqual(Array(3).fill(["ready", null]));
});
it("Testlauf und dann Umbenennen", async () => {
  await three();
  const job = await make(shift3, "overwrite");
  await jobs.executeNow(job.id, { action: "test" });
  await jobs.executeNow(job.id, { action: "rename" });
  expect(await dl()).toEqual({ "E02.mkv": "Inhalt E01", "E03.mkv": "Inhalt E02", "E04.mkv": "Inhalt E03" });
});
it("Testlauf mit skip meldet keinen Konflikt für frei werdende Namen", async () => {
  await three();
  const job = await make(shift3, "skip");
  await jobs.executeNow(job.id, { action: "test" });
  expect(allItems(db, job.id).map((i) => i.reasons.at(-1))).toEqual(Array(3).fill(item(job.id, "E03").reasons.at(-1)));
});
it.each(["overwrite", "keep-better"] as const)("Teillauf (%s) ersetzt keine nicht gewählte Datei des Jobs", async (p) => {
  await three();
  await touch("dl/E01.mkv", "Inhalt E01 viel groesser");
  const job = await make(shift3, p);
  expect(item(job.id, "E01").conflict).toBeNull();
  await jobs.executeNow(job.id, { action: "rename", itemIds: [item(job.id, "E01").id] });
  expect((await dl())["E02.mkv"]).toBe("Inhalt E02");
});
it("nach dem Teillauf bekommt der Rest die richtigen Inhalte", async () => {
  await three();
  const job = await make(shift3, "overwrite");
  await jobs.executeNow(job.id, { action: "rename", itemIds: [item(job.id, "E01").id] });
  await jobs.executeNow(job.id, { action: "rename" });
  expect((await dl())["E03.mkv"]).toBe("Inhalt E02");
});
it("ganzer Lauf: eine Datei, die auf Prüfung wartet, wird nicht ersetzt", async () => {
  for (const n of ["A", "E02", "E03"]) await touch(`dl/${n}.mkv`, `Inhalt ${n}`);
  const job = await make(rules(["A", "E04"], ["E03", "E04"], ["E02", "E03"]), "overwrite");
  expect(allItems(db, job.id).map((i) => [path.basename(i.sourcePath), i.state, i.conflict])).toEqual([
    ["A.mkv", "needs_review", "duplicate"],
    ["E02.mkv", "ready", "exists"],
    ["E03.mkv", "needs_review", "duplicate"],
  ]);
  await jobs.executeNow(job.id, { action: "rename" });
  expect((await dl())["E03.mkv"]).toBe("Inhalt E03");
});
it("Kette vor einem belegten Namen: Vorschau sagt, was der Lauf tut", async () => {
  await three();
  const job = await make(shift3, "skip");
  // appears later, no file of the job
  await touch("dl/E04.mkv", "fremd");
  await jobs.recompute(job.id);
  const before = ["E01", "E02", "E03"].map((n) => item(job.id, n).conflict);
  await jobs.executeNow(job.id, { action: "rename" });
  const states = ["E01", "E02", "E03"].map((n) => item(job.id, n).state);
  expect({ before, states }).toEqual({ before: ["exists", "exists", "exists"], states: ["skipped", "skipped", "skipped"] });
});
it("Kopieren mit overwrite lässt die Originale, oder die Vorschau warnt", async () => {
  await three();
  const job = await make(shift3, "overwrite");
  const warned = item(job.id, "E01").conflict !== null;
  await jobs.executeNow(job.id, { action: "copy" });
  if (!warned) expect(await dl()).toMatchObject({ "E01.mkv": "Inhalt E01", "E02.mkv": "Inhalt E02", "E03.mkv": "Inhalt E03" });
});
it("groß/klein: Reihenfolge wie auf einer Platte ohne Unterschied", () => {
  const items = [
    { from: "/d/E01.mkv", to: "/d/e02.mkv" },
    { from: "/d/E02.mkv", to: "/d/e03.mkv" },
  ];
  expect(orderMoves(items, (i) => [i]).map((i) => i.from)).toEqual(["/d/E02.mkv", "/d/E01.mkv"]);
});
it("jobs-Token wird wie jeder Token nicht als fremde Seite abgewiesen", () => {
  const req = () =>
    new Request("http://namarr:8420/api/jobs", {
      method: "POST",
      headers: { origin: "http://qbittorrent:8080", authorization: "Bearer nm_x" },
    });
  expect(crossSiteRefusal(req(), "token")).toBeUndefined();
  expect(crossSiteRefusal(req(), "jobs-token")).toBeUndefined();
});
it("Kürzen zerteilt kein Emoji", () => {
  const r = notificationRequest({ kind: "discord", url: "https://discord.com/x" }, `${"a".repeat(1998)}😀bbb`);
  expect(JSON.parse(r.init.body as string).content as string).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});
it("Kopie der Datenbank nach get() mit mehreren Zeilen", async () => {
  const file = path.join(tmp, "x.sqlite");
  const d = openDatabase(file);
  const job = createJob(d, {
    sourcePaths: ["/a"],
    config: { mode: "rules", action: "test", conflictPolicy: "skip" },
    kind: "manual",
    watchFolderId: null,
  } as never);
  const rows = insertItems(
    d,
    [1, 2, 3].map((n) => ({ jobId: job.id, sourcePath: `/a/${n}`, targetPath: "/b/x", state: "done" as const })),
  );
  findDoneItemByTarget(d, "/b/x");
  const copy = backupDatabase(d.$client, file, "daily");
  updateItem(d, rows[0]!.id, { matchJson: null, error: "e" });
  expect(findDoneItemByTarget(d, "/b/x")?.id).toBe(rows[2]!.id);
  const [r] = d.$client.query("PRAGMA wal_checkpoint(TRUNCATE)").all() as { busy: number }[];
  expect(r!.busy).toBe(0);
  const c = openDatabase(copy);
  expect(allItems(c, job.id).length).toBe(3);
});

it("verschwundene Datei: ihr Name ist frei, die Kette läuft weiter", async () => {
  await three();
  const job = await make(shift3, "overwrite");
  await fs.rm(path.join(tmp, "dl/E03.mkv"));
  await jobs.executeNow(job.id, { action: "rename" });
  expect(await dl()).toEqual({ "E02.mkv": "Inhalt E01", "E03.mkv": "Inhalt E02" });
});

it("Uhr war einmal falsch: trotzdem nur eine Kopie am Tag", () => {
  const file = path.join(tmp, "x.sqlite");
  const d = openDatabase(file);
  dailyBackup(d.$client, file, new Date("2031-01-01T00:00:00Z"));
  expect(dailyBackup(d.$client, file, new Date("2026-12-25T00:00:00Z"))).toBeDefined();
  expect(dailyBackup(d.$client, file, new Date("2026-12-25T06:00:00Z"))).toBeUndefined();
});
it("Rest eines abgebrochenen Kopierens verschwindet", async () => {
  const file = path.join(tmp, "x.sqlite");
  const d = openDatabase(file);
  await touch("backups/namarr-daily-20261224-000000.db.part");
  dailyBackup(d.$client, file);
  expect((await fs.readdir(path.join(tmp, "backups"))).filter((n) => n.endsWith(".part"))).toEqual([]);
});

it("viele zufällige Vertauschungen: nie ein falscher Inhalt, und die Rücknahme stellt alles wieder her", async () => {
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const snap = async (dir: string) => {
    const out: Record<string, string> = {};
    for (const n of (await fs.readdir(dir)).sort()) out[n] = await fs.readFile(path.join(dir, n), "utf8");
    return out;
  };
  for (let round = 0; round < 60; round++) {
    const dir = path.join(tmp, `f${round}`);
    for (const n of ["Aaa", "Bbb", "Ccc", "Ddd", "Eee"]) {
      await touch(`f${round}/${n}.mkv`, `${n}${"x".repeat(random(5))}`);
      if (random(2)) await touch(`f${round}/${n}.de.srt`, `sub ${n}`);
    }
    const start = await snap(dir);
    const policy = (["skip", "overwrite", "suffix", "keep-better"] as const)[round % 4]!;
    const job = await jobs.create({
      paths: [dir],
      config: { mode: "media", action: random(2) ? "rename" : "move", conflictPolicy: policy },
    });
    await jobs.idle();
    const names = ["Aaa", "Bbb", "Ccc", "Ddd", "Eee", "Ggg", "Hhh"];
    for (const i of allItems(db, job.id))
      await jobs.updateItem(i.id, { targetPath: path.join(dir, `${names.splice(random(names.length), 1)[0]}.mkv`) });
    await jobs.executeNow(job.id);
    const after = await snap(dir);
    expect(Object.values(after).sort()).toEqual(Object.values(start).sort());
    for (const i of allItems(db, job.id).filter((i) => i.state === "done"))
      expect(after[path.basename(i.targetPath!)]).toBe(start[path.basename(i.sourcePath)]);
    expect((await jobs.undo({ jobId: job.id })).failed).toEqual([]);
    expect(await snap(dir)).toEqual(start);
  }
}, 60_000);

const caseSensitive = async () => {
  await touch("cs/a");
  return !(await fs.stat(path.join(tmp, "cs/A")).catch(() => null));
};
it.each([
  ["E01", "e01"],
  ["e01", "E01"],
])("ausgeschlossene Datei %s wird nicht durch %s ersetzt", async (keep, move) => {
  expect(await caseSensitive()).toBe(true);
  await touch(`dl/${keep}.mkv`, "bleibt");
  await touch(`dl/${move}.mkv`, "zieht um");
  const job = await make(rules([move, keep]), "overwrite");
  const all = allItems(db, job.id);
  await jobs.updateItem(all.find((i) => path.basename(i.sourcePath) === `${keep}.mkv`)!.id, { excluded: true });
  await jobs.executeNow(job.id, { action: "rename" });
  expect((await dl())[`${keep}.mkv`]).toBe("bleibt");
});
it("Vorschau zeigt den belegten Namen auch, wenn eine Datei anderer Schreibung wegzieht", async () => {
  const a = await touch("dl/E01.mkv", "job");
  const x = await touch("dl/X.mkv", "x");
  await touch("dl/e01.mkv", "fremd");
  const job = await jobs.create({
    paths: [a, x],
    config: { mode: "rules", rules: rules(["E01", "E02"], ["X", "e01"]) as never, action: "rename", conflictPolicy: "overwrite" },
  });
  await jobs.idle();
  expect(item(job.id, "X").targetPath).toBe(path.join(tmp, "dl/e01.mkv"));
  expect(item(job.id, "X").conflict).toBe("exists");
});
it.each(["overwrite", "skip"] as const)(
  "zwei Videos mit gleichem Untertitel-Ziel (%s): Vorschau sagt es, kein Untertitel wird ersetzt",
  async (p) => {
    for (const n of ["A.mkv", "B.avi", "A.de.srt", "B.de.srt"]) await touch(`dl/${n}`, `Inhalt ${n}`);
    const job = await make(rules(["A", "Film"], ["B", "Film"]), p);
    const items = allItems(db, job.id);
    const shown = items.some((i) => i.conflict || i.state !== "ready");
    await jobs.executeNow(job.id, { action: "rename" });
    const left = Object.entries(await dl());
    expect([shown, left.some(([n, c]) => n.endsWith(".srt") && !n.includes("bak") && c === "Inhalt A.de.srt")]).toEqual([true, true]);
  },
);
