import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { undoOperation, writeNfo } from "../src/fileops/index.ts";
import { episodeNfo, numbersInNfo, renumberNfo } from "../src/nfo/index.ts";

/** Which call fails, and how: a full disk and a read-only folder cannot be made for root. */
const fail = vi.hoisted(() => ({ on: undefined as undefined | { call: "writeFile" | "link" | "rename"; code: string } }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const guard =
    <A extends unknown[], R>(call: string, fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (fail.on?.call === call) throw Object.assign(new Error(`${fail.on.code}: refused`), { code: fail.on.code });
      return fn(...args);
    };
  return { ...real, writeFile: guard("writeFile", real.writeFile), link: guard("link", real.link), rename: guard("rename", real.rename) };
});

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-nfo-"));
  file = path.join(dir, "a.nfo");
});
afterEach(async () => {
  fail.on = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

const written = async (content: string, over?: string) => {
  const result = await writeNfo(file, content, over);
  if (result.status !== "done") throw new Error(result.error);
  return result.record;
};

describe("Infodatei schreiben", () => {
  it("überschreibt ohne Auftrag nichts", async () => {
    await fs.writeFile(file, "mine");
    expect((await writeNfo(file, "ours")).status).toBe("failed");
    expect(await fs.readFile(file, "utf8")).toBe("mine");
  });

  it.each([
    ["ENOSPC", "nfo_error_full"],
    ["EDQUOT", "nfo_error_full"],
    ["EACCES", "nfo_error_readOnly"],
    ["EROFS", "nfo_error_readOnly"],
  ])("sagt bei %s verständlich, was los ist, und lässt alles wie es war", async (code, key) => {
    fail.on = { call: "writeFile", code };
    const created = await writeNfo(file, "new");
    expect(created).toMatchObject({ status: "failed", error: expect.stringContaining(key) });
    expect(await fs.readdir(dir)).toEqual([]);
    fail.on = undefined;
    const first = await written("old");
    fail.on = { call: "writeFile", code };
    const renewed = await writeNfo(file, "new", first.digest);
    expect(renewed).toMatchObject({ status: "failed", error: expect.stringContaining(key) });
    expect(await fs.readdir(dir)).toEqual(["a.nfo"]);
    expect(await fs.readFile(file, "utf8")).toBe("old");
  });

  it("behält die alte, wenn die neue nicht an ihren Platz kommt", async () => {
    const first = await written("old");
    fail.on = { call: "rename", code: "EIO" };
    expect((await writeNfo(file, "new", first.digest)).status).toBe("failed");
    fail.on = undefined;
    expect(await fs.readdir(dir)).toEqual(["a.nfo"]);
    expect(await fs.readFile(file, "utf8")).toBe("old");
  });

  it("ersetzt nur den Inhalt, der gemeint war, und nimmt das zurück", async () => {
    const first = await written("old");
    expect((await writeNfo(file, "new", "another")).status).toBe("failed");
    const record = await written("new", first.digest);
    expect(await fs.readFile(record.backup!, "utf8")).toBe("old");
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await fs.readFile(file, "utf8")).toBe("old");
    expect(await undoOperation(first)).toEqual({ status: "undone" });
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("wird nicht zurückgenommen, wenn sie inzwischen anders ist oder die Sicherung fehlt", async () => {
    const first = await written("old");
    const record = await written("new", first.digest);
    await fs.rm(record.backup!);
    expect((await undoOperation(record)).status).toBe("failed");
    expect(await fs.readFile(file, "utf8")).toBe("new");
    await fs.writeFile(file, "mine");
    expect((await undoOperation(first)).status).toBe("failed");
    expect(await fs.readFile(file, "utf8")).toBe("mine");
  });
});

describe("Inhalt der Infodatei", () => {
  it("maskiert XML und lässt weg, was XML nicht kennt", () => {
    const text = episodeNfo([{ title: `a & <b> "c" 'd'\u0001\uD800 ü 🎬`, season: 1, episode: 2, plot: "]]>", aired: "soon" }]);
    expect(text).toContain("<title>a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos; ü 🎬</title>");
    expect(text).toContain("<plot>]]&gt;</plot>");
    expect(text).not.toContain("aired");
    expect(text.startsWith('<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n<episodedetails>')).toBe(true);
  });

  it("zählt Blöcke neu durch, wenn ihre Zahl passt", () => {
    const text = episodeNfo([
      { title: "A", season: 1, episode: 1 },
      { title: "B", season: 1, episode: 2 },
    ]);
    const next = renumberNfo(text, [
      { season: 2, episode: 5 },
      { season: 2, episode: 6 },
    ])!;
    expect(numbersInNfo(next)).toEqual([
      { season: 2, episode: 5 },
      { season: 2, episode: 6 },
    ]);
    expect(renumberNfo(text, [{ season: 1, episode: 1 }])).toBeUndefined();
  });
});
