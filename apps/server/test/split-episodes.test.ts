import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ConflictPolicy } from "@namarr/core";
import { allItems, type Db, listInbox, openDatabase, setSettings, updateItem } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let jobs: JobService;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-split-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info() {}, error() {} },
    notify: async () => {},
  });
  await fs.mkdir(path.join(tmp, "media"));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

/** Puts the files into a folder, runs them as one job; the content is the file name. */
async function run(dir: string, names: string[], preset = "plex", policy: ConflictPolicy = "keep-better") {
  await fs.mkdir(path.join(tmp, dir), { recursive: true });
  for (const n of names) await fs.writeFile(path.join(tmp, dir, n), n);
  const job = await jobs.create({
    paths: [path.join(tmp, dir)],
    config: { mode: "media", preset, action: "copy", conflictPolicy: policy, targetRoot: path.join(tmp, "media") },
  });
  await jobs.idle();
  const items = allItems(db, job.id);
  await jobs.executeNow(job.id);
  return { job, items };
}
const media = async () => {
  const out: Record<string, string> = {};
  for (const e of await fs.readdir(path.join(tmp, "media"), { recursive: true, withFileTypes: true }))
    if (e.isFile()) out[e.name] = (await fs.readFile(path.join(e.parentPath, e.name), "utf8")).trim();
  return out;
};
const half = (x: string, res = "1080p", ext = "mkv") => `Severance.S02E01${x}.German.${res}.WEB.h264-GRP.${ext}`;

describe("geteilte Folgen im Auftrag", () => {
  it.each(["plex", "jellyfin", "emby", "kodi"])("beide Hälften bleiben, mit ihren Untertiteln (%s)", async (preset) => {
    await run("a", [half("a"), half("b"), half("a", "1080p", "de.srt"), half("b", "1080p", "de.srt")], preset);
    expect(Object.values(await media()).sort()).toEqual(
      [half("a"), half("b"), half("a", "1080p", "de.srt"), half("b", "1080p", "de.srt")].sort(),
    );
  });
  it("S01E01a und S01E01b aus getrennten Aufträgen ersetzen sich nicht", async () => {
    await run("a", [half("a", "720p")]);
    await run("b", [half("b", "1080p")]);
    expect(Object.values(await media()).sort()).toEqual([half("a", "720p"), half("b", "1080p")]);
  });
  const [one, two] = [half(".Titel.Teil.1", "720p"), half(".Titel.Teil.2", "1080p")];
  const OTHER_PART = "jobs_reason_otherPart";

  it.each(["keep-better", "overwrite"] as const)("Teil 2 aus einem eigenen Auftrag ersetzt Teil 1 nicht ungefragt (%s)", async (policy) => {
    await run("a", [one], "plex", policy);
    const { job, items } = await run("b", [two], "plex", policy);
    expect(items[0]!.state).toBe("needs_review");
    expect(items[0]!.reasons[0]).toContain(OTHER_PART);
    expect(Object.values(await media())).toEqual([one]);
    expect(await fs.readFile(path.join(tmp, "b", two), "utf8")).toBe(two);
    // The user has seen it and wants it: replaced, with a backup.
    await jobs.updateItem(items[0]!.id, { approve: true });
    await jobs.executeNow(job.id);
    expect(allItems(db, job.id)[0]!.state).toBe("done");
    const files = await media();
    expect(Object.values(files).sort()).toEqual([one, two]);
    expect(files[Object.keys(files).find((n) => !n.includes("namarr-bak"))!]).toBe(two);
  });

  it("auch nicht, wenn das Überschreiben erst beim Ausführen gewählt wird, trotz früherer Freigabe", async () => {
    await run("a", [one]);
    const { job, items } = await run("b", [two], "plex", "skip");
    updateItem(db, items[0]!.id, { state: "ready", approved: true });
    await jobs.executeNow(job.id, { conflictPolicy: "overwrite" });
    const [item] = allItems(db, job.id);
    expect(item!.state).toBe("needs_review");
    expect(item!.reasons[0]).toContain(OTHER_PART);
    expect(Object.values(await media())).toEqual([one]);
  });

  it("ein überwachter Ordner legt den anderen Teil in den Eingang", async () => {
    await run("a", [one]);
    await fs.mkdir(path.join(tmp, "b"));
    await fs.writeFile(path.join(tmp, "b", two), two);
    await jobs.create({
      paths: [path.join(tmp, "b")],
      kind: "watch",
      config: { mode: "media", preset: "plex", action: "copy", conflictPolicy: "keep-better", targetRoot: path.join(tmp, "media") },
    });
    await jobs.idle();
    expect(listInbox(db).map((e) => e.reason)).toEqual([expect.stringContaining(OTHER_PART)]);
    expect(Object.values(await media())).toEqual([one]);
  });

  it("eine bessere Fassung desselben Teils ersetzt die schlechtere weiterhin von selbst", async () => {
    await run("a", [one]);
    const better = half(".Titel.Teil.1", "1080p");
    const { job } = await run("b", [better]);
    expect(allItems(db, job.id)[0]!.state).toBe("done");
  });

  it("eine ganze Folge neben ihren Hälften: keine Datei ersetzt eine andere Hälfte", async () => {
    await run("a", [half(""), half("a"), half("b")]);
    expect(Object.keys(await media())).toHaveLength(3);
  });
  it("Teil 1 und Teil 2 neben der ganzen Folge: keine Hälfte wird durch die andere ersetzt", async () => {
    const { items } = await run("a", [half("", "720p"), half(".T.Teil.1", "720p"), half(".T.Teil.2", "1080p")]);
    const targets = items.filter((i) => i.state === "ready").map((i) => i.targetPath);
    expect(new Set(targets).size).toBe(targets.length);
  });
  it("zwei Fassungen einer Folge, deren Titel auf eine Zahl endet, sind keine Hälften", async () => {
    await run("a", [half(".Apollo.2", "720p"), half(".Apollo.2.DD5.1", "1080p")]);
    expect(Object.keys(await media()).filter((n) => / - pt\d/.test(n))).toEqual([]);
  });
});
