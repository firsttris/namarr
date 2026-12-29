import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addConversion,
  type Db,
  insertOperation,
  openDatabase,
  saveChecksum,
  setFileMedia,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteBackups, listBackups } from "~/server/backups.server";

let tmp: string;
let dir: string;
let db: Db;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rule-")));
  dir = path.join(tmp, "movies");
  await fs.mkdir(path.join(dir, "Film"), { recursive: true });
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "movies" }] });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const to = () => path.join(dir, "Film", "Film (2020).mkv");
const backup = () => `${to()}.namarr-bak-1`;

/** A replaced file that may go: everything about it is as it should be. */
async function replaced(over: object = {}) {
  await fs.writeFile(to(), "new version");
  await fs.writeFile(backup(), "old");
  const st = await fs.lstat(to());
  insertOperation(db, {
    jobId: null,
    jobItemId: null,
    action: "move",
    fromPath: path.join(dir, "dl.mkv"),
    toPath: to(),
    size: st.size,
    inode: st.ino,
    mtime: Math.floor(st.mtimeMs),
    backupPath: backup(),
    removed: { audio: 0, subtitles: 0, size: 3 },
    createdDirs: [],
    executedAt: new Date(),
    ...over,
  });
}

function filed(media: object | null) {
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "1",
    kind: "movie",
    title: "Film",
    rootFolder: dir,
  });
  const file = upsertLibraryFile(db, { titleId: title.id, path: to(), size: 11 });
  setFileMedia(db, file, media as never, null);
}

const empty = () => deleteBackups(db, { operationIds: [1] });
const there = () =>
  fs.lstat(backup()).then(
    () => true,
    () => false,
  );

