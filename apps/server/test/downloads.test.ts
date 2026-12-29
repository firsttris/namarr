import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addToInbox,
  createJob,
  type Db,
  insertItems,
  listQuasarrDownloads,
  markQuasarrDownloadImported,
  openDatabase,
  setSettings,
  updateJob,
  upsertQuasarrDownload,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearFinishedDownloads, describeDownloads, downloadsNeedingYou } from "~/server/downloads.server";
import { EventBus } from "~/server/events.server";
import { QuasarrService } from "~/server/quasarr.server";

let db: Db;
const rt = () =>
  ({
    db,
    quasarr: {
      isConfigured: () => true,
      removeTracked: async (id: string) => void db.$client.run("delete from quasarr_downloads where id = ?", [id]),
    },
  }) as never;

beforeEach(() => {
  db = openDatabase(":memory:");
});

function job(status: "done" | "ready" | "failed" | "executing", state: "done" | "needs_review" | "failed" | "ready") {
  const made = createJob(db, { kind: "quasarr", sourcePaths: ["/d/x"], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
  updateJob(db, made.id, { status });
  const [item] = insertItems(db, [{ jobId: made.id, sourcePath: `/d/${made.id}.mkv`, state }]);
  if (state === "needs_review") addToInbox(db, item!.id, "x");
  return made.id;
}
const download = (id: string, state: string, importedJobId: number | null = null) =>
  upsertQuasarrDownload(db, { id, releaseId: id, title: "Dark.S01E01.German.1080p-GRP", category: "tv", state, importedJobId });
const described = () => new Map(describeDownloads(db, listQuasarrDownloads(db)).map((d) => [d.id, d]));

describe("Downloads im Eingang", () => {
  it("sagt, was aus einem fertigen wurde, und ordnet: erst was dich braucht", () => {
    download("renamed", "completed", job("done", "done"));
    download("waits", "completed", job("ready", "needs_review"));
    download("broken", "completed", job("failed", "failed"));
    download("running", "completed", job("executing", "ready"));
    download("queued", "queued");
    download("loading", "downloading");
    download("captcha", "awaiting_interaction");
    const by = described();
    expect([...by.keys()].slice(0, 3)).toEqual(["captcha", "loading", "queued"]);
    expect(
      [...by.values()]
        .filter((d) => d.result)
        .map((d) => [d.id, d.result, d.clearable])
        .sort(),
    ).toEqual([
      ["broken", "failed", false],
      ["renamed", "renamed", true],
      ["running", "renaming", false],
      ["waits", "review", false],
    ]);
    expect(by.get("queued")?.name).toBe("Dark S01E01");
  });

  it("entfernt nur die vollständig erledigten", async () => {
    download("renamed", "completed", job("done", "done"));
    download("waits", "completed", job("ready", "needs_review"));
    download("broken", "completed", job("failed", "failed"));
    download("loading", "downloading");
    expect(await clearFinishedDownloads(rt())).toBe(1);
    expect(
      listQuasarrDownloads(db)
        .map((d) => d.id)
        .sort(),
    ).toEqual(["broken", "loading", "waits"]);
  });

  it("zählt Fehlschlag und Captcha, aber nichts doppelt, was schon unter Zu prüfen steht", () => {
    download("failed", "failed");
    download("captcha", "awaiting_interaction");
    download("counted", "failed", job("ready", "needs_review"));
    download("queued", "queued");
    expect(downloadsNeedingYou(rt())).toBe(2);
  });
});

describe("Ein Download, den namarr nicht übernehmen konnte", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-import-")));
    await fs.mkdir(path.join(tmp, "dl"));
    await fs.mkdir(path.join(tmp, "else"));
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

  const service = () => {
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    const jobs = { create: async () => ({ id: 1 }) } as never;
    return new QuasarrService({ db, bus: new EventBus(), jobs, envPathMap: [], log });
  };
  const load = async (folder: string) => {
    const values = { id: "d1", releaseId: "d1", title: "Dark.S01E01-GRP", category: "tv", state: "completed", importReady: true };
    await service().importDownload(upsertQuasarrDownload(db, { ...values, outputPath: path.join(tmp, folder) }));
  };

  it.each([
    ["ohne Zielordner", "dl"],
    ["außerhalb der freigegebenen Ordner", "else"],
  ])("braucht dich: %s", async (_, folder) => {
    setSettings(db, {
      folders: [{ path: path.join(tmp, "dl"), name: "dl", kind: "folder" }],
      quasarr: { url: "http://quasarr.test", apiKey: "k" },
    });
    await load(folder);
    const [row] = describeDownloads(db, listQuasarrDownloads(db));
    expect(row).toMatchObject({ group: "attention", result: "failed" });
    expect(downloadsNeedingYou(rt())).toBe(1);
    // Imported after all: it no longer counts
    markQuasarrDownloadImported(db, "d1", job("done", "done"));
    expect(downloadsNeedingYou(rt())).toBe(0);
  });
});
