import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createJob, type Db, insertItems, insertOperation, openDatabase, setSettings } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteBackups, listBackups, olderBackups } from "~/server/backups.server";

let dir: string;
let db: Db;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-trash-album-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "music", kind: "folder" }] });
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);
const there = (file: string) =>
  fs.lstat(file).then(
    () => true,
    () => false,
  );

type Match = { kind: "album" | "series"; track?: { disc: number; position: number }; extraTrack?: boolean; episode?: number };

function item(match: Match) {
  const job = createJob(db, { sourcePaths: [dir], config: { mode: "media", action: "move", conflictPolicy: "overwrite" } });
  return insertItems(db, [
    {
      jobId: job.id,
      sourcePath: at("source"),
      state: "done" as const,
      matchJson: {
        best: { provider: "musicbrainz", kind: match.kind, id: "1", title: "Album" },
        episodes: match.episode ? [{ season: 1, episode: match.episode }] : [],
        track: match.track && { ...match.track, title: "T" },
        extraTrack: match.extraTrack,
      } as never,
    },
  ])[0]!;
}

async function move(by: ReturnType<typeof item>, from: string, to: string, backupPath: string | null = null) {
  const st = await fs.lstat(to);
  insertOperation(db, {
    jobId: by.jobId,
    jobItemId: by.id,
    action: "move",
    fromPath: from,
    toPath: to,
    size: st.size,
    inode: st.ino,
    backupPath,
    createdDirs: [],
    executedAt: new Date(),
  });
}

/** A file matched as `first` replaces the one at "01.flac", and is then matched as `then` and renamed. */
async function replacedThenRenamed(first: Match, then: Match) {
  const [name, later, backup] = [at("01.flac"), at("02.flac"), at("01.flac.namarr-bak-1")];
  await fs.writeFile(backup, "old");
  await fs.writeFile(name, "new");
  await move(item(first), at("download.flac"), name, backup);
  await fs.rename(name, later);
  await move(item(then), name, later);
  return { backup, later };
}

const album = (position: number, disc = 1): Match => ({ kind: "album", track: { disc, position } });

async function goesWith(later: string) {
  const st = await fs.lstat(later);
  return (await olderBackups(db, new Map([[later, { inode: st.ino, size: st.size }]]))).map((b) => b.goes);
}

describe("Papierkorb: zwei Titel eines Albums sind nicht dasselbe", () => {
  it.each([
    ["ein anderer Titel", album(1), album(2)],
    ["dieselbe Nummer auf der zweiten CD", album(1), album(1, 2)],
    ["ein Zusatztitel mit derselben Nummer", album(1), { ...album(1), extraTrack: true }],
    ["zweimal ein Zusatztitel", { ...album(9), extraTrack: true }, { ...album(9), extraTrack: true }],
    ["ohne Titel", { kind: "album" }, { kind: "album" }],
  ] satisfies [string, Match, Match][])("auf %s korrigiert: die alte Datei bleibt", async (_name, first, then) => {
    const { backup, later } = await replacedThenRenamed(first, then);
    expect((await listBackups(db))[0]).toMatchObject({ replaced: false, why: "lastCopy" });
    expect(await goesWith(later)).toEqual([false]);
    expect(await deleteBackups(db, { upTo: 1e9 })).toMatchObject({ deleted: 0, kept: 1 });
    expect(await there(backup)).toBe(true);
  });

  it.each([
    ["ein Titel", album(1), album(1)],
    ["eine Folge", { kind: "series", episode: 1 }, { kind: "series", episode: 1 }],
  ] satisfies [string, Match, Match][])("nur umbenannt (%s): die alte Datei darf gehen", async (_name, first, then) => {
    const { backup, later } = await replacedThenRenamed(first, then);
    expect(await goesWith(later)).toEqual([true]);
    expect(await deleteBackups(db, { upTo: 1e9 })).toMatchObject({ deleted: 1 });
    expect(await there(backup)).toBe(false);
  });

  it("auf eine andere Folge korrigiert: die alte Datei bleibt", async () => {
    const { backup } = await replacedThenRenamed({ kind: "series", episode: 1 }, { kind: "series", episode: 2 });
    expect(await deleteBackups(db, { upTo: 1e9 })).toMatchObject({ deleted: 0, kept: 1 });
    expect(await there(backup)).toBe(true);
  });
});
