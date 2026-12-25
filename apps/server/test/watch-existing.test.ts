import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, createWatchFolder, type Db, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { previewWatchFolder } from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";
import { existingFiles } from "~/server/watch.server";

describe("Überwachter Ordner: Vorschau der vorhandenen Dateien", () => {
  let tmp: string;
  let db: Db;
  let jobs: JobService;
  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-existing-")));
    db = openDatabase(":memory:");
    setSettings(db, {
      folders: [{ path: tmp, name: "root", kind: "folder" }],
      ruleSets: [
        {
          id: "rs",
          name: "Punkte",
          rules: [{ id: "a", type: "replace", enabled: true, scope: "name", search: "Severance", replace: "SEV" }],
        },
      ],
    } as never);
    jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log: { info: () => {}, error: () => {} },
      notify: async () => {},
      notifyInbox: async () => {},
    });
    await fs.mkdir(path.join(tmp, "dl"));
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
  const file = (n: string) => fs.writeFile(path.join(tmp, "dl", n), n);

  it("nutzt den Regelsatz des Ordners, wie bei neuen Dateien", async () => {
    await file("Severance.S02E01.German.1080p.WEB.h264-GRP.mkv");
    const folder = createWatchFolder(db, { name: "w", path: path.join(tmp, "dl"), targets: {}, options: { ruleSet: "rs" } } as never);
    const job = await previewWatchFolder({ db, jobs } as unknown as Runtime, folder.id);
    await jobs.idle();
    expect(allItems(db, job.id)[0]!.targetPath).toBeTruthy();
    expect(job.config).toMatchObject({ mode: "both", rules: [{ search: "Severance", replace: "SEV" }] });
  });

  it("zeigt genau die Dateien, die der Hinweis gezählt hat", async () => {
    await file("Severance.S02E01.German.1080p.WEB.h264-GRP.mkv");
    const options = { mode: "media", action: "rename", conflictPolicy: "skip", preset: "jellyfin" } as const;
    const first = await jobs.create({ paths: [path.join(tmp, "dl")], config: options });
    await jobs.idle();
    await jobs.executeNow(first.id, { action: "rename", conflictPolicy: "skip" });
    await file("Severance.S02E02.German.1080p.WEB.h264-GRP.mkv");
    const folder = createWatchFolder(db, { name: "w", path: path.join(tmp, "dl"), targets: {}, options: {} } as never);
    const counted = await existingFiles(db, folder);
    const job = await previewWatchFolder({ db, jobs } as unknown as Runtime, folder.id);
    await jobs.idle();
    expect(allItems(db, job.id).map((i) => i.sourcePath)).toEqual(counted);
  });
});
