import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createJob, type Db, insertItems, insertOperation, listActionHistory, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { prepareUndo, runPreparedUndo } from "~/server/history.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let rt: Parameters<typeof prepareUndo>[0];
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-history-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  const jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, notify: async () => {} });
  rt = { db, jobs, preparedUndos: new Map() } as never;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const at = (name: string) => path.join(tmp, name);
const there = (name: string) =>
  fs.stat(at(name)).then(
    () => true,
    () => false,
  );
/** A move namarr made: the file lies at `to`, the history says it came from `from`. */
async function moved(from: string, to: string, action = "move") {
  await fs.mkdir(path.dirname(at(to)), { recursive: true });
  if (!(await there(to))) await fs.writeFile(at(to), to);
  const stat = await fs.stat(at(to));
  // A download is told by its content
  const digest =
    action === "download"
      ? createHash("sha256")
          .update(await fs.readFile(at(to)))
          .digest("hex")
      : undefined;
  return insertOperation(db, { action, fromPath: at(from), toPath: at(to), size: stat.size, inode: stat.ino, digest }).id;
}

/** The times of a subtitle changed later: the old file is kept as a backup. */
async function retimed(name: string) {
  const file = at(name);
  const before = await fs.stat(file);
  const backup = `${file}.namarr-bak-1`;
  await fs.rename(file, backup);
  await fs.writeFile(file, "retimed");
  const now = await fs.stat(file);
  const digest = createHash("sha256").update("retimed").digest("hex");
  const shift = { offsetMs: 1000, scale: 1, before: { size: before.size, inode: before.ino, mtime: null } };
  const values = { action: "retime", fromPath: file, toPath: file, size: now.size, inode: now.ino, backupPath: backup };
  return insertOperation(db, { ...values, digest, shift }).id;
}

