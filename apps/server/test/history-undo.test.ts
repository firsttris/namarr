import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, insertOperation, listActionHistory, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  it("zieht den später geladenen Untertitel nicht mit, wenn er nicht zum Filter passt", async () => {
    const video = await moved("dl/a.mkv", "lib/a.mkv");
    await moved("lib/a.de.srt", "lib/a.de.srt", "download");
    const { key } = prepareUndo(rt, { action: "move" });
    const result = await runPreparedUndo(rt, key);
    expect(result).toEqual({ undone: 0, failed: [{ id: video, reason: expect.stringContaining("history_error_outside") }] });
    expect([await there("lib/a.mkv"), await there("lib/a.de.srt")]).toEqual([true, true]);
    // With both in the filter they go back together
    const both = prepareUndo(rt, {});
    expect(await runPreparedUndo(rt, both.key)).toEqual({ undone: 2, failed: [] });
    expect([await there("dl/a.mkv"), await there("lib/a.de.srt")]).toEqual([true, false]);
  });
});
