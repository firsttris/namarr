import { describe, expect, it } from "vitest";
import {
  addToInbox,
  createJob,
  insertItems,
  insertOperation,
  type JobConfig,
  jobOutcomes,
  listActionHistory,
  listJobHistory,
  markUndone,
  openDatabase,
  undoableActions,
  updateJob,
} from "../src/index.ts";

const config: JobConfig = { mode: "media", action: "move", conflictPolicy: "skip" };
const fresh = () => openDatabase(":memory:");
type Db = ReturnType<typeof fresh>;

const series = (title: string, season: number) =>
  ({ best: { title, kind: "series", id: "1", provider: "tmdb" }, episodes: [{ season, episode: 1 }] }) as never;
const movie = (title: string, year: number) => ({ best: { title, year, kind: "movie", id: "2", provider: "tmdb" }, episodes: [] }) as never;

function job(
  db: Db,
  values: Partial<Parameters<typeof createJob>[1]> & { status?: "ready" | "done" | "failed" | "executing"; error?: string },
  items: { state: "done" | "failed" | "needs_review" | "ready" | "skipped"; match?: never; error?: string; waits?: boolean }[] = [],
) {
  const { status, error, ...rest } = values;
  const made = createJob(db, { sourcePaths: ["/downloads/Some.Release"], config, ...rest });
  if (status) updateJob(db, made.id, { status, error });
  const rows = insertItems(
    db,
    items.map((i, n) => ({
      jobId: made.id,
      sourcePath: `/downloads/${made.id}/${n}.mkv`,
      state: i.state,
      matchJson: i.match,
      error: i.error,
    })),
  );
  items.forEach((i, n) => {
    if (i.waits) addToInbox(db, rows[n]!.id, "x");
  });
  return made.id;
}

