import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, openDatabase, setSettings } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listSources } from "~/server/rename.server";

let tmp: string;
let db: Db;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-roots-")));
  db = openDatabase(":memory:");
  await fs.mkdir(path.join(tmp, "allowed"), { recursive: true });
  await fs.mkdir(path.join(tmp, "private"), { recursive: true });
  await fs.writeFile(path.join(tmp, "private/secret.mkv"), "x".repeat(100));
  setSettings(db, { folders: [{ path: path.join(tmp, "allowed"), name: "allowed", kind: "folder" }] });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("Umbenennen: die Ordnerliste bleibt in den erlaubten Ordnern", () => {
  it("eine Verknüpfung nach draußen steht nicht in der Liste und wird nicht geöffnet", async () => {
    await fs.symlink(path.join(tmp, "private"), path.join(tmp, "allowed/link"));
    await fs.symlink(path.join(tmp, "private/secret.mkv"), path.join(tmp, "allowed/film.mkv"));
    await fs.mkdir(path.join(tmp, "allowed/real"));
    await fs.symlink(path.join(tmp, "allowed/real"), path.join(tmp, "allowed/shortcut"));
    const list = await listSources(db, path.join(tmp, "allowed"));
    // One that stays inside is a folder like any other; the others tell nothing, not even a size
    expect(list.entries.map((e) => [e.name, e.dir])).toEqual([
      ["real", true],
      ["shortcut", true],
    ]);
    await expect(listSources(db, path.join(tmp, "allowed/link"))).rejects.toThrow();
    await expect(listSources(db, path.join(tmp, "allowed/../private"))).rejects.toThrow();
  });
});
