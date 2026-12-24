import { appendFileSync, rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { executeOperation, undoOperation } from "../src/fileops/index.ts";

let dir: string;
let from: string;
let to: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-vanish-"));
  from = path.join(dir, "a.mkv");
  to = path.join(dir, "library/A (2024).mkv");
  await fs.writeFile(from, "film");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

it("Rückgängig löscht nicht die letzte Kopie, wenn die Quelle beim Kopieren verschwand", async () => {
  const onBytes = (done: number, total: number) => {
    if (done === total) rmSync(from, { force: true });
  };
  const result = await executeOperation({ from, to, action: "copy" }, { onBytes });
  expect(result.status).toBe("done");
  if (result.status !== "done") return;
  expect((await undoOperation(result.record)).status).toBe("failed");
  expect(await fs.readFile(to, "utf8")).toBe("film");
});

it("Rückgängig löscht nicht die letzte Kopie, wenn die Quelle später gelöscht wurde", async () => {
  const result = await executeOperation({ from, to, action: "copy" });
  if (result.status !== "done") throw new Error("copy failed");
  await fs.rm(from);
  expect((await undoOperation(result.record)).status).toBe("failed");
  expect(await fs.readFile(to, "utf8")).toBe("film");
});

it("Quelle wächst beim Kopieren und verschwindet dann: die vollständige Kopie bleibt", async () => {
  let calls = 0;
  const onBytes = () => {
    if (++calls === 1) appendFileSync(from, "ende");
    else rmSync(from, { force: true });
  };
  await executeOperation({ from, to, action: "copy" }, { onBytes });
  expect(calls).toBe(2);
  expect(await fs.readFile(to, "utf8").catch(() => undefined)).toBe("filmende");
});
