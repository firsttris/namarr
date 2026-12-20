import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupEmptyDirs,
  executeAll,
  executeOperation,
  freeName,
  type OperationRecord,
  type OperationResult,
  TARGET_EXISTS,
  undoAll,
  undoOperation,
} from "../src/fileops/index.ts";
import type { Quality } from "../src/fileops/quality.ts";
import { msg } from "../src/i18n.ts";
import { text } from "./text.ts";

let tmp: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-fileops-"));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(tmp, ...parts);
async function write(rel: string, content = "data") {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
  return p(rel);
}
const read = (rel: string) => fs.readFile(p(rel), "utf8");
const exists = (rel: string) =>
  fs.access(p(rel)).then(
    () => true,
    () => false,
  );
function done(r: OperationResult): OperationRecord {
  if (r.status !== "done") throw new Error(`expected done, got ${JSON.stringify(r)}`);
  return r.record;
}

describe("Aktionen", () => {
  it("move legt Ordner an und verschiebt", async () => {
    const from = await write("in/a.mkv");
    const record = done(await executeOperation({ from, to: p("out/Show/Season 01/a.mkv"), action: "move" }));
    expect(await exists("in/a.mkv")).toBe(false);
    expect(await read("out/Show/Season 01/a.mkv")).toBe("data");
    expect(record.createdDirs).toEqual([p("out"), p("out/Show"), p("out/Show/Season 01")]);
  });

  it("copy behält die Quelle", async () => {
    const from = await write("a.mkv");
    done(await executeOperation({ from, to: p("b.mkv"), action: "copy" }));
    expect(await read("a.mkv")).toBe("data");
    expect(await read("b.mkv")).toBe("data");
  });

  it("test ändert nichts und meldet Konflikte", async () => {
    const from = await write("a.mkv");
    await write("b.mkv", "other");
    expect(await executeOperation({ from, to: p("b.mkv"), action: "test" })).toEqual({ status: "tested", to: p("b.mkv"), conflict: true });
    expect(await executeOperation({ from, to: p("c.mkv"), action: "test" })).toMatchObject({ conflict: false });
    expect(await exists("c.mkv")).toBe(false);
  });

  it("fehlende Quelle schlägt fehl, ohne etwas anzulegen", async () => {
    const r = await executeOperation({ from: p("missing.mkv"), to: p("x/y.mkv"), action: "move" });
    expect(r.status).toBe("failed");
    expect(await exists("x")).toBe(false);
  });

  it("gleicher Name wird übersprungen", async () => {
    const from = await write("a.mkv");
    expect(await executeOperation({ from, to: from, action: "move" })).toMatchObject({ status: "skipped" });
  });
});

