import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  type Db,
  getItem,
  inboxGroups,
  inboxItems,
  type JobConfig,
  listInbox,
  listOverrides,
  openDatabase,
  setSettings,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catchUp } from "~/lib/events";
import * as commands from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";

let tmp: string;
let db: Db;
let jobs: JobService;
const log = { info: () => {}, error: () => {} };
const rt = () => ({ db, jobs }) as unknown as Runtime;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-inbox-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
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

async function waiting(...files: string[]) {
  for (const f of files) {
    await fs.mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
    await fs.writeFile(path.join(tmp, f), f);
  }
  const config: JobConfig = {
    mode: "media",
    preset: "jellyfin",
    action: "move",
    conflictPolicy: "skip",
    targetRoot: path.join(tmp, "media"),
    alwaysReview: true,
  };
  const root = path.join(tmp, files[0]!.split("/")[0]!);
  const job = await jobs.create({ paths: [root], config, kind: "watch" });
  await jobs.idle();
  return job;
}
const ep = (show: string, code: string) => `${show}.${code}.German.DL.1080p.WEB.h264-GRP.mkv`;

describe("Eingang: Gruppen", () => {
  it("fasst Folgen nach Serie und Staffel zusammen, auch über Jobs hinweg", async () => {
    await waiting(`one/${ep("Severance", "S02E01")}`, `one/${ep("Severance", "S02E02")}`, `one/${ep("Dark", "S01E01")}`);
    await waiting(`two/${ep("Severance", "S02E03")}`);
    const { total, groups } = inboxGroups(db, 0.8);
    expect(total).toBe(4);
    const by = (title: string) => groups.find((g) => g.title === title)!;
    expect(groups).toHaveLength(2);
    expect(by("Severance")).toMatchObject({ year: 2022, season: 2, kind: "series" });
    expect(by("Severance").itemIds).toHaveLength(3);
    expect(by("Severance").ready).toHaveLength(3);
    expect(by("Dark").itemIds).toHaveLength(1);
  });

  it("Dateien ohne Treffer bilden eine Gruppe pro gelesenem Titel und sind nicht freizugeben", async () => {
    await waiting(`one/${ep("Unbekannte.Serie", "S01E01")}`, `one/${ep("Unbekannte.Serie", "S01E02")}`);
    const { groups, sure } = inboxGroups(db, 0.8);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ title: "Unbekannte Serie", matched: false, ready: [] });
    expect(sure).toBe(0);
  });

  it("zählt alle, auch mehr als 500, und lädt Einträge nur auf Nachfrage", async () => {
    await waiting(...Array.from({ length: 620 }, (_, i) => `many/${ep("Dark", `S01E${String(i + 1).padStart(3, "0")}`)}`));
    const { total, groups } = inboxGroups(db, 0.8);
    expect(total).toBe(620);
    expect(groups.reduce((n, g) => n + g.itemIds.length, 0)).toBe(620);
    const ids = groups[0]!.itemIds.slice(0, 3);
    expect(inboxItems(db, ids).map((e) => e.item.id)).toEqual(ids);
  });
});

describe("Eingang: ignorieren", () => {
  it("nimmt die Dateien aus dem Eingang, lässt sie liegen und kann zurückgenommen werden", async () => {
    const job = await waiting(`one/${ep("Severance", "S02E01")}`, `one/${ep("Severance", "S02E02")}`);
    const [first, second] = listInbox(db).map((e) => e.item);
    expect(await commands.ignoreInbox(rt(), { itemIds: [first!.id] })).toEqual({ changed: 1 });
    expect(listInbox(db).map((e) => e.item.id)).toEqual([second!.id]);
    expect((await fs.stat(first!.sourcePath)).isFile()).toBe(true);
    // Approving the rest does not take it along
    await commands.approveInbox(rt(), { minConfidence: 0 });
    await jobs.idle();
    expect((await fs.stat(first!.sourcePath)).isFile()).toBe(true);
    expect(getItem(db, second!.id)!.state).toBe("done");

    expect(await commands.ignoreInbox(rt(), { itemIds: [first!.id], undo: true })).toEqual({ changed: 1 });
    expect(listInbox(db).map((e) => e.item.id)).toEqual([first!.id]);
    expect(allItems(db, job.id).find((i) => i.id === first!.id)).toMatchObject({ excluded: false, state: "needs_review" });
  });

  it("holt nichts zurück, was nie im Eingang war oder schon umbenannt ist", async () => {
    await waiting(`one/${ep("Severance", "S02E01")}`);
    const id = listInbox(db)[0]!.item.id;
    await commands.approveInbox(rt(), { itemIds: [id] });
    await jobs.idle();
    expect(await commands.ignoreInbox(rt(), { itemIds: [id, 999], undo: true })).toEqual({ changed: 0 });
    expect(listInbox(db)).toHaveLength(0);
  });
});

describe("Eingang: gesammelt zuordnen", () => {
  it("ein Treffer gilt für alle Dateien der Gruppe, auch in mehreren Jobs, und kann gemerkt werden", async () => {
    await waiting(`one/${ep("Sevrnc", "S02E01")}`, `one/${ep("Sevrnc", "S02E02")}`);
    await waiting(`two/${ep("Sevrnc", "S02E03")}`);
    const group = inboxGroups(db, 0.8).groups.find((g) => !g.matched)!;
    expect(group.itemIds).toHaveLength(3);
    const [found] = await new DemoProvider().searchSeries("Severance");
    await commands.assignInbox(rt(), { itemIds: group.itemIds, match: { id: found!.id, kind: "series" }, remember: true });
    const { groups } = inboxGroups(db, 0.8);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ title: "Severance", season: 2, matched: true });
    expect(groups[0]!.ready).toHaveLength(3);
    expect(listInbox(db)[0]!.reason).toContain("jobs_reason_chosenManually");
    expect(listOverrides(db)).toMatchObject([{ externalId: found!.id, title: "Severance (2022)" }]);
    // Nothing runs before the approval
    expect((await fs.readdir(tmp)).includes("media")).toBe(false);
  });
});

describe("Eingang: Anzeige", () => {
  it("holt beim Verbinden nach, was vorher ohne Verbindung passiert ist", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["inbox", 50], { total: 0 });
    qc.setQueryData(["settings"], {});
    await catchUp(qc);
    expect(qc.getQueryState(["inbox", 50])!.isInvalidated).toBe(true);
    // An open form is left alone
    expect(qc.getQueryState(["settings"])!.isInvalidated).toBe(false);
  });
});
