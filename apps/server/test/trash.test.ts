import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createJob,
  type Db,
  insertItems,
  insertOperation,
  listItems,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteBackups, listBackups, olderThan } from "~/server/backups.server";
import { listTrash } from "~/server/trash.server";

let dir: string;
let db: Db;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-trash-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "movies" }] });
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);
const there = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

const titleOf = (name: string, externalId: string, kind: "movie" | "series" = "movie") => ({
  provider: "tmdb" as const,
  externalId,
  kind,
  title: name,
  year: 2011,
  poster: null,
  imdbId: null,
  tmdbId: externalId,
  tvdbId: null,
  order: "aired" as const,
  seasonsAsEntries: false,
  rootFolder: dir,
  ignored: false,
  ignoredSeasons: [],
});
const entry = (file: string, over: object = {}) => ({
  path: file,
  size: 3,
  season: null,
  episode: null,
  episodeEnd: null,
  episodes: null,
  quality: "1080p",
  edition: null,
  part: null,
  wrongTarget: null,
  ...over,
});

/** A file as "Clean up" leaves it: under its backup name, with an operation that knows where it came from. */
async function deleted(name: string, restore: object | null = null, executedAt = new Date()) {
  const file = at(name);
  const backup = `${file}.namarr-bak-1`;
  await fs.writeFile(backup, "old");
  const st = await fs.lstat(backup);
  insertOperation(db, {
    jobId: null,
    jobItemId: null,
    action: "delete",
    fromPath: file,
    toPath: backup,
    size: st.size,
    inode: st.ino,
    backupPath: backup,
    restore: restore as never,
    createdDirs: [],
    executedAt,
  });
  return backup;
}

/** A duplicate set aside from the page of its title. */
async function duplicate(name: string, title = titleOf("Film", "1")) {
  const file = at(name);
  const backup = `${file}.namarr-bak-2`;
  await fs.writeFile(backup, "dup");
  const st = await fs.lstat(backup);
  insertOperation(db, {
    jobId: null,
    jobItemId: null,
    action: "move",
    fromPath: file,
    toPath: backup,
    size: st.size,
    inode: st.ino,
    backupPath: null,
    restore: { title, file: entry(file) } as never,
    createdDirs: [],
    executedAt: new Date(),
  });
  return backup;
}

async function keptCopy(name: string) {
  const file = at(name);
  await fs.writeFile(file, "kept");
  const row = upsertLibraryTitle(db, titleOf("Film", "1"));
  upsertLibraryFile(db, { ...entry(file, { size: 4 }), titleId: row.id });
  return file;
}

