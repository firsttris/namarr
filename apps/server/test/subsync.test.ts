import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partialOf, replaceFile } from "@namarr/core";
import {
  type Db,
  downloadOf,
  getChecksum,
  insertOperation,
  listLibraryFiles,
  listOperations,
  openDatabase,
  saveChecksum,
  setSettings,
  setTrackStep,
  trackSteps,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { SubsyncService, sidecarsOf } from "~/server/subsync.server";
import { TracksService } from "~/server/tracks.server";
import { random } from "../../../packages/core/test/subsync-film.ts";

// The reference is the subtitle stream inside a tiny video, so no speech has to be made and heard
const able = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "pipe" });
    execFileSync("ffprobe", ["-version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

const rand = random(3);
const lines = (() => {
  let at = 3000;
  return Array.from({ length: 90 }, (_, i) => {
    const start = at + 1500 + Math.floor(rand() * 9000);
    at = start + 900 + Math.floor(rand() * 2500);
    return { start, end: at, text: `Line number ${i}` };
  });
})();
const stamp = (ms: number) => new Date(ms).toISOString().slice(11, 23).replace(".", ",");
const srt = (offset = 0) =>
  lines.map((c, i) => `${i + 1}\n${stamp(c.start + offset)} --> ${stamp(c.end + offset)}\n${c.text}\n`).join("\n");
/** Runs 2.4 s late. */
const LATE = srt(2400);

let source: string;
beforeAll(async () => {
  if (!able) return;
  source = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-subsync-src-"));
  await fs.writeFile(path.join(source, "in.srt"), srt());
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=32x32:r=1", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-i", path.join(source, "in.srt"), "-map", "0", "-map", "1", "-map", "2", "-t", `${Math.ceil(lines.at(-1)!.end / 1000) + 10}`, "-c:v", "libx264", "-c:a", "ac3", "-c:s", "srt", "-metadata:s:s:0", "language=eng", path.join(source, "film.mkv")]); // biome-ignore format: one command
}, 60_000);
afterAll(() => source && fs.rm(source, { recursive: true, force: true }));

