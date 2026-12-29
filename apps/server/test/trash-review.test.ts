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
  saveChecksum,
  setFileMedia,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { listTrash, restoreTrash } from "~/server/trash.server";

let dir: string;
let db: Db;
let jobs: JobService;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-trash-review-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "movies" }] });
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const provider = new DemoProvider();
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log, notify: async () => {}, notifyInbox: async () => {} });
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);
const there = (file: string) =>
  fs.lstat(file).then(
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
  season: null as number | null,
  episode: null as number | null,
  episodeEnd: null as number | null,
  episodes: null as string[] | null,
  quality: "1080p",
  edition: null as string | null,
  part: null as number | null,
  wrongTarget: null,
  ...over,
});
type Title = ReturnType<typeof titleOf>;

async function setAside(name: string, title: Title, over: object = {}) {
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
    restore: { title, file: entry(file, over) } as never,
    createdDirs: [],
    executedAt: new Date(),
  });
  return backup;
}
async function kept(name: string, title: Title, over: object = {}) {
  const file = at(name);
  await fs.writeFile(file, "kept");
  const row = upsertLibraryTitle(db, title);
  const filed = upsertLibraryFile(db, { ...entry(file, { size: 4, ...over }), titleId: row.id });
  // What ffprobe found is noted apart from the entry
  if ("media" in over) setFileMedia(db, filed, (over as { media: never }).media, null);
  return file;
}
const empty = () => deleteBackups(db, { upTo: 1e9 });
const protectedFiles = async () => (await listTrash(db)).flatMap((e) => e.files.map((f) => f.protected));

const film = () => titleOf("Film", "1");
const show = () => titleOf("Show", "2", "series");

