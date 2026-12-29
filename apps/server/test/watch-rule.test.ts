import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { msg } from "@namarr/core/i18n";
import { createWatchFolder, type Db, getJob, getSettings, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automaticConfig } from "~/server/automation.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { ruleProblem } from "~/server/rule-problem.server";

let tmp: string;
let db: Db;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rule-")));
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [{ path: tmp, name: "root", kind: "folder" }],
    ruleSets: [
      {
        id: "r-endless",
        name: "Endlos",
        rules: [
          { type: "case", mode: "lower" },
          { type: "replace", find: "(a+)+$", replace: "", regex: true },
        ],
      },
    ],
  });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const watched = () =>
  createWatchFolder(db, {
    name: "Eingang",
    path: tmp,
    options: { ruleSet: "r-endless" },
    autoThreshold: 0.5,
    stableSeconds: 5,
    enabled: true,
  });

describe("Überwachter Ordner: eine Regel, deren Suchmuster abgelehnt wird", () => {
  it("die Datei bleibt liegen, der Job sagt welche Regel, welcher Schritt und warum, und versucht es nicht wieder", async () => {
    const file = path.join(tmp, "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    await fs.writeFile(file, "x");
    const folder = watched();
    const jobs = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log: { info() {}, error() {} },
      retryAfterMs: 5,
    });
    const config = automaticConfig(getSettings(db), folder, { targets: {}, autoThreshold: 0.5 });
    const job = await jobs.create({ paths: [tmp], config, kind: "watch", watchFolderId: folder.id });
    await jobs.idle();
    await new Promise((r) => setTimeout(r, 200));
    await jobs.idle();
    expect(getJob(db, job.id)!.error).toBe(msg("jobs_error_rule", { rule: "Endlos", step: 2, why: msg("rules_error_slowRegex") }));
    expect(getJob(db, job.id)!.config.retried).toBeUndefined();
    await expect(fs.readFile(file, "utf8")).resolves.toBe("x");
  });

  it("der überwachte Ordner selbst nennt Regel, Schritt und Grund", () => {
    const folder = watched();
    expect(ruleProblem(getSettings(db), folder)).toBe(
      msg("jobs_error_rule", { rule: "Endlos", step: 2, why: msg("rules_error_slowRegex") }),
    );
    expect(ruleProblem(getSettings(db), { options: {} })).toBeUndefined();
  });
});