describe("Papierkorb", () => {
  it("fasst einen gelöschten Film mit allem, was dazugehörte, zu einem Eintrag zusammen", async () => {
    const title = titleOf("Schwarzes Eis", "5");
    await deleted("eis-logo.png");
    await deleted("eis.nfo");
    await deleted("eis.mkv", { title, file: entry(at("eis.mkv")) });
    await deleted("turm.nfo");
    await deleted("turm.mkv", { title: titleOf("Turm", "6"), file: entry(at("turm.mkv")) });
    const trash = await listTrash(db);
    expect(trash.map((e) => [e.title, e.why, e.videos, e.others, e.files.length])).toEqual([
      ["Turm", "deleted", 1, 1, 2],
      ["Schwarzes Eis", "deleted", 1, 2, 3],
    ]);
    expect(trash[1]!.size).toBe(9);
  });

  it("fasst zusammen gelöschte Folgen je Staffel zusammen, getrennte Löschungen nicht", async () => {
    const title = titleOf("Moorland", "7", "series");
    const episode = (season: number, n: number, when?: Date) =>
      deleted(`m-s${season}e${n}.mkv`, { title, file: entry(at(`m-s${season}e${n}.mkv`), { season, episode: n }) }, when);
    await episode(1, 1, new Date("2026-01-01T10:00:00Z"));
    await episode(1, 2, new Date("2026-01-01T10:00:01Z"));
    await episode(2, 1, new Date("2026-01-01T10:00:02Z"));
    await episode(1, 3, new Date("2026-03-01T10:00:00Z"));
    const trash = await listTrash(db);
    expect(trash.map((e) => [e.season, e.episodes])).toEqual([
      [1, [3]],
      [2, [1]],
      [1, [1, 2]],
    ]);
  });

  it("legt nichts zusammen, nur weil eine spätere Löschung einen früheren Zeitpunkt trägt (Uhr verstellt)", async () => {
    await deleted("a.mkv", null, new Date("2026-03-01T10:00:00Z"));
    await deleted("b.mkv", null, new Date("2026-01-01T10:00:00Z"));
    expect(await listTrash(db)).toHaveLength(2);
  });

  it("zeigt ein beiseitegelegtes Duplikat, das sich löschen lässt, solange die andere Datei da ist", async () => {
    const kept = await keptCopy("Film (2011).mkv");
    const backup = await duplicate("film-480p.mkv");
    expect(await listTrash(db)).toMatchObject([{ why: "duplicate", files: [{ protected: false }] }]);
    expect(
      await deleteBackups(db, { operationIds: (await listTrash(db)).flatMap((e) => e.files.map((f) => f.operationId)) }),
    ).toMatchObject({
      deleted: 1,
      kept: 0,
    });
    expect([await there(backup), await there(kept)]).toEqual([false, true]);
  });

  it("löscht ein Duplikat nicht, wenn die andere Datei fehlt: vielleicht die letzte Kopie", async () => {
    const kept = await keptCopy("Film (2011).mkv");
    const backup = await duplicate("film-480p.mkv");
    await fs.rm(kept);
    const trash = await listTrash(db);
    expect(trash).toMatchObject([{ files: [{ protected: true }] }]);
    expect(await deleteBackups(db, { upTo: 1000 })).toMatchObject({ deleted: 0, kept: 1 });
    expect(await there(backup)).toBe(true);
  });

  it("leert Duplikate nie von selbst, auch nicht nach der Frist", async () => {
    await keptCopy("Film (2011).mkv");
    const backup = await duplicate("film-480p.mkv");
    const later = Date.now() + 400 * 24 * 3600 * 1000;
    expect(olderThan(await listBackups(db), 30, later)).toEqual([]);
    expect(await deleteBackups(db, { olderThanDays: 30 }, later)).toMatchObject({ deleted: 0 });
    expect(await there(backup)).toBe(true);
  });

  /** Two episodes of a season, replaced by one job. */
  async function replacedSeason() {
    const job = createJob(db, { sourcePaths: [dir], config: { mode: "media", action: "rename", conflictPolicy: "overwrite" } });
    const best = { provider: "tmdb", kind: "series", id: "7", title: "Moorland" };
    insertItems(
      db,
      [1, 2].map((n) => ({
        jobId: job.id,
        sourcePath: at(`dl-e${n}.mkv`),
        state: "done" as const,
        matchJson: { best, episodes: [{ season: 3, episode: n }] } as never,
      })),
    );
    const out: { to: string; backup: string; along: string }[] = [];
    for (const [i, item] of listItems(db, job.id).items.entries()) {
      const to = at(`Moorland - S03E0${i + 1}.mkv`);
      const backup = `${to}.namarr-bak-3`;
      await fs.writeFile(to, "new");
      await fs.writeFile(backup, "old");
      const st = await fs.lstat(to);
      insertOperation(db, {
        jobId: job.id,
        jobItemId: item.id,
        action: "rename",
        fromPath: item.sourcePath,
        toPath: to,
        size: st.size,
        inode: st.ino,
        backupPath: backup,
        along: [`${to}.de.srt.namarr-bak-3`],
        createdDirs: [],
        executedAt: new Date(),
      });
      out.push({ to, backup, along: `${to}.de.srt.namarr-bak-3` });
    }
    return out;
  }

  it("zeigt die Folgen einer Staffel als einen Eintrag und behält davon nur, was die letzte Kopie sein kann", async () => {
    const [first, second] = await replacedSeason();
    await fs.rm(second!.to);
    const [one, ...rest] = await listTrash(db);
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ season: 3, episodes: [1, 2], why: "replaced", videos: 2 });
    expect(one!.files.map((f) => f.protected)).toEqual([true, false]);
    expect(await deleteBackups(db, { operationIds: one!.files.map((f) => f.operationId) })).toMatchObject({ deleted: 1, kept: 1 });
    expect([await there(first!.backup), await there(second!.backup)]).toEqual([false, true]);
  });

  it("sagt, was nicht gelöscht werden konnte, und lässt den Rest benutzbar", async () => {
    const [first, second] = await replacedSeason();
    // A folder where a file should be cannot be removed like one
    await fs.mkdir(path.join(first!.along, "x"), { recursive: true });
    const [one] = await listTrash(db);
    expect(await deleteBackups(db, { operationIds: one!.files.map((f) => f.operationId) })).toMatchObject({ deleted: 1, kept: 1 });
    expect([await there(first!.backup), await there(second!.backup)]).toEqual([true, false]);
    expect((await listTrash(db))[0]!.files).toHaveLength(1);
  });

  it("bleibt bei 1.000 Einträgen schnell", async () => {
    for (let i = 0; i < 1000; i++)
      await deleted(`f${i}.mkv`, { title: titleOf(`Film ${i}`, String(100 + i)), file: entry(at(`f${i}.mkv`)) });
    const started = performance.now();
    expect(await listTrash(db)).toHaveLength(1000);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
