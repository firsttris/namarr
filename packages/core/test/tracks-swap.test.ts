import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OperationRecord, partialOf, recoverReplace, replaceFile, undoOperation } from "../src/fileops/index.ts";

/** What the file system refuses, by operation. */
const refuse = vi.hoisted(() => ({ link: "", rename: "" as string, renameOnto: "" }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const error = (code: string) => Object.assign(new Error(`${code}: refused`), { code });
  return {
    ...real,
    link: async (from: string, to: string) => {
      if (refuse.link) throw error(refuse.link);
      return real.link(from, to);
    },
    rename: async (from: string, to: string) => {
      if (refuse.rename && from.endsWith(".part")) throw error(refuse.rename);
      return real.rename(from, to);
    },
  };
});

let dir: string;
const file = () => path.join(dir, "Film (2020).mkv");
const part = () => partialOf(file());
const backup = () => `${file()}.namarr-bak-5`;
const read = (p: string) => fs.readFile(p, "utf8");
const listing = async () => (await fs.readdir(dir)).sort();

beforeEach(async () => {
  Object.assign(refuse, { link: "", rename: "" });
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-swap-"));
  await fs.writeFile(file(), "the old version");
  await fs.writeFile(part(), "new version");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const replace = () => replaceFile(file(), part(), { now: () => 5 });
const NAMES = () => [path.basename(file()), path.basename(backup())];

describe("Neue Fassung an die Stelle der alten", () => {
  it.each(["mit", "ohne"])("%s Hardlinks: neue Datei am alten Namen, die alte als Sicherung", async (how) => {
    if (how === "ohne") refuse.link = "EPERM";
    const record = await replace();
    expect(await read(file())).toBe("new version");
    expect(await read(backup())).toBe("the old version");
    expect(await listing()).toEqual(NAMES());
    expect(record).toMatchObject({ action: "tracks", from: file(), to: file(), backup: backup(), size: 11 });
  });

  it.each(["mit", "ohne"])("%s Hardlinks: scheitert das Umbenennen, bleibt nur die alte Datei", async (how) => {
    if (how === "ohne") refuse.link = "EPERM";
    refuse.rename = "EACCES";
    await expect(replace()).rejects.toThrow("EACCES");
    expect(await read(file())).toBe("the old version");
    expect(await listing()).toEqual([path.basename(part()), path.basename(file())].sort());
  });

  it("überschreibt keine vorhandene Sicherung", async () => {
    await fs.writeFile(backup(), "an earlier one");
    await expect(replace()).rejects.toThrow();
    expect(await read(backup())).toBe("an earlier one");
    expect(await read(file())).toBe("the old version");
  });
});

describe("Nach einem Absturz", () => {
  const step = () => ({ file: file(), part: part(), backup: backup(), size: 11 });

  it("während ffmpeg schreibt: die halbe Datei verschwindet", async () => {
    expect(await recoverReplace({ file: file(), part: part() })).toEqual({ done: true });
    expect(await listing()).toEqual([path.basename(file())]);
  });

  it("vor dem Tausch: nichts hat sich geändert", async () => {
    expect(await recoverReplace(step())).toEqual({ done: true });
    expect(await listing()).toEqual([path.basename(file())]);
  });

  it("nach dem zweiten Namen für die alte Datei: nur der Name bleibt, den sie hatte", async () => {
    await fs.link(file(), backup());
    expect(await recoverReplace(step())).toEqual({ done: true });
    expect(await listing()).toEqual([path.basename(file())]);
    expect(await read(file())).toBe("the old version");
  });

  it("ohne Hardlinks zwischen den beiden Umbenennungen: die alte Datei kommt zurück", async () => {
    await fs.rename(file(), backup());
    expect(await recoverReplace(step())).toEqual({ done: true });
    expect(await listing()).toEqual([path.basename(file())]);
    expect(await read(file())).toBe("the old version");
  });

  it("nach dem Tausch: der Verlauf bekommt ihn nach", async () => {
    await replace();
    const { record } = await recoverReplace(step());
    expect(record).toMatchObject({ action: "tracks", backup: backup(), size: 11 });
    expect(await listing()).toEqual(NAMES());
    expect(await undoOperation(record!)).toEqual({ status: "undone" });
    expect(await read(file())).toBe("the old version");
  });

  it("und jemand hat eine andere Datei an den Namen gelegt: die Sicherung bleibt", async () => {
    await replace();
    await fs.writeFile(file(), "somebody else's file");
    expect(await recoverReplace(step())).toEqual({ done: true });
    expect(await read(backup())).toBe("the old version");
  });

  it("das Laufwerk fehlt: nichts wird angefasst, später noch einmal", async () => {
    await fs.rm(file());
    await fs.rm(part());
    expect(await recoverReplace(step())).toEqual({ done: false });
  });

  it("die Datei wurde währenddessen verschoben: die halbe Datei geht", async () => {
    await fs.rm(file());
    expect(await recoverReplace({ file: file(), part: part() })).toEqual({ done: true });
    expect(await listing()).toEqual([]);
  });
});

describe("Rückgängig", () => {
  let record: OperationRecord;
  beforeEach(async () => {
    record = await replace();
  });

  it("holt die alte Datei in einem Schritt zurück", async () => {
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await listing()).toEqual([path.basename(file())]);
    expect(await read(file())).toBe("the old version");
  });

  it("löscht die neue Datei nicht, wenn die Sicherung schon weg ist", async () => {
    await fs.rm(backup());
    expect(await undoOperation(record)).toMatchObject({ status: "failed", reason: expect.stringContaining("fileops_undo_noBackup") });
    expect(await read(file())).toBe("new version");
  });

  it("fasst eine seither geänderte Datei nicht an", async () => {
    await fs.writeFile(file(), "edited since then, longer");
    expect(await undoOperation(record)).toMatchObject({ status: "failed" });
    expect(await read(backup())).toBe("the old version");
  });
});
