import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeOperation, type OperationStep, recoverStep, undoOperation } from "../src/fileops/index.ts";

/** `copy` also makes every move a copy between two drives, which then runs out of space. */
const full = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const error = (code: string) => Object.assign(new Error(`${code}: refused`), { code });
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (full.on && path.basename(path.dirname(from)) !== path.basename(path.dirname(to))) throw error("EXDEV");
      return real.rename(from, to);
    },
  };
});

vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const { Writable } = await import("node:stream");
  const noSpace = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  return {
    ...real,
    createWriteStream: (file: string, o?: object) =>
      full.on ? new Writable({ write: (_c, _e, done) => done(noSpace()) }) : real.createWriteStream(file, o),
  };
});

let dir: string;
let from: string;
let old: string;
let to: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-replace-"));
  from = path.join(dir, "downloads/new.mkv");
  old = path.join(dir, "library/A (2024).avi");
  to = path.join(dir, "library/A (2024).mkv");
  await fs.mkdir(path.dirname(from));
  await fs.mkdir(path.dirname(old));
  await fs.writeFile(from, "neu und besser");
  await fs.writeFile(old, "alt");
});
afterEach(async () => {
  full.on = false;
  await fs.rm(dir, { recursive: true, force: true });
});

const seen = async (file = old) => {
  const st = await fs.stat(file);
  return { file, size: st.size, mtime: Math.floor(st.mtimeMs), inode: st.ino };
};
const names = () => fs.readdir(path.dirname(old)).then((n) => n.sort());

describe("eine Datei durch eine andere ersetzen", () => {
  it("legt die alte Datei als Sicherung beiseite, auch wenn die neue anders endet, und bringt beide zurück", async () => {
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces: await seen(), now: () => 1 });
    expect(result.status).toBe("done");
    expect(await names()).toEqual(["A (2024).avi.namarr-bak-1", "A (2024).mkv"]);
    if (result.status !== "done") return;
    expect(result.record.backup).toBe(`${old}.namarr-bak-1`);

    expect(await undoOperation(result.record)).toEqual({ status: "undone" });
    expect(await names()).toEqual(["A (2024).avi"]);
    expect(await fs.readFile(old, "utf8")).toBe("alt");
    expect(await fs.readFile(from, "utf8")).toBe("neu und besser");
  });

  it("ersetzt nicht, wenn sich die alte Datei seit dem Vergleich geändert hat", async () => {
    const replaces = await seen();
    await fs.writeFile(old, "inzwischen eine andere");
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces });
    expect(result.status).toBe("failed");
    expect(await names()).toEqual(["A (2024).avi"]);
    expect(await fs.readFile(from, "utf8")).toBe("neu und besser");
  });

  it("ersetzt nichts, wenn die alte Datei weg ist", async () => {
    const replaces = await seen();
    await fs.rm(old);
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces });
    expect(result.status).toBe("failed");
    expect(await names()).toEqual([]);
    expect(await fs.readFile(from, "utf8")).toBe("neu und besser");
  });

  it("lässt eine dritte Datei in Ruhe, die schon den neuen Namen trägt", async () => {
    await fs.writeFile(to, "eine dritte");
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces: await seen() });
    expect(result.status).toBe("skipped");
    expect(await fs.readFile(to, "utf8")).toBe("eine dritte");
    expect(await fs.readFile(old, "utf8")).toBe("alt");
  });

  it("stellt die alte Datei wieder her, wenn der Platz beim Kopieren ausgeht", async () => {
    const replaces = await seen();
    full.on = true;
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces });
    expect(result.status).toBe("failed");
    expect(await names()).toEqual(["A (2024).avi"]);
    expect(await fs.readFile(from, "utf8")).toBe("neu und besser");
  });

  it("stellt die alte Datei nach Abbruch wieder her", async () => {
    const replaces = await seen();
    const abort = new AbortController();
    const result = await executeOperation(
      { from, to, action: "copy" },
      { conflict: "overwrite", replaces, abort: abort.signal, onStep: () => abort.abort() },
    );
    expect(result.status).toBe("failed");
    expect(await names()).toEqual(["A (2024).avi"]);
  });

  it("nach einem Absturz zwischen Beiseitelegen und Kopieren liegt die alte Datei wieder an ihrem Platz", async () => {
    let step: OperationStep | undefined;
    await executeOperation(
      { from, to, action: "move" },
      { conflict: "overwrite", replaces: await seen(), now: () => 1, onStep: (s) => (step = s) },
    );
    // As the disk looked right after the old file went aside
    await fs.rename(to, from);
    expect(await recoverStep(step!)).toBeUndefined();
    expect(await names()).toEqual(["A (2024).avi"]);
  });

  it("nimmt nichts zurück, wenn am alten Namen inzwischen eine andere Datei liegt", async () => {
    const result = await executeOperation({ from, to, action: "move" }, { conflict: "overwrite", replaces: await seen() });
    if (result.status !== "done") throw new Error("not done");
    await fs.writeFile(old, "neu entstanden");
    expect((await undoOperation(result.record)).status).toBe("failed");
    expect(await fs.readFile(old, "utf8")).toBe("neu entstanden");
    expect(await fs.readFile(to, "utf8")).toBe("neu und besser");
  });
});
