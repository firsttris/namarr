import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { partialOf, type ReplaceStep, recoverReplace, replaceFile, undoOperation } from "../src/fileops/index.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const OLD = "1\n00:00:01,000 --> 00:00:02,000\na\n";
const NEW = "1\n00:00:03,000 --> 00:00:04,000\na\n";
const retimed = { digest: sha(NEW), shift: { offsetMs: 2000, scale: 1 } };

describe("Untertitel mit neuen Zeiten ersetzen", () => {
  let dir: string;
  let file: string;
  let part: string;
  const read = (f: string) => fs.readFile(f, "utf8");
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-retime-"));
    file = path.join(dir, "Film.de.srt");
    part = partialOf(file);
    await fs.writeFile(file, OLD);
    await fs.writeFile(part, NEW);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it("behält die alte als Sicherung, und Rückgängig bringt sie zurück", async () => {
    const record = await replaceFile(file, part, { retimed });
    expect(record).toMatchObject({ action: "retime", to: file, digest: retimed.digest, shift: retimed.shift });
    expect(await read(record.backup!)).toBe(OLD);
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await read(file)).toBe(OLD);
  });

  it("Rückgängig lässt eine danach bearbeitete Datei in Ruhe, auch bei gleicher Größe", async () => {
    const record = await replaceFile(file, part, { retimed });
    await fs.writeFile(file, NEW.replace("a", "b"));
    expect((await undoOperation(record)).status).toBe("failed");
    expect(await read(file)).toContain("b");
  });

  it("Rückgängig ohne Sicherung löscht nichts", async () => {
    const record = await replaceFile(file, part, { retimed });
    await fs.rm(record.backup!);
    expect((await undoOperation(record)).status).toBe("failed");
    expect(await read(file)).toBe(NEW);
  });

  it("ersetzt keine Datei, die seit der Vorschau eine andere ist", async () => {
    const before = await fs.lstat(file);
    await fs.writeFile(file, "ganz anders, von Hand");
    await expect(replaceFile(file, part, { retimed, expected: before, changedMessage: "changed" })).rejects.toThrow("changed");
    expect(await read(file)).toBe("ganz anders, von Hand");
    expect((await fs.readdir(dir)).filter((n) => n.includes("bak"))).toEqual([]);
  });

  it("holt nach einem Absturz den Eintrag nach, aber nicht für eine inzwischen geänderte Datei", async () => {
    let step: ReplaceStep | undefined;
    const record = await replaceFile(file, part, { retimed, onStep: (s) => (step = s) });
    expect((await recoverReplace(step!)).record).toMatchObject({ action: "retime", digest: retimed.digest, backup: record.backup });
    await fs.writeFile(file, NEW.replace("a", "b"));
    expect((await recoverReplace(step!)).record).toBeUndefined();
  });

  it("nach einem Absturz vor dem Umbenennen ist alles wie vorher", async () => {
    const backup = `${file}.namarr-bak-1`;
    await fs.link(file, backup);
    await recoverReplace({ file, part, backup, size: NEW.length, retimed });
    expect((await fs.readdir(dir)).sort()).toEqual(["Film.de.srt"]);
    expect(await read(file)).toBe(OLD);
  });
});
