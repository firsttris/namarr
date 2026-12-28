import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupNameOf, type OperationRecord, undoOperation } from "../src/fileops/index.ts";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-delete-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

/** A film that was moved aside to be deleted. */
async function deleted(): Promise<OperationRecord> {
  const from = path.join(dir, "Film (2020).mkv");
  const to = backupNameOf(from, 1);
  await fs.writeFile(to, "film");
  const st = await fs.lstat(to);
  return { action: "delete", from, to, size: st.size, inode: st.ino, mtime: st.mtimeMs, backup: to, createdDirs: [] };
}

describe("Gelöschtes zurückholen", () => {
  it("gibt der Datei ihren Namen zurück", async () => {
    const op = await deleted();
    expect(await undoOperation(op)).toEqual({ status: "undone" });
    expect(await fs.readdir(dir)).toEqual(["Film (2020).mkv"]);
  });

  it("überschreibt keine neue Datei unter dem alten Namen", async () => {
    const op = await deleted();
    await fs.writeFile(op.from, "neu");
    expect((await undoOperation(op)).status).toBe("failed");
    expect(await fs.readFile(op.from, "utf8")).toBe("neu");
    expect(await fs.readFile(op.to, "utf8")).toBe("film");
  });

  it("lässt eine seither veränderte Datei liegen", async () => {
    const op = await deleted();
    await fs.writeFile(op.to, "anderes");
    expect((await undoOperation(op)).status).toBe("failed");
    await expect(fs.lstat(op.from)).rejects.toThrow();
  });

  it("sagt, dass nichts mehr da ist, wenn die Datei endgültig gelöscht wurde", async () => {
    const op = await deleted();
    await fs.rm(op.to);
    expect((await undoOperation(op)).status).toBe("failed");
  });
});