describe("Die Regel fürs endgültige Löschen", () => {
  it("sagt ja, wenn alles stimmt", async () => {
    await replaced();
    expect(await empty()).toEqual({ deleted: 1, bytes: 3, kept: 0 });
    expect(await there()).toBe(false);
  });

  it.each<[string, string, () => unknown]>([
    ["die Datei hat eine andere Größe als notiert", "changed", () => fs.writeFile(backup(), "longer")],
    ["sie wurde nach dem Vorgang geschrieben", "changed", () => fs.utimes(backup(), new Date(), new Date(Date.now() + 3_600_000))],
    ["die Dateiprüfung las sie in anderer Größe", "changed", () => saveChecksum(db, backup(), { value: "x", size: 99 } as never)],
    [
      "gerade wird an der neuen Datei umgewandelt",
      "busy",
      () => addConversion(db, { fileId: 1, path: to(), size: 1, mtime: 1, format: "h265", quality: "balanced", state: "running" }),
    ],
    ["die neue Datei fehlt", "lastCopy", () => fs.rm(to())],
    ["die neue Datei ist leer", "damaged", () => fs.writeFile(to(), "")],
    [
      "die neue Datei ist dieselbe wie die im Papierkorb, nur unter anderem Namen",
      "lastCopy",
      async () => {
        await fs.rm(to());
        await fs.link(backup(), to());
      },
    ],
    ["die Dateiprüfung führt die neue als beschädigt", "damaged", () => saveChecksum(db, to(), { state: "damaged" } as never)],
    ["ffprobe konnte mit der neuen nichts anfangen", "damaged", () => filed({ problem: "broken" })],
  ])("nein, wenn %s", async (_, why, change) => {
    await replaced();
    await change();
    expect(await empty()).toMatchObject({ deleted: 0, kept: 1, stayed: [{ why }] });
    expect(await there()).toBe(true);
  });

  /** The new file of a run with the action "symlink": a link into the download folder. */
  async function linked(target: () => string) {
    await replaced({ action: "symlink", fromPath: target() });
    await fs.rm(to());
    await fs.symlink(target(), to());
  }
  const download = () => path.join(tmp, "download.mkv");

  it("ja, wenn die neue Datei ein Link ist, der zu einer echten Datei führt", async () => {
    await fs.writeFile(download(), "the new one");
    await linked(download);
    expect(await empty()).toMatchObject({ deleted: 1 });
    expect(await there()).toBe(false);
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ["der Link ins Leere führt", "lastCopy", () => linked(download)],
    [
      "der Link in den Papierkorb führt",
      "lastCopy",
      async () => {
        await fs.writeFile(`${download()}.namarr-bak-7`, "set aside");
        await linked(() => `${download()}.namarr-bak-7`);
      },
    ],
    ["der Link zu genau der Datei führt, die gelöscht würde", "lastCopy", () => linked(backup)],
    [
      "die Datei am Ende des Links beschädigt ist",
      "damaged",
      async () => {
        await fs.writeFile(download(), "the new one");
        await linked(download);
        saveChecksum(db, download(), { state: "damaged" } as never);
      },
    ],
  ])("nein, wenn %s", async (_, why, set) => {
    await set();
    expect(await empty()).toMatchObject({ deleted: 0, stayed: [{ why }] });
    expect(await there()).toBe(true);
  });

  const other = () => path.join(tmp, "other.mkv");
  /** A link namarr made, which by now does not lead where it did. */
  async function retargeted(to_: () => Promise<unknown>) {
    await fs.writeFile(download(), "the new one");
    await linked(download);
    await fs.rm(to());
    await to_();
  }

  it.each<[string, string, () => Promise<unknown>]>([
    [
      "der Link inzwischen zu einem anderen Film führt",
      "lastCopy",
      () =>
        retargeted(async () => {
          await fs.writeFile(other(), "another film");
          await fs.symlink(other(), to());
        }),
    ],
    [
      "die Datei am Ende über einen zweiten Link die im Papierkorb ist",
      "lastCopy",
      async () => {
        await linked(download);
        await fs.symlink(backup(), download());
      },
    ],
    [
      "die Datei am Ende ein zweiter Name der Datei im Papierkorb ist",
      "lastCopy",
      async () => {
        await linked(download);
        await fs.link(backup(), download());
      },
    ],
    [
      "die Datei am Ende leer ist",
      "damaged",
      async () => {
        await fs.writeFile(download(), "");
        await linked(download);
      },
    ],
    [
      "der Schaden unter dem Namen des Links notiert ist",
      "damaged",
      async () => {
        await fs.writeFile(download(), "the new one");
        await linked(download);
        saveChecksum(db, to(), { state: "unreadable" } as never);
      },
    ],
    [
      "den Link nicht namarr gelegt hat",
      "lastCopy",
      async () => {
        await replaced();
        await fs.writeFile(download(), "the new one");
        await fs.rm(to());
        await fs.symlink(download(), to());
      },
    ],
  ])("nein, wenn %s", async (_, why, set) => {
    await set();
    expect(await empty()).toMatchObject({ deleted: 0, stayed: [{ why }] });
    expect(await there()).toBe(true);
  });

  it("zeigt eine Datei hinter einem verlinkten Ordner mit dem Grund und löscht sie nie", async () => {
    await replaced();
    await fs.rename(path.join(dir, "Film"), path.join(dir, "real"));
    await fs.symlink(path.join(dir, "real"), path.join(dir, "Film"));
    expect(await listBackups(db)).toMatchObject([{ replaced: false, why: "linked" }]);
    expect(await empty()).toMatchObject({ deleted: 0, stayed: [{ why: "linked" }] });
    expect(await there()).toBe(true);
  });

  it("nein, und nichts wird angefasst, wenn der Ordner nicht mehr zu namarr gehört", async () => {
    await replaced();
    setSettings(db, { folders: [{ path: path.join(tmp, "other"), name: "other", kind: "movies" }] });
    expect(await empty()).toMatchObject({ deleted: 0 });
    expect(await there()).toBe(true);
  });

  it("nein, wenn unterwegs ein Link liegt, auch in einen bekannten Ordner", async () => {
    await replaced();
    await fs.rename(path.join(dir, "Film"), path.join(dir, "Anderswo"));
    await fs.symlink(path.join(dir, "Anderswo"), path.join(dir, "Film"));
    expect(await empty()).toMatchObject({ deleted: 0 });
    expect(await there()).toBe(true);
  });

  it("ja, wenn der Bibliotheksordner selbst ein Link ist: so nennen ihn die Einstellungen", async () => {
    const link = path.join(tmp, "library");
    await fs.symlink(dir, link);
    setSettings(db, { folders: [{ path: link, name: "movies", kind: "movies" }] });
    await replaced();
    expect(await empty()).toMatchObject({ deleted: 1 });
  });

  it.each<[string, (op: { size: number; inode: number; mtime: number }) => object]>([
    ["die Größe", (op) => ({ ...op, size: op.size + 1 })],
    ["die Inode", (op) => ({ ...op, inode: op.inode + 1 })],
    ["die Änderungszeit", (op) => ({ ...op, mtime: op.mtime - 10_000 })],
  ])("nein bei einer gelöschten Datei, wenn %s nicht stimmt", async (_, change) => {
    await fs.writeFile(backup(), "old");
    const st = await fs.lstat(backup());
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "delete",
      fromPath: to(),
      toPath: backup(),
      backupPath: backup(),
      createdDirs: [],
      executedAt: new Date(),
      ...(change({ size: st.size, inode: st.ino, mtime: Math.floor(st.mtimeMs) }) as { size: number; inode: number }),
    });
    expect(await empty()).toMatchObject({ deleted: 0, stayed: [{ why: "changed" }] });
    expect(await there()).toBe(true);
  });

  it("zählt Platz nicht als frei, den ein zweiter Name festhält", async () => {
    await replaced();
    await fs.link(backup(), path.join(tmp, "seeding.mkv"));
    expect(await empty()).toEqual({ deleted: 1, bytes: 0, kept: 0 });
  });
});
