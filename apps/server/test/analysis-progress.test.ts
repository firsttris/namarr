import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, failInterruptedJobs, getJob, type JobConfig, openDatabase, setSettings, updateJob } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus, type NamarrEvent } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

type ProgressEvent = Extract<NamarrEvent, { type: "job.progress" }>;

let tmp: string;
let db: Db;
let bus: EventBus;
let progressEvents: ProgressEvent[];

const log = { info: () => {}, error: () => {} };
const media = () => path.join(tmp, "media");

async function touch(rel: string, content = rel) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
  return full;
}

const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  preset: "jellyfin",
  action: "test",
  conflictPolicy: "skip",
  targetRoot: media(),
  ...extra,
});

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-progress-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  bus = new EventBus();
  progressEvents = [];
  bus.subscribe((e) => {
    if (e.type === "job.progress") progressEvents.push(e);
  });
  await fs.mkdir(media(), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("Fortschritt der Analyse in allen drei Phasen", () => {
  it("meldet Fortschritt beim Auslesen mit ffprobe und speichert Phase und Zahlen in der Datenbank", async () => {
    const dir = path.join(tmp, "movies");
    // 6 files without resolution/codec so ffprobe reads them in two batches of 4 + 2
    for (let i = 1; i <= 6; i++) await touch(`movies/The Matrix ${i} (1999).mkv`);
    // 2 files that already have resolution and codec in their filename
    await touch("movies/The.Matrix.1999.1080p.BluRay.x264.mkv");
    await touch("movies/Inception.2010.1080p.BluRay.x264.mkv");

    const seenInDb: { status: string; done: number; total: number }[] = [];
    const jobs = new JobService({
      db,
      bus,
      provider: () => new DemoProvider(),
      log,
      probe: async () => {
        const current = getJob(db, jobId);
        if (current) seenInDb.push({ status: current.status, done: current.progressDone, total: current.progressTotal });
        return { resolution: "1080p", videoCodec: "H.264", audio: [] };
      },
    });
    const job = await jobs.create({ paths: [dir], config: config() });
    const jobId = job.id;
    await jobs.idle();

    const scanning = progressEvents.filter((e) => e.status === "scanning");
    expect(scanning[0]).toMatchObject({ status: "scanning", done: 0, total: 0 });
    // Probing reports progress against the total file count (8)
    const withTotal = scanning.filter((e) => e.total === 8);
    expect(withTotal.length).toBeGreaterThanOrEqual(2);
    expect(withTotal.at(-1)?.done).toBe(8);
    // Persisted in DB during the run so a page reload sees the same phase and numbers
    expect(seenInDb.some((s) => s.status === "scanning" && s.total === 8)).toBe(true);
  });

  it("durchläuft scanning, matching, previewing und erreicht 100 % erst bei ready", async () => {
    const dir = path.join(tmp, "tv");
    await touch("tv/Severance.S02E01.1080p.x264.mkv");
    await touch("tv/Severance.S02E02.1080p.x264.mkv");
    await touch("tv/The.Matrix.1999.1080p.x264.mkv");

    const jobs = new JobService({
      db,
      bus,
      provider: () => new DemoProvider(),
      log,
    });
    // Template with {imdb} forces loadDetailsFor during computePreview
    const job = await jobs.create({
      paths: [dir],
      config: config({
        template: {
          movie: "{n} ({y}) [imdbid-{imdb}]",
          episode: "{n} [imdbid-{imdb}]/{s00e00}",
        },
      }),
    });
    await jobs.idle();

    const statuses = progressEvents.map((e) => e.status);
    const firstScanning = statuses.indexOf("scanning");
    const firstMatching = statuses.indexOf("matching");
    const firstPreviewing = statuses.indexOf("previewing");
    const firstReady = statuses.indexOf("ready");

    expect(firstScanning).toBeGreaterThanOrEqual(0);
    expect(firstMatching).toBeGreaterThan(firstScanning);
    expect(firstPreviewing).toBeGreaterThan(firstMatching);
    expect(firstReady).toBeGreaterThan(firstPreviewing);

    // Separate progress for previewing: never reaches 100 % before ready
    const previewing = progressEvents.filter((e) => e.status === "previewing");
    expect(previewing.length).toBeGreaterThanOrEqual(2);
    for (const e of previewing) {
      expect(e.total).toBe(3);
      expect(e.done).toBeLessThan(e.total);
    }
    const ready = progressEvents.find((e) => e.status === "ready")!;
    expect(ready).toMatchObject({ status: "ready", done: 3, total: 3 });
    expect(getJob(db, job.id)).toMatchObject({ status: "ready", progressDone: 3, progressTotal: 3 });
  });

  it("recompute auf einem fertigen Job ändert den Status nicht auf previewing", async () => {
    const dir = path.join(tmp, "movies");
    await touch("movies/The.Matrix.1999.1080p.x264.mkv");

    const jobs = new JobService({ db, bus, provider: () => new DemoProvider(), log });
    const job = await jobs.create({ paths: [dir], config: config() });
    await jobs.idle();

    progressEvents = [];
    await jobs.recompute(job.id, { template: { movie: "{n} ({y}) [imdbid-{imdb}]" } });
    expect(progressEvents.filter((e) => e.status === "previewing")).toEqual([]);
    expect(getJob(db, job.id)!.status).toBe("ready");
  });

  it("Abbruch während ffprobe beendet den Scan ohne die restlichen Dateien zu lesen", async () => {
    const dir = path.join(tmp, "movies");
    for (let i = 1; i <= 12; i++) await touch(`movies/Film ${i}.mkv`);

    let probed = 0;
    let jobId = 0;
    const jobs = new JobService({
      db,
      bus,
      provider: () => new DemoProvider(),
      log,
      probe: async () => {
        probed++;
        if (probed === 4) jobs.cancel(jobId);
        return { resolution: "1080p", videoCodec: "H.264", audio: [] };
      },
    });
    const job = await jobs.create({ paths: [dir], config: config() });
    jobId = job.id;
    await jobs.idle();

    expect(getJob(db, job.id)!.status).toBe("cancelled");
    expect(probed).toBeLessThan(12);
  });

  it("ein beim Neustart in previewing abgebrochener Job wird als fehlgeschlagen markiert", async () => {
    const dir = path.join(tmp, "movies");
    await touch("movies/The.Matrix.1999.1080p.x264.mkv");
    const jobs = new JobService({ db, bus, provider: () => new DemoProvider(), log });
    const job = await jobs.create({ paths: [dir], config: config(), kind: "watch" });
    await jobs.idle();

    updateJob(db, job.id, { status: "previewing" });
    const interrupted = failInterruptedJobs(db);
    expect(interrupted).toEqual([{ id: job.id, status: "previewing" }]);
    expect(getJob(db, job.id)!.status).toBe("failed");
  });
});

describe("Darstellung der Analyse-Phasen (analysisProgressState)", () => {
  it("benennt alle drei Phasen, zeigt unbestimmten Balken bei unbekannter Gesamtzahl und kappt previewing unter 100 %", async () => {
    const { analysisProgressState } = await import("~/components/AnalysisProgress");
    const { setLangResolver } = await import("~/lib/i18n");

    try {
      setLangResolver(() => "en");
      expect(analysisProgressState({ status: "scanning", done: 0, total: 0, mode: "media", locale: "en-US" })).toEqual({
        phase: "Step 1 of 3: Reading files",
        counter: undefined,
        indeterminate: true,
        value: 0,
      });
      expect(analysisProgressState({ status: "scanning", done: 640, total: 2026, mode: "media", locale: "en-US" })).toMatchObject({
        phase: "Step 1 of 3: Reading files",
        counter: "640 / 2,026 files",
        indeterminate: false,
      });
      expect(analysisProgressState({ status: "matching", done: 100, total: 2026, mode: "media", locale: "en-US" })).toMatchObject({
        phase: "Step 2 of 3: Matching titles",
        counter: "100 / 2,026 files",
        indeterminate: false,
      });
      expect(analysisProgressState({ status: "previewing", done: 2026, total: 2026, mode: "media", locale: "en-US" })).toEqual({
        phase: "Step 3 of 3: Computing names",
        counter: "2,026 / 2,026 files",
        indeterminate: false,
        value: 0.99,
      });
      expect(analysisProgressState({ status: "previewing", done: 1, total: 2, mode: "rules", locale: "en-US" })).toEqual({
        phase: "Step 2 of 2: Computing names",
        counter: "1 / 2 files",
        indeterminate: false,
        value: 0.5,
      });

      setLangResolver(() => "de");
      expect(analysisProgressState({ status: "scanning", done: 640, total: 2026, mode: "media", locale: "de-DE" })).toMatchObject({
        phase: "Schritt 1 von 3: Dateien werden gelesen",
        counter: "640 / 2.026 Dateien",
        indeterminate: false,
      });
      expect(analysisProgressState({ status: "matching", done: 1, total: 1, mode: "media", locale: "de-DE" })).toMatchObject({
        phase: "Schritt 2 von 3: Titel werden zugeordnet",
        counter: "1 / 1 Datei",
        indeterminate: false,
      });
      expect(analysisProgressState({ status: "previewing", done: 5, total: 10, mode: "media", locale: "de-DE" })).toMatchObject({
        phase: "Schritt 3 von 3: Namen werden berechnet",
        counter: "5 / 10 Dateien",
        indeterminate: false,
        value: 0.5,
      });
    } finally {
      setLangResolver(() => undefined);
    }
  });
});
