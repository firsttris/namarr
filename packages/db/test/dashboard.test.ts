import { describe, expect, it } from "vitest";
import {
  addToInbox,
  createJob,
  dashboardStats,
  inboxCountUnder,
  inboxShares,
  insertItems,
  insertOperation,
  type JobConfig,
  markUndone,
  openDatabase,
  RENAMED_DAYS,
} from "../src/index.ts";

const config: JobConfig = { mode: "media", action: "test", conflictPolicy: "skip" };
const fresh = () => openDatabase(":memory:");

describe("Dashboard", () => {
  it("Kennzahlen", () => {
    const db = fresh();
    const job = createJob(db, { sourcePaths: ["/a"], config });
    const items = insertItems(db, [
      { jobId: job.id, sourcePath: "/a/1.mkv", state: "done", confidence: 0.95 },
      { jobId: job.id, sourcePath: "/a/2.mkv", state: "done", confidence: 0.97 },
      { jobId: job.id, sourcePath: "/a/3.mkv", state: "needs_review", confidence: 0.7 },
      { jobId: job.id, sourcePath: "/a/4.mkv", state: "skipped", confidence: 0 },
    ]);
    insertOperation(db, { jobId: job.id, action: "hardlink", fromPath: "/a/1.mkv", toPath: "/b/1.mkv", size: 1, inode: 1 });
    insertOperation(db, { jobId: job.id, action: "hardlink", fromPath: "/a/2.mkv", toPath: "/b/2.mkv", size: 1, inode: 2 });
    addToInbox(db, items[2]!.id, "x");
    expect(dashboardStats(db)).toMatchObject({
      renamedToday: 2,
      inboxOpen: 1,
      autoRate: 2 / 3,
      autoFiles: { auto: 2, total: 3 },
      undoable: 2,
    });
  });

  it("ohne Dateien der letzten 7 Tage keine Auto-Quote", () => {
    expect(dashboardStats(fresh())).toMatchObject({ autoRate: null, autoFiles: { auto: 0, total: 0 } });
  });

  it("heute umbenannt zählt Dateien wie der Job: eine Folge samt Untertitel ist eine", () => {
    const db = fresh();
    const job = createJob(db, { sourcePaths: ["/a"], config });
    const [episode] = insertItems(db, [{ jobId: job.id, sourcePath: "/a/1.mkv", state: "done", confidence: 0.95 }]);
    const op = { jobId: job.id, jobItemId: episode!.id, action: "move", size: 1 };
    insertOperation(db, { ...op, fromPath: "/a/1.mkv", toPath: "/b/1.mkv", inode: 1 });
    insertOperation(db, { ...op, fromPath: "/a/1.de.srt", toPath: "/b/1.de.srt", inode: 2 });
    expect(dashboardStats(db)).toMatchObject({ renamedToday: 1, undoable: 2 });
  });

  it("umbenannt pro Tag: 14 Tage bis heute, Dateien wie der Job, Rückgängiges zählt nicht", () => {
    const db = fresh();
    const now = new Date(2026, 11, 21, 15, 0);
    const day = (offset: number, hour = 12) => new Date(2026, 11, 21 - offset, hour);
    const job = createJob(db, { sourcePaths: ["/a"], config });
    const [episode] = insertItems(db, [{ jobId: job.id, sourcePath: "/a/1.mkv", state: "done", confidence: 0.95 }]);
    const op = (n: number, executedAt: Date, jobItemId?: number) =>
      insertOperation(db, {
        jobId: job.id,
        jobItemId,
        action: "move",
        fromPath: `/a/${n}`,
        toPath: `/b/${n}`,
        size: 1,
        inode: n,
        executedAt,
      });
    // Today: an episode with its subtitle (one file) and a loose file
    op(1, day(0, 8), episode!.id);
    op(2, day(0, 8), episode!.id);
    op(3, day(0, 9));
    // Yesterday just before midnight, three days ago one undone, 13 days ago the first bar, 14 days ago too old
    op(4, day(1, 23));
    markUndone(db, [op(5, day(3)).id]);
    op(6, day(13, 0));
    op(7, day(14, 23));
    const stats = dashboardStats(db, now);
    expect(stats.renamedByDay).toHaveLength(RENAMED_DAYS);
    expect(stats.renamedByDay[0]).toEqual({ day: "2026-12-08", files: 1 });
    expect(stats.renamedByDay.slice(-4)).toEqual([
      { day: "2026-12-18", files: 0 },
      { day: "2026-12-19", files: 0 },
      { day: "2026-12-20", files: 1 },
      { day: "2026-12-21", files: 2 },
    ]);
    expect(stats.renamedToday).toBe(2);
  });

  it("umbenannt pro Tag über den Monatswechsel", () => {
    const stats = dashboardStats(fresh(), new Date(2026, 2, 3, 10));
    expect(stats.renamedByDay.map((d) => d.day).slice(0, 2)).toEqual(["2026-02-18", "2026-02-19"]);
    expect(stats.renamedByDay.at(-1)).toEqual({ day: "2026-03-03", files: 0 });
  });

  it("Eingang geteilt in sicher, zu prüfen und ohne Treffer", () => {
    const db = fresh();
    expect(inboxShares(db, 0.8)).toEqual({ sure: 0, check: 0, unmatched: 0 });
    const job = createJob(db, { sourcePaths: ["/a"], config });
    const items = insertItems(db, [
      { jobId: job.id, sourcePath: "/a/1.mkv", state: "needs_review", confidence: 0.85, targetPath: "/b/1.mkv" },
      { jobId: job.id, sourcePath: "/a/2.mkv", state: "needs_review", confidence: 0.8, targetPath: "/b/2.mkv" },
      { jobId: job.id, sourcePath: "/a/3.mkv", state: "needs_review", confidence: 0.6, targetPath: "/b/3.mkv" },
      // Sure enough, but nothing to approve: without a target it is no match
      { jobId: job.id, sourcePath: "/a/4.mkv", state: "needs_review", confidence: 0.9 },
      { jobId: job.id, sourcePath: "/a/5.mkv", state: "needs_review", confidence: 0 },
      // Not in the inbox
      { jobId: job.id, sourcePath: "/a/6.mkv", state: "done", confidence: 0.99, targetPath: "/b/6.mkv" },
    ]);
    for (const it of items.slice(0, 5)) addToInbox(db, it.id, "x");
    expect(inboxShares(db, 0.8)).toEqual({ sure: 2, check: 1, unmatched: 2 });
  });

  it("Inbox pro Watch-Folder, auch über eine Seite hinaus", () => {
    const db = fresh();
    const job = createJob(db, { sourcePaths: ["/dl/tv"], config });
    const items = insertItems(
      db,
      Array.from({ length: 60 }, (_, i) => ({ jobId: job.id, sourcePath: `/dl/tv/${i}.mkv`, state: "needs_review" as const })),
    );
    const other = insertItems(db, [{ jobId: job.id, sourcePath: "/dl/tvx/a.mkv", state: "needs_review" as const }]);
    for (const it of [...items, ...other]) addToInbox(db, it.id, "x");
    expect(inboxCountUnder(db, "/dl/tv")).toBe(60);
    expect(inboxCountUnder(db, "/dl/tv/")).toBe(60);
    expect(inboxCountUnder(db, "/dl")).toBe(61);
  });

  it("Auto-Quote nach der Schwelle des Jobs", () => {
    const db = fresh();
    const lenient = createJob(db, { sourcePaths: ["/a"], config: { ...config, autoThreshold: 0.8 } });
    const strict = createJob(db, { sourcePaths: ["/b"], config: { ...config, autoThreshold: 0.95 } });
    insertItems(db, [
      { jobId: lenient.id, sourcePath: "/a/1.mkv", state: "done", confidence: 0.85 },
      { jobId: lenient.id, sourcePath: "/a/2.mkv", state: "done", confidence: 0.82 },
      { jobId: strict.id, sourcePath: "/b/1.mkv", state: "needs_review", confidence: 0.92 },
    ]);
    // Sure by 0.8, but not by 0.9; the 0.92 is not sure by 0.95.
    expect(dashboardStats(db).autoRate).toBe(2 / 3);
  });
});
