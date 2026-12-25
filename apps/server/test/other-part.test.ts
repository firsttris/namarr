import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Action, ConflictPolicy } from "@namarr/core";
import { allItems, type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let root: string;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-part-")));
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
  for (const n of names) await fs.writeFile(path.join(tmp, dir, n), n);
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

describe("ein anderer Teil am Ziel", () => {
  it.each(["overwrite", "keep-better"] as const)(
    "der Untertitel von Teil 1 wird nicht durch den von Teil 2 ersetzt (%s)",
    async (policy) => {
      const sub1 = n(".T.Teil.1", "720p", "de.srt");
      await run("a", [n(".T.Teil.1", "720p", "avi"), sub1], { policy });
      await run("b", [two, n(".T.Teil.2", "1080p", "de.srt")], { policy });
      expect(await live()).toContain(sub1);
    },
  );
  it("liegt die Bibliothek hinter einem Link, lässt sich der andere Teil trotzdem freigeben", async () => {
    await fs.mkdir(path.join(tmp, "real"));
    await fs.symlink(path.join(tmp, "real"), path.join(tmp, "link"));
    root = path.join(tmp, "link");
    await run("a", [one]);
    const { job, item } = await run("b", [two]);
    expect(item().state).toBe("needs_review");
    await jobs.updateItem(item().id, { approve: true });
    await jobs.executeNow(job.id);
    expect(item().state).toBe("done");
  });
  it("der andere Teil lässt sich im Eingang freigeben", async () => {
    await run("a", [one]);
    const { item } = await run("b", [two], { kind: "watch" });
    expect(item().state).toBe("needs_review");
    const ready = await jobs.approve([item().id]);
    for (const [id, itemIds] of ready) await jobs.executeNow(id, { itemIds });
    expect(item().state).toBe("done");
  });
  it("der andere Teil lässt sich freigeben, wenn das Überschreiben erst mit dem Klick gewählt wurde", async () => {
    await run("a", [one]);
    const { job, item } = await run("b", [two], { policy: "skip", execute: false });
    await jobs.updateItem(item().id, { approve: true });
    await jobs.executeNow(job.id, { conflictPolicy: "overwrite" });
    expect(item().state).toBe("needs_review");
    await jobs.updateItem(item().id, { approve: true });
    await jobs.executeNow(job.id, { conflictPolicy: "overwrite" });
    expect(item().state).toBe("done");
  });
  it("eine bessere Fassung ersetzt die schlechtere, auch wenn nur einer der Namen eine Zahl vor der Sprache hat", async () => {
    await run("a", [n(".Apollo.2", "720p")]);
    const { item } = await run("b", [n(".Apollo.2.DD5.1")]);
    expect(item().state).toBe("done");
  });
  it("nach dem Rückgängigmachen der Ersetzung wird wieder gefragt", async () => {
    await run("a", [one]);
    const { job, item } = await run("b", [two], { action: "move" });
    await jobs.updateItem(item().id, { approve: true });
    await jobs.executeNow(job.id);
    expect(await live()).toEqual([two]);
    await jobs.undo({ jobId: job.id });
    expect(await live()).toEqual([one]);
    const again = await run("c", [two]);
    expect(again.item().state).toBe("needs_review");
    expect(await live()).toEqual([one]);
  });
  it("Teil 1 wurde inzwischen von namarr umbenannt: Teil 2 ersetzt ihn nicht", async () => {
    await run("a", [one]);
    const j = await jobs.create({
      paths: [root],
      config: { mode: "media", preset: "kodi", action: "move", conflictPolicy: "skip", targetRoot: root },
    });
    await jobs.idle();
    await jobs.executeNow(j.id);
    const k = await jobs.create({
      paths: [root],
      config: { mode: "media", preset: "plex", action: "move", conflictPolicy: "skip", targetRoot: root },
    });
    await jobs.idle();
    await jobs.executeNow(k.id);
    expect(await live()).toEqual([one]);
    const { item } = await run("b", [two]);
    expect(item().state).toBe("needs_review");
  });
  it("ohne Eintrag im Verlauf (andere Datenbank) ersetzt Teil 2 die vorhandene Datei nicht ungefragt", async () => {
    await run("a", [one]);
    db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log: { info() {}, error() {} },
      notify: async () => {},
    });
    await run("b", [two], { policy: "overwrite" });
    expect(await live()).toEqual([one]);
  });
  it("eine frühere Freigabe zählt nicht als Freigabe für den anderen Teil, auch nicht nach neuer Vorschau", async () => {
    const { job, item } = await run("b", [two], { execute: false });
    await jobs.updateItem(item().id, { approve: true });
    await run("a", [one]);
    await jobs.recompute(job.id, {});
    await jobs.executeNow(job.id);
    expect(await live()).toEqual([one]);
  });
  it("eine frühere Freigabe zählt auch nicht, wenn danach nur eine andere Datei des Auftrags freigegeben wird", async () => {
    const { job } = await run("b", [two, "Severance.S02E02.German.1080p.WEB.h264-GRP.mkv"], { execute: false });
    const [first, second] = allItems(db, job.id);
    await jobs.updateItem(first!.id, { approve: true });
    await run("a", [one]);
    await jobs.updateItem(second!.id, { approve: true });
    await jobs.executeNow(job.id);
    expect(await live()).toContain(one);
  });

  it("liegt der Ordner der Serie hinter einem Link, fragt schon die Vorschau, und die Freigabe gilt", async () => {
    await run("a", [one]);
    const [show] = await fs.readdir(root);
    await fs.rename(path.join(root, show!), path.join(tmp, "elsewhere"));
    await fs.symlink(path.join(tmp, "elsewhere"), path.join(root, show!));
    const { job, item } = await run("b", [two]);
    expect(item().state).toBe("needs_review");
    await jobs.updateItem(item().id, { approve: true });
    await jobs.executeNow(job.id);
    expect(item().state).toBe("done");
  });
  it("ohne Eintrag im Verlauf wird eine Datei ohne Teil im Namen wie bisher ersetzt", async () => {
    await run("a", [n("", "720p")]);
    db.$client.exec("DELETE FROM operations; DELETE FROM job_items");
    const { item } = await run("b", [n(".Apollo.2")], { policy: "overwrite" });
    expect(item().state).toBe("done");
  });
  it("der eigene Untertitel einer Datei wird beim Überschreiben weiterhin ersetzt", async () => {
    await run("a", [n("", "720p", "avi"), n("", "720p", "de.srt")], { policy: "overwrite" });
    const sub = n("", "1080p", "de.srt");
    const { item } = await run("b", [n(""), sub], { policy: "overwrite" });
    expect(item().error).toBeNull();
    expect(await live()).toContain(sub);
  });
  it("bleibt der Untertitel eines anderen Teils liegen, steht der Grund an der Datei", async () => {
    await run("a", [n(".T.Teil.1", "720p", "avi"), n(".T.Teil.1", "720p", "de.srt")], { policy: "overwrite" });
    const { item } = await run("b", [two, n(".T.Teil.2", "1080p", "de.srt")], { policy: "overwrite", action: "move" });
    expect(item().state).toBe("done");
    expect(item().error).toContain("jobs_reason_otherPart");
    expect(await fs.readdir(path.join(tmp, "b"))).toEqual([n(".T.Teil.2", "1080p", "de.srt")]);
  });
});