describe("Konflikte", () => {
  it("skip lässt beide Dateien unangetastet", async () => {
    const from = await write("a.mkv", "new");
    await write("b.mkv", "old");
    expect(await executeOperation({ from, to: p("b.mkv"), action: "move" }, { conflict: "skip" })).toMatchObject({
      status: "skipped",
      reason: TARGET_EXISTS,
    });
    expect(await read("a.mkv")).toBe("new");
    expect(await read("b.mkv")).toBe("old");
  });

  it("suffix wählt einen freien Namen", async () => {
    const from = await write("a.mkv", "new");
    await write("b.mkv", "old");
    await write("b (1).mkv", "older");
    const record = done(await executeOperation({ from, to: p("b.mkv"), action: "move" }, { conflict: "suffix" }));
    expect(record.to).toBe(p("b (2).mkv"));
    expect(await freeName(p("x.de.srt"))).toBe(p("x (1).de.srt"));
    // A dot inside the title is not the extension
    expect(await freeName(p("Mr. Robot - S01E01.mkv"))).toBe(p("Mr. Robot - S01E01 (1).mkv"));
    expect(await freeName(p("archive.tar.zst"))).toBe(p("archive.tar (1).zst"));
  });

  it("overwrite sichert das alte Ziel und Undo stellt es wieder her", async () => {
    const from = await write("a.mkv", "new");
    await write("b.mkv", "old");
    const record = done(await executeOperation({ from, to: p("b.mkv"), action: "move" }, { conflict: "overwrite", now: () => 42 }));
    expect(record.backup).toBe(`${p("b.mkv")}.namarr-bak-42`);
    expect(await read("b.mkv")).toBe("new");
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await read("a.mkv")).toBe("new");
    expect(await read("b.mkv")).toBe("old");
    expect(await exists("b.mkv.namarr-bak-42")).toBe(false);
  });

  it("keep-better behält die größere Datei", async () => {
    const small = await write("small.mkv", "x");
    await write("target.mkv", "much bigger content");
    expect(await executeOperation({ from: small, to: p("target.mkv"), action: "copy" }, { conflict: "keep-better" })).toMatchObject({
      status: "skipped",
    });
    const big = await write("big.mkv", "even much much bigger content");
    done(await executeOperation({ from: big, to: p("target.mkv"), action: "copy" }, { conflict: "keep-better" }));
    expect(await read("target.mkv")).toBe("even much much bigger content");
  });

  it("keep-better vergleicht Auflösung, Quelle und Codec vor der Größe", async () => {
    const releases: Record<string, Quality> = {
      [p("uhd.mkv")]: { resolution: "2160p", source: "WEB-DL", videoCodec: "H.265" },
      [p("target.mkv")]: { resolution: "1080p", source: "BluRay", videoCodec: "H.264" },
      [p("sd.mkv")]: { resolution: "720p", source: "BluRay" },
    };
    const quality = (file: string) => releases[file];
    await write("target.mkv", "a big 1080p BluRay");
    const sd = await write("sd.mkv", "a much much bigger 720p file");
    const skipped = await executeOperation({ from: sd, to: p("target.mkv"), action: "copy" }, { conflict: "keep-better", quality });
    expect(skipped).toMatchObject({ status: "skipped" });
    expect(text((skipped as { reason: string }).reason, "en")).toBe("Existing file is better (Resolution: 720p vs 1080p)");

    const uhd = await write("uhd.mkv", "4k");
    const result = await executeOperation(
      { from: uhd, to: p("target.mkv"), action: "copy" },
      { conflict: "keep-better", quality, now: () => 7 },
    );
    const record = done(result);
    expect(text((result as { note?: string }).note!, "de")).toBe("Schlechtere Datei ersetzt (Auflösung: 2160p vs 1080p)");
    expect(await read("target.mkv")).toBe("4k");
    // undo brings the old file back
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await read("target.mkv")).toBe("a big 1080p BluRay");
  });

  it("keep-better: gleiche Qualität und Größe bleibt liegen", async () => {
    await write("target.mkv", "same");
    const from = await write("a.mkv", "same");
    const r = await executeOperation({ from, to: p("target.mkv"), action: "copy" }, { conflict: "keep-better" });
    expect(text((r as { reason: string }).reason, "en")).toBe("Existing file has the same quality");
  });

  it("Hardlink, der schon existiert, wird erkannt", async () => {
    const from = await write("a.mkv");
    await fs.link(from, p("b.mkv"));
    expect(await executeOperation({ from, to: p("b.mkv"), action: "copy" }, { conflict: "overwrite" })).toMatchObject({
      status: "skipped",
      reason: msg("fileops_skip_sameFile"),
    });
  });
});