describe("Gefiltertes rückgängig machen", () => {
  it("nimmt genau das Gefilterte zurück, auch Neuestes zuerst", async () => {
    await moved("dl/a", "lib/a");
    await moved("dl/other", "elsewhere/other");
    const { key, n } = prepareUndo(rt, { search: "/lib/" });
    expect(n).toBe(1);
    expect(await runPreparedUndo(rt, key)).toEqual({ undone: 1, failed: [] });
    expect([await there("dl/a"), await there("elsewhere/other")]).toEqual([true, true]);
  });

  it("weigert sich bei einer geänderten Datei und macht die anderen trotzdem", async () => {
    await moved("dl/a", "lib/a");
    const b = await moved("dl/b", "lib/b");
    await fs.appendFile(at("lib/b"), "changed");
    const { key } = prepareUndo(rt, { search: "/lib/" });
    const result = await runPreparedUndo(rt, key);
    expect(result.undone).toBe(1);
    expect(result.failed).toEqual([{ id: b, reason: expect.stringContaining("fileops_undo_targetChanged") }]);
    expect(await there("lib/b")).toBe(true);
  });

  it("lässt eine spätere Änderung derselben Datei in Ruhe, die nicht zum Filter passt", async () => {
    const first = await moved("dl/a", "lib/a");
    // Renamed again since: the later one is not part of the filter
    await fs.rename(at("lib/a"), at("lib/a2"));
    await moved("lib/a", "lib/a2", "rename");
    const { key, n } = prepareUndo(rt, { action: "move" });
    expect(n).toBe(1);
    const result = await runPreparedUndo(rt, key);
    expect(result).toMatchObject({ undone: 0, failed: [{ id: first }] });
    expect(await there("lib/a2")).toBe(true);
  });

  it("nimmt nicht mit, was zwischen Frage und Antwort dazukommt", async () => {
    await moved("dl/a", "lib/a");
    const { key } = prepareUndo(rt, { search: "/lib/" });
    await moved("dl/later", "lib/later");
    expect(await runPreparedUndo(rt, key)).toEqual({ undone: 1, failed: [] });
    expect(await there("lib/later")).toBe(true);
    expect(listActionHistory(db, { state: "done" }, 10).rows).toHaveLength(1);
  });

  it("eine Antwort gilt einmal, und eine unbekannte Frage gar nicht", async () => {
    await moved("dl/a", "lib/a");
    const { key } = prepareUndo(rt, {});
    await runPreparedUndo(rt, key);
    expect(() => runPreparedUndo(rt, key)).toThrow("history_error_expired");
    expect(() => runPreparedUndo(rt, "nope")).toThrow("history_error_expired");
  });

  it("nimmt den geladenen Untertitel des Videos mit und sagt das vorher", async () => {
    await moved("dl/a.mkv", "lib/a.mkv");
    await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    const asked = prepareUndo(rt, { action: "move" });
    expect(asked).toMatchObject({ n: 1, along: 1 });
    expect(await runPreparedUndo(rt, asked.key)).toEqual({ undone: 2, failed: [] });
    expect([await there("dl/a.mkv"), await there("lib/a.de.srt")]).toEqual([true, false]);
  });

  it("nimmt eine spätere Zeitverschiebung des Untertitels mit", async () => {
    await moved("dl/a.de.srt", "lib/a.de.srt");
    const retime = await retimed("lib/a.de.srt");
    const asked = prepareUndo(rt, { action: "move" });
    expect(asked).toMatchObject({ n: 1, along: 1 });
    expect(await runPreparedUndo(rt, asked.key)).toEqual({ undone: 2, failed: [] });
    expect(await fs.readFile(at("dl/a.de.srt"), "utf8")).toBe("lib/a.de.srt");
    expect(listActionHistory(db, {}, 10).rows.find((r) => r.id === retime)?.undoneAt).not.toBeNull();
  });

  it("nimmt den Untertitel nicht mit, wenn das Video nicht zurückkann", async () => {
    const video = await moved("dl/a.mkv", "lib/a.mkv");
    await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    await fs.appendFile(at("lib/a.mkv"), "changed");
    const { key } = prepareUndo(rt, { action: "move" });
    expect(await runPreparedUndo(rt, key)).toMatchObject({ undone: 0, failed: [{ id: video }] });
    expect(await there("lib/a.de.srt")).toBe(true);
  });

  it("nimmt einen Untertitel nicht mit, der erst nach der Frage kam: dann bleibt auch das Video", async () => {
    const video = await moved("dl/a.mkv", "lib/a.mkv");
    const { key } = prepareUndo(rt, { action: "move" });
    await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    const result = await runPreparedUndo(rt, key);
    expect(result).toEqual({ undone: 0, failed: [{ id: video, reason: expect.stringContaining("history_error_outside") }] });
    expect([await there("lib/a.mkv"), await there("lib/a.de.srt")]).toEqual([true, true]);
  });

  it("weigert sich bei getauschten Namen, wenn der Tausch nicht ganz zum Filter passt", async () => {
    const job = createJob(db, { sourcePaths: [tmp], config: { mode: "media", action: "rename", conflictPolicy: "skip" } });
    const [a, b] = insertItems(
      db,
      ["a", "b"].map((n) => ({ jobId: job.id, sourcePath: at(`lib/${n}`), state: "done" as const })),
    );
    await fs.mkdir(at("lib"), { recursive: true });
    await fs.writeFile(at("lib/x"), "was y");
    await fs.writeFile(at("lib/y"), "was x");
    const swap = async (item: number, from: string, to: string, file: string) => {
      const stat = await fs.stat(at(file));
      const values = { jobId: job.id, jobItemId: item, action: "rename", fromPath: at(from), toPath: at(to) };
      return insertOperation(db, { ...values, size: stat.size, inode: stat.ino }).id;
    };
    const parked = "lib/namarr-swap-1.tmp";
    await swap(a!.id, "lib/x", parked, "lib/y");
    const other = await swap(b!.id, "lib/y", "lib/x", "lib/x");
    await swap(a!.id, parked, "lib/y", "lib/y");
    const asked = prepareUndo(rt, { search: "/lib/y" });
    const result = await runPreparedUndo(rt, asked.key);
    expect(result.undone).toBe(0);
    expect(result.failed.every((f) => f.reason.includes("history_error_outside"))).toBe(true);
    expect(await fs.readFile(at("lib/x"), "utf8")).toBe("was y");
    expect(other).toBeGreaterThan(0);
  });

  it("liest die Züge eines Jobs nicht für jede Datei neu: sonst steht der Server", async () => {
    const job = createJob(db, { sourcePaths: [tmp], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
    for (let i = 0; i < 20; i++) {
      const id = await moved(`dl/${i}.mkv`, `lib/${i}.mkv`);
      db.$client.run("update operations set job_id = ? where id = ?", [job.id, id]);
    }
    const circles = vi.spyOn(rt.jobs as never as { circlesOf: () => unknown }, "circlesOf");
    const { key } = prepareUndo(rt, { search: "/lib/" });
    expect(await runPreparedUndo(rt, key)).toMatchObject({ undone: 20 });
    expect(circles.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("sagt zu jeder gefragten Aktion, was wurde: der Untertitel bleibt mit seinem Video", async () => {
    await moved("dl/a.mkv", "lib/a.mkv");
    const sub = await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    await fs.appendFile(at("lib/a.mkv"), "changed");
    const { key, n } = prepareUndo(rt, {});
    const result = await runPreparedUndo(rt, key);
    expect(result.undone + result.failed.length).toBe(n);
    expect(result.failed).toContainEqual({ id: sub, reason: expect.stringContaining("history_error_withVideo") });
  });

  it("zählt nicht mehr, als gefragt war, wenn der Untertitel erst mit seinem Video mitwandert", async () => {
    await moved("dl/a.mkv", "in/a.mkv");
    await fs.mkdir(at("lib"));
    await fs.rename(at("in/a.mkv"), at("lib/a.mkv"));
    await moved("in/a.mkv", "lib/a.mkv");
    await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    const { key, n, along } = prepareUndo(rt, {});
    expect((await runPreparedUndo(rt, key)).undone).toBe(n + along);
  });
});