describe("Review: eine andere Datei ersetzt ein Duplikat nur, wenn sie es wirklich tut", () => {
  it.each(["damaged", "unreadable"] as const)("nicht, wenn die Dateiprüfung sie als %s führt", async (state) => {
    const file = await kept("Film (2011).mkv", film());
    saveChecksum(db, file, { state, value: "x" } as never);
    const backup = await setAside("film-480p.mkv", film());
    await empty();
    expect(await there(backup)).toBe(true);
  });

  it("nicht, wenn ffprobe nichts mit ihr anfangen konnte", async () => {
    await kept("Film (2011).mkv", film(), { media: { problem: "broken" } });
    const backup = await setAside("film-480p.mkv", film());
    await empty();
    expect(await there(backup)).toBe(true);
  });

  it("nicht, wenn sie ein Vielfaches ihrer Folge läuft und vielleicht etwas anderes enthält", async () => {
    const media = (duration: number) => ({ duration, audio: [], subtitles: [] });
    const row = upsertLibraryTitle(db, show());
    syncLibraryEpisodes(
      db,
      row.id,
      [1, 2, 3, 4, 5].map((episode) => ({ season: 1, episode, title: "", runtime: episode === 4 ? 21 : 20 })) as never,
    );
    for (const n of [1, 2, 3, 4]) await kept(`s01e0${n}.mkv`, show(), { season: 1, episode: n, media: media(n === 2 ? 3600 : 1200) });
    const backup = await setAside("e02-other.mkv", show(), { season: 1, episode: 2 });
    await empty();
    expect(await there(backup)).toBe(true);
  });

  it.each([
    ["einer anderen Ausgabe", {}, { edition: "Extended" }],
    ["ein anderer Teil", { part: 1 }, { part: 2 }],
    ["ein Trailer", {}, {}],
  ])("nicht %s", async (what, aside, other) => {
    await kept(what === "ein Trailer" ? "Film (2011)-trailer.mkv" : "Film (2011).mkv", film(), other);
    await setAside("film-480p.mkv", film(), aside);
    expect(await protectedFiles()).toEqual([true]);
  });

  it("nicht, wenn nur eine der beiden Folgen noch da ist, und ohne Folgennummer nie", async () => {
    await kept("s01e01.mkv", show(), { season: 1, episode: 1 });
    await kept("special.mkv", show(), { season: null, episode: null });
    await setAside("double.mkv", show(), { season: 1, episode: 1, episodeEnd: 2, episodes: ["1x1", "1x2"] });
    await setAside("nonumber.mkv", show(), { season: null, episode: null });
    expect(await protectedFiles()).toEqual([true, true]);
  });

  it("nicht, wenn sie nur ein Link auf die Datei im Papierkorb ist", async () => {
    const backup = await setAside("film-480p.mkv", film());
    const link = at("Film (2011).mkv");
    await fs.symlink(backup, link);
    upsertLibraryFile(db, { ...entry(link), titleId: upsertLibraryTitle(db, film()).id });
    await empty();
    expect(await there(backup)).toBe(true);
  });

  it("und bei einer ersetzten Datei ebenso nicht", async () => {
    const to = at("Film (2011).mkv");
    const backup = `${to}.namarr-bak-1`;
    await fs.writeFile(backup, "only copy");
    await fs.symlink(backup, to);
    const st = await fs.lstat(to);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: at("dl.mkv"),
      toPath: to,
      size: st.size,
      inode: st.ino,
      backupPath: backup,
      createdDirs: [],
      executedAt: new Date(),
    });
    await empty();
    expect(await there(backup)).toBe(true);
  });

  it("weiß auch ohne gespeicherten Eintrag aus dem Auftrag, was beiseiteliegt", async () => {
    await kept("Film (2011).mkv", film());
    const job = createJob(db, { sourcePaths: [dir], config: { mode: "media", action: "test", conflictPolicy: "skip" } });
    const best = { provider: "tmdb", kind: "movie", id: "1", title: "Film" };
    insertItems(db, [{ jobId: job.id, sourcePath: at("a.mkv"), matchJson: { best, episodes: [] } as never }]);
    const backup = at("a.mkv.namarr-bak-4");
    await fs.writeFile(backup, "dup");
    insertOperation(db, {
      jobId: null,
      jobItemId: listItems(db, job.id).items[0]!.id,
      action: "move",
      fromPath: at("a.mkv"),
      toPath: backup,
      size: 3,
      inode: (await fs.lstat(backup)).ino,
      backupPath: null,
      createdDirs: [],
      executedAt: new Date(),
    });
    expect(await protectedFiles()).toEqual([false]);
  });

  it("löscht nichts, was nicht mehr die Datei ist, die namarr dorthin gelegt hat, und sagt es", async () => {
    await kept("Film (2011).mkv", film());
    const duplicate = await setAside("film-480p.mkv", film());
    await fs.writeFile(duplicate, "something else");
    const gone = at("b.mkv.namarr-bak-1");
    await fs.writeFile(gone, "old");
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "delete",
      fromPath: at("b.mkv"),
      toPath: gone,
      size: 3,
      inode: (await fs.lstat(gone)).ino,
      backupPath: gone,
      createdDirs: [],
      executedAt: new Date(),
    });
    await fs.writeFile(gone, "another file under that name");
    // Still shown, as what stays and why
    expect((await listBackups(db)).map((b) => [b.replaced, b.why])).toEqual([
      [false, "changed"],
      [false, "changed"],
    ]);
    await empty();
    expect([await there(duplicate), await there(gone)]).toEqual([true, true]);
  });

  it("ein entfernter Untertitel lässt sich löschen, und der Eintrag sagt, was er war", async () => {
    await setAside("Film (2011).de.srt", film());
    expect(await listTrash(db)).toMatchObject([{ why: "subtitle", files: [{ protected: false }] }]);
    expect(await listBackups(db)).toMatchObject([{ deleted: true }]);
  });
});

