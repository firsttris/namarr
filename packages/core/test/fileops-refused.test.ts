import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeOperation, removePartial } from "../src/fileops/index.ts";

/** Two file systems; the download folder is read-only for namarr (other owner, ro mount). */
const refuse = vi.hoisted(() => ({ rm: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const error = (code: string) => Object.assign(new Error(`${code}: refused`), { code });
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (path.basename(path.dirname(from)) !== path.basename(path.dirname(to))) throw error("EXDEV");
      return real.rename(from, to);
    },
    rm: async (p: string, o?: object) => {
      if (refuse.rm && path.basename(path.dirname(p)) === "downloads") throw error("EACCES");
      return real.rm(p, o);
    },
  };
});
let dir: string;
let from: string;
let to: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-refused-"));
  from = path.join(dir, "downloads/a.mkv");
  to = path.join(dir, "library/A (2024).mkv");
  await fs.mkdir(path.dirname(from));
  await fs.mkdir(path.dirname(to));
  await fs.writeFile(from, "neu");
});
afterEach(async () => {
  refuse.rm = false;
  await fs.rm(dir, { recursive: true, force: true });
});

it("Quelle lässt sich nach dem Kopieren nicht löschen: die alte Datei der Bibliothek kommt an ihren Platz zurück", async () => {
  await fs.writeFile(to, "alt");
  refuse.rm = true;
  const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite" });
  expect(result.status).toBe("failed");
  expect(await fs.readdir(path.dirname(to))).toEqual(["A (2024).mkv"]);
  expect(await fs.readFile(to, "utf8")).toBe("alt");
  expect(await fs.readFile(from, "utf8")).toBe("neu");
});

it("ohne alte Datei: eine gescheiterte Operation lässt keine Kopie ohne Verlauf zurück", async () => {
  refuse.rm = true;
  const result = await executeOperation({ from, to, action: "move" });
  expect(result.status).toBe("failed");
  expect(await fs.readdir(path.dirname(to))).toEqual([]);
});

it("die behaltene letzte Kopie überlebt die nächste Kopie auf denselben Namen", async () => {
  const onBytes = () => {
    fsSync.writeFileSync(to, "fremd");
    fsSync.rmSync(from, { force: true });
  };
  const kept = await executeOperation({ from, to, action: "copy" }, { onBytes });
  expect(kept.status).toBe("failed");
  // Visible, and the message names it
  expect(kept.status === "failed" && kept.error).toContain("A (2024) (1).mkv");
  await fs.rm(to);
  const other = path.join(dir, "downloads/b.mkv");
  await fs.writeFile(other, "anderer");
  await executeOperation({ from: other, to, action: "copy" });
  const all = await Promise.all((await fs.readdir(path.dirname(to))).map((f) => fs.readFile(path.join(path.dirname(to), f), "utf8")));
  expect(all).toContain("neu");
});

it("ein Absturz beim Kopieren mit Suffix: der Rest wird beim nächsten Start entfernt", async () => {
  await fs.writeFile(to, "alt");
  // Crash: what the library holds in the middle of the copy. Several blocks, because the file is opened while the
  // first one is read; a later block is read only once an earlier one is written.
  await fs.writeFile(from, Buffer.alloc(20 * 1024 * 1024, "neu"));
  let mid: string[] = [];
  const onBytes = () => {
    mid = fsSync.readdirSync(path.dirname(to)).filter((f) => f.endsWith(".part"));
  };
  await executeOperation({ from, to, action: "copy" }, { conflict: "suffix", onBytes });
  await fs.writeFile(path.join(path.dirname(to), mid[0]!), "ne");
  // The start knows only the planned target of the item (interruptedCopies)
  await removePartial(from, to);
  expect((await fs.readdir(path.dirname(to))).filter((f) => f.endsWith(".part"))).toEqual([]);
});
