import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it } from "vitest";
import { executeOperation, undoOperation } from "../src/fileops/index.ts";

it("Rückgängig gelingt, auch wenn die Sicherung der ersetzten Datei von Hand gelöscht wurde", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-undo-"));
  try {
    const [from, to] = [path.join(tmp, "neu.mkv"), path.join(tmp, "ziel.mkv")];
    await fs.writeFile(from, "neu");
    await fs.writeFile(to, "alt");
    const done = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite" });
    if (done.status !== "done") throw new Error(done.status);
    await fs.unlink(done.record.backup!);
    expect(await undoOperation(done.record)).toEqual({ status: "undone" });
    expect(await fs.readdir(tmp)).toEqual(["neu.mkv"]);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