let tmp: string;
let db: Db;
let jobs: JobService;
let tracks: TracksService;
let subsync: SubsyncService;
let titleId: number;
const refresh = vi.fn(async () => {});
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  vi.clearAllMocks();
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-subsync-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: path.join(tmp, "movies"), name: "movies", kind: "movies" }] });
  await fs.mkdir(path.join(tmp, "movies/Film (2020)"), { recursive: true });
  const bus = new EventBus();
  jobs = new JobService({ db, bus, provider: () => new DemoProvider(), log });
  tracks = new TracksService({ db, bus, log, ffprobe: "ffprobe", inFileQueue: (w) => jobs.inFileQueue(w), changed: () => {}, refresh });
  subsync = new SubsyncService({
    db,
    bus,
    log,
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
    inFileQueue: (w) => jobs.inFileQueue(w),
    tidy: () => tracks.tidy(),
    refresh,
  });
  titleId = upsertLibraryTitle(db, {
    kind: "movie",
    provider: "tmdb",
    externalId: "1",
    title: "Film",
    year: 2020,
    rootFolder: path.join(tmp, "movies"),
  }).id;
});
afterEach(async () => {
  subsync.stop();
  await subsync.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

const at = (name: string) => path.join(tmp, "movies/Film (2020)", name);
const read = (name: string) => fs.readFile(at(name), "utf8");
const listing = async () => (await fs.readdir(path.dirname(at("x")))).sort();
const SUB = "Film (2020).de.srt";

async function add(sidecar = LATE) {
  await fs.copyFile(path.join(source, "film.mkv"), at("Film (2020).mkv"));
  await fs.writeFile(at(SUB), sidecar);
  const st = await fs.stat(at("Film (2020).mkv"));
  upsertLibraryFile(db, { titleId, path: at("Film (2020).mkv"), size: st.size });
}
async function check() {
  await subsync.start(titleId);
  await subsync.idle();
  return subsync.get(titleId)!;
}
const apply = () => {
  const [row] = subsync.get(titleId)!.rows;
  return subsync.apply(titleId, [{ id: row!.id, offsetMs: row!.offsetMs, scale: row!.scale, revision: row!.revision }]);
};
const said = () => localizeIn(subsync.get(titleId)!.rows[0]!.reason ?? "", "de");
/** How the history knows a file namarr put there. */
async function recorded(action: "download" | "move", from: string) {
  const st = await fs.stat(at(SUB));
  const digest = new Bun.CryptoHasher("sha256").update(await fs.readFile(at(SUB))).digest("hex");
  return insertOperation(db, { action, fromPath: from, toPath: at(SUB), size: st.size, inode: st.ino, mtime: Math.floor(st.mtimeMs), createdDirs: [], digest, executedAt: new Date() }); // biome-ignore format: short
}

describe("Dateien neben einem Video", () => {
  it("gehören zum Video mit dem längsten passenden Namen; andere Endungen zählen nicht", async () => {
    for (const name of ["A.mkv", "A.de.srt", "A.Part 2.mkv", "A.Part 2.en.ass", "A.nfo", "B.srt"]) await fs.writeFile(at(name), "");
    const found = await sidecarsOf([at("A.mkv"), at("A.Part 2.mkv")]);
    expect(found.get(at("A.mkv"))).toEqual([at("A.de.srt")]);
    expect(found.get(at("A.Part 2.mkv"))).toEqual([at("A.Part 2.en.ass")]);
  });
});

describe.skipIf(!able)("Untertitel prüfen und anpassen", () => {
  it("sagt, um wie viel sie zu spät laufen, und ändert beim Ansehen nichts", async () => {
    await add();
    const found = await check();
    expect(found).toMatchObject({ state: "done", rows: [{ verdict: "offset", reference: { kind: "subtitle", language: "en" } }] });
    expect(Math.abs(found.rows[0]!.offsetMs + 2400)).toBeLessThan(150);
    expect(found.rows[0]!.samples.length).toBeGreaterThan(2);
    expect(subsync.preview(titleId, found.rows[0]!.id, { offsetMs: -2400, scale: 1 }, 5)).toMatch(/^WEBVTT/);
    expect(await read(SUB)).toBe(LATE);
    expect(listOperations(db, {})).toEqual([]);
  });

  it("schreibt die neuen Zeiten mit Sicherung und Verlauf, Rückgängig bringt die alte Datei", async () => {
    await add();
    await check();
    expect(await apply()).toEqual({ applied: 1, failed: 0 });
    expect(await read(SUB)).not.toBe(LATE);
    const [op] = listOperations(db, {});
    expect(op).toMatchObject({ action: "retime", toPath: at(SUB), shift: { scale: 1 } });
    expect(await fs.readFile(op!.backupPath!, "utf8")).toBe(LATE);
    expect((await listBackups(db)).map((b) => b.replaced)).toEqual([true]);
    expect(trackSteps(db)).toEqual([]);
    expect(await jobs.undo({ operationIds: [op!.id] })).toMatchObject({ undone: 1, failed: [] });
    expect(await read(SUB)).toBe(LATE);
    expect(await listing()).toEqual([SUB, "Film (2020).mkv"].sort());
  });

  it("lässt die Prüfsumme des Videos, wie sie ist", async () => {
    await add();
    const video = at("Film (2020).mkv");
    const st = await fs.stat(video);
    const sum = { algorithm: "xxh64", value: "1", size: st.size, mtime: Math.floor(st.mtimeMs), inode: st.ino };
    saveChecksum(db, video, sum as Parameters<typeof saveChecksum>[2]);
    const before = getChecksum(db, video);
    await check();
    await apply();
    await jobs.undo({ operationIds: [listOperations(db, {})[0]!.id] });
    expect(getChecksum(db, video)).toEqual(before);
  });

  it("merkt, dass die Änderung im Verlauf rückgängig gemacht wurde", async () => {
    await add();
    await check();
    await apply();
    await jobs.undo({ operationIds: [listOperations(db, {})[0]!.id] });
    await subsync.notice(titleId);
    expect(subsync.get(titleId)!.rows[0]).toMatchObject({ verdict: "offset" });
    expect(subsync.get(titleId)!.rows[0]!.applied).toBeUndefined();
    expect(await apply()).toEqual({ applied: 1, failed: 0 });
  });

  it("zweimal dieselbe Zustimmung (zwei Tabs, doppelt geschickt) verschiebt nur einmal", async () => {
    await add();
    await check();
    await Promise.all([apply(), apply()]);
    const first = Number(
      /(\d\d),(\d{3}) -->/
        .exec(await read(SUB))!
        .slice(1)
        .join(""),
    );
    expect(Math.abs(first - (lines[0]!.start % 60_000))).toBeLessThan(200);
    expect(listOperations(db, {})).toHaveLength(1);
  });

  it("beim Prüfen nur einer Datei zählt der Untertitel eines anderen Videos nicht zu ihr", async () => {
    await add();
    await fs.copyFile(path.join(source, "film.mkv"), at("Film (2020).Extended.mkv"));
    await fs.writeFile(at("Film (2020).Extended.de.srt"), LATE);
    const { id } = upsertLibraryFile(db, { titleId, path: at("Film (2020).Extended.mkv"), size: 1 });
    const other = listLibraryFiles(db, titleId).find((f) => f.id !== id)!;
    await subsync.start(titleId, { fileId: other.id });
    await subsync.idle();
    expect(subsync.get(titleId)!.rows.map((r) => r.name)).toEqual([SUB]);
  });

  it("lehnt eine seit der Prüfung geänderte oder ersetzte Datei ab", async () => {
    await add();
    await check();
    await fs.writeFile(at("neu"), LATE.replace("Line number 1\n", "Zeile eins\n"));
    await fs.rename(at("neu"), at(SUB));
    expect(await apply()).toEqual({ applied: 0, failed: 1 });
    expect(said()).toContain("geändert");
    expect(await read(SUB)).toContain("Zeile eins");
    expect(listOperations(db, {})).toEqual([]);
  });

  it("sagt, wenn das Laufwerk weg ist", async () => {
    await add();
    await check();
    await fs.rename(path.join(tmp, "movies"), path.join(tmp, "weg"));
    expect(await apply()).toEqual({ applied: 0, failed: 1 });
    expect(listOperations(db, {})).toEqual([]);
    await fs.rename(path.join(tmp, "weg"), path.join(tmp, "movies"));
    expect(await read(SUB)).toBe(LATE);
  });

  it("bei voller Platte bleibt alles, wie es war", async () => {
    await add();
    await check();
    // A folder in the way of the new version, so that it cannot be written
    await fs.mkdir(path.join(partialOf(at(SUB)), "x"), { recursive: true });
    expect(await apply()).toEqual({ applied: 0, failed: 1 });
    expect(await read(SUB)).toBe(LATE);
    expect(listOperations(db, {})).toEqual([]);
    expect((await listing()).filter((n) => n.includes("bak"))).toEqual([]);
  });

  it("holt nach einem Absturz den Eintrag in den Verlauf nach", async () => {
    await add();
    await check();
    const part = partialOf(at(SUB));
    await fs.writeFile(part, srt());
    const digest = new Bun.CryptoHasher("sha256").update(srt()).digest("hex");
    await replaceFile(at(SUB), part, {
      expected: await fs.lstat(at(SUB)),
      retimed: { digest, shift: { offsetMs: -2400, scale: 1 } },
      onStep: (step) => setTrackStep(db, at(SUB), step),
    });
    await tracks.recover();
    expect(listOperations(db, {})).toMatchObject([{ action: "retime", digest }]);
    expect(trackSteps(db)).toEqual([]);
  });

  it("abgebrochen bleibt alles, wie es war, und eine zweite Prüfung läuft nicht daneben", async () => {
    await add();
    await subsync.start(titleId);
    await expect(subsync.start(titleId)).rejects.toThrow("subsync_error_busy");
    subsync.close(titleId);
    await subsync.idle();
    expect(subsync.get(titleId)).toMatchObject({ state: "cancelled" });
    expect(await read(SUB)).toBe(LATE);
    await expect(subsync.apply(titleId, [{ id: 1, offsetMs: 100, scale: 1, revision: 1 }])).resolves.toEqual({ applied: 0, failed: 0 });
  });

  it("ohne ffmpeg sagt es das", async () => {
    await add();
    subsync = new SubsyncService({ db, bus: new EventBus(), log, ffmpeg: "/gibt/es/nicht", ffprobe: "ffprobe", inFileQueue: (w) => jobs.inFileQueue(w), tidy: async () => {}, refresh }); // biome-ignore format: short
    expect(await check()).toMatchObject({ state: "failed", error: expect.stringContaining("subsync_error_noFfmpeg") });
  });

  it("ein geladener Untertitel bleibt nach dem Anpassen als Download erkennbar und geht mit ihm zurück", async () => {
    await add();
    await recorded("download", "opensubtitles.com/1");
    await check();
    await apply();
    const [retimed] = listOperations(db, {});
    expect(downloadOf(db, at(SUB))).toMatchObject({ action: "download", digest: retimed!.digest });
    const op = downloadOf(db, at(SUB))!;
    expect(await jobs.undo({ operationIds: [op.id] })).toMatchObject({ undone: 2, failed: [] });
    expect(await listing()).toEqual(["Film (2020).mkv"]);
    expect(listOperations(db, {}).every((o) => o.undoneAt)).toBe(true);
  });

  it("wird ein Umbenennen rückgängig gemacht, gehen die neuen Zeiten zuerst zurück", async () => {
    await add();
    const moved = await recorded("move", at("alt.srt"));
    await check();
    await apply();
    expect(await jobs.undo({ operationIds: [moved.id] })).toMatchObject({ failed: [] });
    expect(await read("alt.srt")).toBe(LATE);
    expect(await listing()).toEqual(["Film (2020).mkv", "alt.srt"]);
  });
});

describe.skipIf(!able)("Nach dem Herunterladen", () => {
  const correct = async (text: string) => {
    await add(text);
    return subsync.correct(at("Film (2020).mkv"), Buffer.from(text), "de");
  };

  it("kommt die Korrektur nur, wenn namarr sicher ist", async () => {
    const fixed = await correct(LATE);
    expect(Math.abs(fixed!.shift.offsetMs + 2400)).toBeLessThan(150);
    expect(Buffer.from(fixed!.bytes).toString()).not.toBe(LATE);
  });

  it("bleibt ein passender oder zu kurzer Untertitel unangetastet", async () => {
    expect(await correct(srt())).toBeUndefined();
    expect(await correct(LATE.split("\n\n").slice(0, 10).join("\n\n"))).toBeUndefined();
  }, 30_000);
});