describe("Undo", () => {
  it("move zurück, angelegte Ordner werden entfernt", async () => {
    const from = await write("in/a.mkv");
    const record = done(await executeOperation({ from, to: p("out/Show/a.mkv"), action: "move" }));
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await read("in/a.mkv")).toBe("data");
    expect(await exists("out")).toBe(false);
  });

  it("copy und Hardlinks früherer Versionen: nur das Ziel verschwindet", async () => {
    const from = await write("a.mkv");
    const copy = done(await executeOperation({ from, to: p("c.mkv"), action: "copy" }));
    await fs.link(from, p("l.mkv"));
    const link = { action: "hardlink" as const, from, to: p("l.mkv"), size: 4, inode: (await fs.stat(from)).ino, createdDirs: [] };
    expect(await undoOperation(copy)).toEqual({ status: "undone" });
    expect(await undoOperation(link)).toEqual({ status: "undone" });
    expect(await exists("c.mkv")).toBe(false);
    expect(await exists("l.mkv")).toBe(false);
    expect(await read("a.mkv")).toBe("data");
  });

  it("Undo eines Symlinks früherer Versionen", async () => {
    const from = await write("a.mkv");
    await fs.symlink(from, p("s.mkv"));
    const record = { action: "symlink" as const, from, to: p("s.mkv"), size: 4, inode: 0, createdDirs: [] };
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await exists("s.mkv")).toBe(false);
  });

  it("verweigert Undo, wenn die Zieldatei verändert wurde", async () => {
    const from = await write("a.mkv");
    const record = done(await executeOperation({ from, to: p("b.mkv"), action: "move" }));
    await fs.writeFile(p("b.mkv"), "changed and longer");
    const result = await undoOperation(record);
    expect(result.status).toBe("failed");
    expect(text((result as { reason: string }).reason, "de")).toBe("Zieldatei wurde seit der Ausführung verändert");
    expect(text((result as { reason: string }).reason, "en")).toBe("Target file changed since it was renamed");
    expect(await read("b.mkv")).toBe("changed and longer");
  });

  it("verweigert Undo, wenn die Quelle wieder existiert", async () => {
    const from = await write("a.mkv");
    const record = done(await executeOperation({ from, to: p("b.mkv"), action: "move" }));
    await write("a.mkv", "new file");
    expect(await undoOperation(record)).toMatchObject({ status: "failed" });
    expect(await read("a.mkv")).toBe("new file");
  });

  it("fehlendes Ziel", async () => {
    const from = await write("a.mkv");
    const record = done(await executeOperation({ from, to: p("b.mkv"), action: "move" }));
    await fs.rm(p("b.mkv"));
    expect(await undoOperation(record)).toMatchObject({ status: "failed" });
  });
});

describe("Batch und Abbruch", () => {
  it("Abbruch mitten im Job: fertige bleiben fertig, der Rest unberührt", async () => {
    const ops = await Promise.all(
      [1, 2, 3, 4, 5].map(async (i) => ({ from: await write(`in/${i}.mkv`), to: p(`out/${i}.mkv`), action: "move" as const })),
    );
    const controller = new AbortController();
    const results = await executeAll(ops, {
      signal: controller.signal,
      onResult: (i) => {
        if (i === 1) controller.abort();
      },
    });
    expect(results).toHaveLength(2);
    expect(await exists("out/1.mkv")).toBe(true);
    expect(await exists("out/2.mkv")).toBe(true);
    for (const i of [3, 4, 5]) {
      expect(await exists(`in/${i}.mkv`)).toBe(true);
      expect(await exists(`out/${i}.mkv`)).toBe(false);
    }
    // Und alles lässt sich zurücknehmen, auch die angelegten Ordner.
    expect(await undoAll(results.map(done))).toEqual([{ status: "undone" }, { status: "undone" }]);
    expect(await exists("out")).toBe(false);
  });

  it("ein Fehler stoppt den Batch nicht", async () => {
    const ok = await write("ok.mkv");
    const results = await executeAll([
      { from: p("missing.mkv"), to: p("x.mkv"), action: "move" },
      { from: ok, to: p("y.mkv"), action: "move" },
    ]);
    expect(results.map((r) => r.status)).toEqual(["failed", "done"]);
  });
});