describe("Jobs im Verlauf", () => {
  it("nennt Titel mit Staffel oder Jahr, sonst Ordner oder Datei, bei einer Prüfung den Ordner", () => {
    const db = fresh();
    job(db, { status: "done" }, [
      { state: "done", match: series("Hafenlichter", 1) },
      { state: "done", match: series("Hafenlichter", 1) },
    ]);
    job(db, { status: "done" }, [{ state: "done", match: movie("Sommer in Grünberg", 2019) }]);
    job(db, { status: "done", sourcePaths: ["/downloads/tv/Unknown.Release.1080p"] });
    job(db, { status: "ready", config: { ...config, action: "test", check: "/media/Filme" } });
    expect(listJobHistory(db, {}, 10).rows.map((r) => r.name)).toEqual([
      "Filme",
      "Unknown.Release.1080p",
      "Sommer in Grünberg (2019)",
      "Hafenlichter S01",
    ]);
  });

  it("sagt, was aus einem Job wurde", () => {
    const db = fresh();
    const review = job(db, { status: "done" }, [{ state: "done" }, { state: "needs_review", waits: true }]);
    const partly = job(db, { status: "done" }, [{ state: "done" }, { state: "failed", error: "Kein Platz" }]);
    const failed = job(db, { status: "failed", error: "Kaputt" });
    const preview = job(db, { status: "ready" }, [{ state: "ready" }]);
    const running = job(db, { status: "executing" }, [{ state: "ready" }]);
    const done = job(db, { status: "done" }, [{ state: "done" }]);
    // Waiting files win over the status column, also over "failed"
    const waitsAlthoughFailed = job(db, { status: "failed", error: "x" }, [{ state: "needs_review", waits: true }]);
    const rows = new Map(listJobHistory(db, {}, 50).rows.map((r) => [r.id, r]));
    expect(rows.get(review)).toMatchObject({ outcome: "review", waiting: 1, files: 2 });
    expect(rows.get(partly)).toMatchObject({ outcome: "failed", done: 1, failed: 1, reasons: [{ error: "Kein Platz", n: 1 }] });
    expect(rows.get(failed)).toMatchObject({ outcome: "failed", reasons: [{ error: "Kaputt", n: 1 }] });
    expect(rows.get(preview)).toMatchObject({ outcome: "idle", files: 1, done: 0 });
    expect(rows.get(running)?.outcome).toBe("running");
    expect(rows.get(done)?.outcome).toBe("done");
    expect(rows.get(waitsAlthoughFailed)?.outcome).toBe("review");
    const ids = (state: "review" | "done" | "failed") => listJobHistory(db, { state }, 50).rows.map((r) => r.id);
    expect(ids("review")).toEqual([waitsAlthoughFailed, review]);
    expect(ids("failed")).toEqual([waitsAlthoughFailed, failed, partly]);
    expect(ids("done")).toEqual([done]);
    expect(listJobHistory(db, { state: "done" }, 50).counts).toEqual({ all: 7, review: 2, done: 1, failed: 3 });
  });

  it("zählt und filtert über alle Jobs, nicht nur über die geladene Seite", () => {
    const db = fresh();
    for (let i = 0; i < 5; i++) job(db, { status: "done", kind: "watch" }, [{ state: "done", match: series("Moorland", 3) }]);
    job(db, { status: "done", kind: "quasarr" }, [{ state: "done", match: series("Moorland", 3) }]);
    const list = listJobHistory(db, { type: "watch", search: "moorland s03" }, 2);
    expect(list.rows).toHaveLength(2);
    expect(list.total).toBe(5);
    expect(list.counts).toMatchObject({ all: 5, done: 5 });
    expect(listJobHistory(db, { type: "download" }, 10).total).toBe(1);
  });

  it("sucht nach Nummer, und % ist kein Platzhalter", () => {
    const db = fresh();
    const first = job(db, { status: "done", sourcePaths: ["/d/100% Wolf"] });
    job(db, { status: "done", sourcePaths: ["/d/1000 Wolf"] });
    expect(listJobHistory(db, { search: `#${first}` }, 10).rows.map((r) => r.id)).toEqual([first]);
    expect(listJobHistory(db, { search: "100%" }, 10).rows.map((r) => r.id)).toEqual([first]);
    // The folders above are not the name
    expect(listJobHistory(db, { search: "/d/" }, 10).total).toBe(0);
  });

  it("findet Umlaute und Akzente, egal wie groß geschrieben", () => {
    const db = fresh();
    const titled = job(db, { status: "done" }, [{ state: "done", match: movie("Über den Wolken", 2019) }]);
    const folder = job(db, { status: "done", sourcePaths: ["/d/ÉTOILE.Öde.1080p"] });
    insertOperation(db, { action: "move", fromPath: "/d/Ärger.mkv", toPath: "/m/ÄRGER.mkv", size: 1, inode: 1 });
    const ids = (search: string) => listJobHistory(db, { search }, 10).rows.map((r) => r.id);
    expect(ids("über")).toEqual([titled]);
    expect(ids("ÜBER DEN")).toEqual([titled]);
    expect(ids("étoile.öde")).toEqual([folder]);
    expect(listActionHistory(db, { search: "ärger" }, 10).total).toBe(1);
    expect(undoableActions(db, { search: "/M/ärger" })).toHaveLength(1);
  });

  it("filtert nach Zeitraum: ab dem Anfang, vor dem Ende", () => {
    const db = fresh();
    const made = job(db, { status: "done" });
    const at = listJobHistory(db, {}, 1).rows[0]!.createdAt;
    expect(listJobHistory(db, { from: at }, 10).rows.map((r) => r.id)).toEqual([made]);
    expect(listJobHistory(db, { to: at }, 10).total).toBe(0);
  });

  it("nennt einen Job erst fertig erledigt, wenn nichts mehr offen oder fehlgeschlagen ist", () => {
    const db = fresh();
    const clean = job(db, { status: "done" }, [{ state: "done" }, { state: "skipped" }]);
    const open = job(db, { status: "done" }, [{ state: "done" }, { state: "ready" }]);
    const partly = job(db, { status: "done" }, [{ state: "done" }, { state: "failed" }]);
    const outcomes = jobOutcomes(db, [clean, open, partly]);
    expect([clean, open, partly].map((id) => outcomes.get(id)?.complete)).toEqual([true, false, false]);
  });
});

describe("Aktionen im Verlauf", () => {
  const op = (db: Db, fromPath: string, action = "move", jobId: number | null = null) =>
    insertOperation(db, { action, jobId, fromPath, toPath: `/media${fromPath}`, size: 1, inode: 1 }).id;

  it("zählt Ausgeführte und Zurückgenommene unter den anderen Filtern", () => {
    const db = fresh();
    const a = op(db, "/a.mkv");
    op(db, "/b.mkv");
    op(db, "/c.mkv", "copy");
    markUndone(db, [a]);
    const list = listActionHistory(db, { action: "move", state: "undone" }, 10);
    expect(list.rows.map((r) => r.id)).toEqual([a]);
    expect(list.counts).toEqual({ all: 2, done: 1, undone: 1 });
    expect(list.total).toBe(1);
    expect(list.actions).toEqual(["copy", "move"]);
  });

  it("alle rückgängig zu machenden, auch jenseits der Seite, ohne schon Zurückgenommene", () => {
    const db = fresh();
    const ids = ["/x1", "/x2", "/x3", "/y"].map((p) => op(db, p));
    markUndone(db, [ids[0]!]);
    expect(undoableActions(db, { search: "x" })).toEqual([ids[2], ids[1]]);
    expect(undoableActions(db, { search: "x", state: "undone" })).toEqual([]);
  });
});