describe("Review: was zu einem Eintrag gehört", () => {
  async function removed(name: string, restore: object | null) {
    const backup = `${at(name)}.namarr-bak-1`;
    await fs.writeFile(backup, "old");
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "delete",
      fromPath: at(name),
      toPath: backup,
      size: 3,
      inode: (await fs.lstat(backup)).ino,
      backupPath: backup,
      restore: restore as never,
      createdDirs: [],
      executedAt: new Date(),
    });
  }

  it("ein Trailer ohne Eintrag geht nicht in den Film davor", async () => {
    await removed("Eis.nfo", null);
    await removed("Eis.mkv", { title: titleOf("Eis", "5"), file: entry(at("Eis.mkv")) });
    await removed("Turm-trailer.mp4", null);
    await removed("Turm.nfo", null);
    await removed("Turm.mkv", { title: titleOf("Turm", "6"), file: entry(at("Turm.mkv")) });
    const trash = await listTrash(db);
    expect(trash.map((e) => [e.title, e.videos, e.files.map((f) => path.basename(f.name)).sort()])).toEqual([
      ["Turm", 1, ["Turm-trailer.mp4", "Turm.mkv", "Turm.nfo"]],
      ["Eis", 1, ["Eis.mkv", "Eis.nfo"]],
    ]);
  });

  /** A run that moved an episode with a subtitle; `replaces`: which of the two took the place of an older file. */
  async function run(replaces: "video" | "subtitle", numbers = [1]) {
    const job = createJob(db, { sourcePaths: [dir], config: { mode: "media", action: "move", conflictPolicy: "overwrite" } });
    const best = { provider: "tmdb", kind: "series", id: "2", title: `Show` };
    insertItems(
      db,
      numbers.map((n) => ({
        jobId: job.id,
        sourcePath: at(`dl${n}.mkv`),
        state: "done" as const,
        matchJson: { best, episodes: [{ season: n, episode: 1 }] } as never,
      })),
    );
    for (const [i, item] of listItems(db, job.id).items.entries()) {
      const n = numbers[i]!;
      for (const ext of [".mkv", ".de.srt"]) {
        const to = at(`Show - S0${n}E01${ext}`);
        await fs.writeFile(to, "new");
        const st = await fs.lstat(to);
        const old = (ext === ".mkv") === (replaces === "video");
        if (old) await fs.writeFile(`${to}.namarr-bak-3`, "old");
        insertOperation(db, {
          jobId: job.id,
          jobItemId: item.id,
          action: "move",
          fromPath: at(`dl${n}${ext}`),
          toPath: to,
          size: st.size,
          inode: st.ino,
          mtime: Math.floor(st.mtimeMs),
          backupPath: old ? `${to}.namarr-bak-3` : null,
          createdDirs: [],
          executedAt: new Date(),
        });
      }
    }
  }

  it("„Zurückholen“ eines ersetzten Untertitels lässt die Folge in der Mediathek", async () => {
    await run("subtitle");
    const [one] = await listTrash(db);
    expect(
      await restoreTrash(
        { jobs },
        one!.files.map((f) => f.operationId),
      ),
    ).toMatchObject({ total: 1, undone: 1 });
    expect(await there(at("Show - S01E01.mkv"))).toBe(true);
  });

  it("„Zurückholen“ einer ersetzten Folge bringt nur, was der Eintrag hält: nichts anderes wird bewegt", async () => {
    await run("video");
    const [one] = await listTrash(db);
    expect(
      await restoreTrash(
        { jobs },
        one!.files.map((f) => f.operationId),
      ),
    ).toMatchObject({ total: 1, undone: 1 });
    expect([await there(at("dl1.mkv")), await there(at("dl1.de.srt")), await there(at("Show - S01E01.de.srt"))]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("„Zurückholen“ lehnt ab, was einen Untertitel mitnähme, den namarr seither geladen hat", async () => {
    await run("video");
    const subtitle = at("Show - S01E01.en.srt");
    await fs.writeFile(subtitle, "lines");
    const st = await fs.lstat(subtitle);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "download",
      fromPath: subtitle,
      toPath: subtitle,
      size: st.size,
      inode: st.ino,
      createdDirs: [],
      executedAt: new Date(),
    });
    const [one] = await listTrash(db);
    const result = await restoreTrash(
      { jobs },
      one!.files.map((f) => f.operationId),
    );
    expect(result).toMatchObject({ undone: 0 });
    expect(result.failed[0]).toContain("trash_undo_more");
    expect([await there(subtitle), await there(at("Show - S01E01.mkv"))]).toEqual([true, true]);
  });

  it("legt die Folgen zweier Staffeln eines Auftrags in zwei Einträge", async () => {
    await run("video", [1, 2]);
    expect((await listTrash(db)).map((e) => e.season).sort()).toEqual([1, 2]);
  });
});