describe("Fortschritt und Abbruch innerhalb einer Datei", () => {
  /** 10 MiB: mehr als zwei Lesepuffer, damit die Kopie mehrmals Fortschritt meldet. */
  const BIG = 10 * 1024 * 1024;
  const big = (rel: string) => write(rel, "x".repeat(BIG));

  it("copy meldet die geschriebenen Bytes bis zur vollen Größe", async () => {
    const from = await big("in/film.mkv");
    const calls: [number, number][] = [];
    done(await executeOperation({ from, to: p("out/film.mkv"), action: "copy" }, { onBytes: (d, t) => calls.push([d, t]) }));
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every(([, total]) => total === BIG)).toBe(true);
    expect(calls.map(([d]) => d)).toEqual([...calls.map(([d]) => d)].sort((a, b) => a - b));
    expect(calls.at(-1)).toEqual([BIG, BIG]);
    expect((await fs.stat(p("out/film.mkv"))).size).toBe(BIG);
  });

  it("move im selben Dateisystem meldet einmal die ganze Größe", async () => {
    const from = await write("in/a.mkv", "12345");
    const calls: [number, number][] = [];
    done(await executeOperation({ from, to: p("out/a.mkv"), action: "move" }, { onBytes: (d, t) => calls.push([d, t]) }));
    expect(calls).toEqual([[5, 5]]);
  });

  it("Abbruch mitten in der Kopie: kein halbes Ziel, Quelle und Ordner wie vorher", async () => {
    const from = await big("in/film.mkv");
    const controller = new AbortController();
    const result = await executeOperation(
      { from, to: p("out/2026/film.mkv"), action: "copy" },
      { abort: controller.signal, onBytes: () => controller.abort() },
    );
    expect(result.status).toBe("failed");
    expect(await exists("out/2026/film.mkv")).toBe(false);
    expect(await exists("out")).toBe(false);
    expect((await fs.stat(from)).size).toBe(BIG);
  });

  it("Abbruch vor dem Start ersetzt kein vorhandenes Ziel (overwrite stellt es wieder her)", async () => {
    const from = await big("in/film.mkv");
    await write("out/film.mkv", "alt");
    const controller = new AbortController();
    controller.abort();
    const result = await executeOperation(
      { from, to: p("out/film.mkv"), action: "copy" },
      { conflict: "overwrite", abort: controller.signal },
    );
    expect(result.status).toBe("failed");
    expect(await read("out/film.mkv")).toBe("alt");
  });
});

describe("Review #72: Abbruch und Fortschritt", () => {
  it("ein Fehler nach gelungenem rename stellt die Sicherung nicht über die verschobene Datei", async () => {
    const from = await write("in/neu.mkv", "neu");
    await write("out/neu.mkv", "alt");
    const result = await executeOperation(
      { from, to: p("out/neu.mkv"), action: "move" },
      {
        conflict: "overwrite",
        now: () => 1,
        onBytes: () => {
          throw new Error("Meldung kaputt");
        },
      },
    );
    // Die Quelle ist schon umbenannt: der neue Inhalt muss am Ziel liegen, die Sicherung daneben.
    expect(result.status).toBe("done");
    expect(await read("out/neu.mkv")).toBe("neu");
    expect(await read("out/neu.mkv.namarr-bak-1")).toBe("alt");
  });

  it("move im selben Dateisystem nach dem Abbruch verschiebt nichts mehr", async () => {
    const from = await write("in/a.mkv", "12345");
    const controller = new AbortController();
    controller.abort();
    const result = await executeOperation({ from, to: p("out/a.mkv"), action: "move" }, { abort: controller.signal });
    expect(result.status).toBe("failed");
    expect(await read("in/a.mkv")).toBe("12345");
    expect(await exists("out")).toBe(false);
  });
});

describe("Aufräumen", () => {
  it("entfernt leere Ordner und Junk bis zur Wurzel", async () => {
    await write("dl/Show.S01/Season/RARBG.txt");
    await write("dl/Show.S01/Thumbs.db");
    await write("dl/keep/a.mkv");
    const removed = await cleanupEmptyDirs(p("dl/Show.S01/Season"), p("dl"));
    expect(removed).toEqual([p("dl/Show.S01/Season"), p("dl/Show.S01")]);
    expect(await exists("dl")).toBe(true);
    expect(await exists("dl/keep/a.mkv")).toBe(true);
  });

  it("stoppt bei echten Dateien, auch bei eigenen .txt", async () => {
    await write("dl/x/notes.md");
    await write("dl/y/meine-notizen.txt");
    expect(await cleanupEmptyDirs(p("dl/x"), p("dl"))).toEqual([]);
    expect(await cleanupEmptyDirs(p("dl/y"), p("dl"))).toEqual([]);
    expect(await exists("dl/y/meine-notizen.txt")).toBe(true);
  });
});
