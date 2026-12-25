import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeOperation, type OperationStep, recoverStep, undoOperation } from "../src/fileops/index.ts";
import { packedPath, setOf, Unpacker, type UnpackLimits } from "../src/unpack/index.ts";
import { scanPacked } from "../src/unpack/scan.ts";
import { text } from "./text.ts";
import { FIXTURES, fake7z, RAR_MAGIC, zipOf } from "./unpack-helpers.ts";

const NAME = "Dark.S01E01.German.1080p.WEB.h264-GRP";
const real = (await new Unpacker().available()) === "ok";

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-unpack-"));
  await fs.mkdir(path.join(tmp, "dl"));
  await fs.mkdir(path.join(tmp, "out"));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});
const p = (...parts: string[]) => path.join(tmp, ...parts);

/** Everything below the folder, to show that nothing was left behind or changed. */
async function tree(dir: string): Promise<string[]> {
  return (await fs.readdir(dir, { recursive: true })).sort();
}
/** Copies a test archive with all its volumes into the download folder. */
async function fixture(...names: string[]) {
  for (const f of await fs.readdir(FIXTURES)) if (names.some((n) => f.startsWith(n))) await fs.copyFile(path.join(FIXTURES, f), p("dl", f));
}
const list = async (unpacker: Unpacker, file: string) => unpacker.list((await setOf(p("dl", file)))!);
/** Unpacks like a job does. */
async function run(
  unpacker: Unpacker,
  archive: string,
  inner: string,
  to = p("out/a.mkv"),
  more: Parameters<typeof executeOperation>[1] = {},
) {
  const from = packedPath(p("dl", archive), inner);
  return executeOperation({ from, to, action: "move" }, { ...more, unpack: await unpacker.source(from) });
}
const german = (r: unknown) => text((r as { error?: string }).error ?? (r as Error).message ?? "", "de");

describe.skipIf(!real)("mit echtem 7-Zip", () => {
  const unpacker = new Unpacker();

  it.each([
    ["RAR4 mit Teilen (.rar, .r00)", "rar4.rar"],
    ["RAR5 mit Teilen (.part1.rar)", "rar5.part1.rar"],
    ["7z mit Teilen (.7z.001)", "split.7z.001"],
  ])("%s: Video und Untertitel kommen heraus, die Archive bleiben, wie sie sind", async (_, archive) => {
    await fixture(archive.split(".")[0]!);
    const before = await tree(p("dl"));
    const files = await list(unpacker, archive);
    expect(files.map((f) => f.path)).toContain(`${NAME}.mkv`);
    expect(files.map((f) => f.path)).toContain("Subs/2_German.srt");
    expect(files.map((f) => f.path)).not.toContain("setup.exe");
    const r = await run(unpacker, archive, `${NAME}.mkv`);
    expect(r).toMatchObject({ status: "done", record: { action: "unpack", size: 2500 } });
    expect((await fs.stat(p("out/a.mkv"))).size).toBe(2500);
    expect(await run(unpacker, archive, "Subs/2_German.srt", p("out/a.srt"))).toMatchObject({ status: "done" });
    expect(await fs.readFile(p("out/a.srt"), "utf8")).toContain("Hallo");
    expect(await tree(p("dl"))).toEqual(before);
    expect(await tree(p("out"))).toEqual(["a.mkv", "a.srt"]);
  });

  it("zip mit Ordner", async () => {
    await fixture("plain");
    expect(await run(unpacker, "plain.zip", "Dark.S01E01.German-GRP/dark.mkv")).toMatchObject({ status: "done" });
    expect(await fs.readFile(p("out/a.mkv"), "utf8")).toBe("video");
  });

  it("Namen mit führendem -, Umlauten, Klammern und Sternchen, auch der des Archivs", async () => {
    await fixture("names");
    await fs.rename(p("dl/names.7z"), p("dl/-Ö [x]*?.7z"));
    // A wildcard in the name must not reach this one
    await fs.copyFile(path.join(FIXTURES, "plain.zip"), p("dl/-Ö [x]ab.7z"));
    expect((await list(unpacker, "-Ö [x]*?.7z")).map((f) => f.path)).toEqual(["-Übung [1080p]*.mkv"]);
    expect(await run(unpacker, "-Ö [x]*?.7z", "-Übung [1080p]*.mkv")).toMatchObject({ status: "done", record: { size: 300 } });
  });

  it.each(["traversal.zip", "absolute.zip", "control.zip", "twice.zip"])("%s wird abgelehnt", async (archive) => {
    await fixture(archive);
    await expect(list(unpacker, archive)).rejects.toMatchObject({ problem: "unsafe" });
    expect(await tree(tmp)).toEqual(["dl", `dl/${archive}`, "out"]);
  });

  it("Links, Geräte und Archive im Archiv werden nicht angefasst", async () => {
    await fixture("links", "devices", "nested");
    expect((await list(unpacker, "links.rar")).map((f) => f.path)).toEqual([`${NAME}.mkv`]);
    expect(await list(unpacker, "devices.zip")).toEqual([]);
    expect(await list(unpacker, "nested.rar")).toEqual([]);
  });

  it("eine Archivbombe fällt schon in der Liste auf", async () => {
    await fixture("bomb");
    await expect(list(unpacker, "bomb.zip")).rejects.toMatchObject({ problem: "tooLarge" });
  });

  it("verschlüsselt, auch mit verschlüsselten Namen: klare Meldung, es wird nie gefragt", async () => {
    await fixture("encrypted");
    for (const archive of ["encrypted.rar", "encrypted-names.rar"])
      await expect(list(unpacker, archive)).rejects.toMatchObject({ problem: "encrypted" });
  });

  it("fehlende Teile, mittendrin und am Ende, werden genannt", async () => {
    await fixture("rar4", "rar5", "split");
    await fs.rm(p("dl/rar4.r00"));
    await fs.rm(p("dl/rar5.part4.rar"));
    await fs.rm(p("dl/split.7z.003"));
    const problem = async (archive: string) => german(await list(unpacker, archive).catch((e) => e));
    expect(await problem("rar4.rar")).toContain("rar4.r00");
    expect(await problem("rar5.part1.rar")).toContain("rar5.part4.rar");
    await expect(list(unpacker, "split.7z.001")).rejects.toMatchObject({ problem: "missing" });
  });

  it("ein beschädigtes Archiv hinterlässt nichts", async () => {
    await fixture("rar4");
    const broken = await fs.readFile(p("dl/rar4.r00"));
    broken[500]! ^= 0xff;
    await fs.writeFile(p("dl/rar4.r00"), broken);
    expect(await run(unpacker, "rar4.rar", `${NAME}.mkv`)).toMatchObject({ status: "failed" });
    expect(await tree(p("out"))).toEqual([]);
  });

  describe("Rückgängig behält die letzte gute Kopie", () => {
    const compare = (file: string, copy: string) => unpacker.compare(file, copy);
    /** Unpacks, spoils the archive, and undoes: the file has to be there still. */
    async function keeps(archive: string, inner: string, spoil: () => Promise<unknown>, message: string) {
      const r = await run(unpacker, archive, inner);
      if (r.status !== "done") throw new Error(german(r));
      await spoil();
      const undone = await undoOperation(r.record, compare);
      expect(undone.status === "failed" && text(undone.reason, "de")).toContain(message);
      expect(await tree(p("out"))).toEqual(["a.mkv"]);
    }

    it("wenn ein Teil leer ist", async () => {
      await fixture("rar5");
      await keeps("rar5.part1.rar", `${NAME}.mkv`, () => fs.truncate(p("dl/rar5.part3.rar"), 0), "rar5.part3.rar");
    });

    it("wenn sich die Liste lesen lässt, die Daten aber nicht", async () => {
      await fixture("split");
      const zeros = (file: string) => async () => fs.writeFile(p("dl", file), Buffer.alloc((await fs.stat(p("dl", file))).size));
      await keeps("split.7z.001", `${NAME}.mkv`, zeros("split.7z.002"), "letzte Kopie");
      await fs.rm(p("out/a.mkv"));
      const zip = zipOf([["v.mkv", "0123456789".repeat(100)]]);
      for (const i of [0, 1, 2]) await fs.writeFile(p(`dl/s.zip.00${i + 1}`), zip.subarray(i * 400, (i + 1) * 400));
      await keeps("s.zip.001", "v.mkv", zeros("s.zip.002"), "letzte Kopie");
    });

    it("wenn ein anderes Archiv unter dem Namen liegt, mit gleich großem Inhalt", async () => {
      await fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", "gut!!"]]));
      await keeps("x.zip", "v.mkv", () => fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", "fremd"]])), "nicht mehr dieselbe Datei");
    });

    it("wenn das Archiv verschwindet, während verglichen wird oder gleich danach", async () => {
      const video = Buffer.alloc(8 << 20, "film");
      await fs.mkdir(p("bin"));
      // 7-Zip goes on reading the open file
      await fs.writeFile(
        p("bin/7z"),
        `#!/bin/bash\nif [ "$1" = e ]; then 7z "$@" | (head -c 65536; rm -f "${p("dl/x.zip")}"; cat); else exec 7z "$@"; fi\n`,
        { mode: 0o755 },
      );
      const during = new Unpacker([p("bin/7z")]);
      const after = async (file: string, copy: string) => {
        const unchanged = await compare(file, copy);
        await fs.rm(p("dl/x.zip"));
        return unchanged;
      };
      for (const check of [(file: string, copy: string) => during.compare(file, copy), after]) {
        await fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", video]]));
        const r = await run(unpacker, "x.zip", "v.mkv");
        if (r.status !== "done") throw new Error(german(r));
        const undone = await undoOperation(r.record, check);
        expect(undone.status === "failed" && text(undone.reason, "de")).toContain("letzte Kopie");
        expect(await tree(p("out"))).toEqual(["a.mkv"]);
        await fs.rm(p("out/a.mkv"));
      }
    });

    it("wenn die Datei während des Vergleichs geändert wird", async () => {
      await fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", "video"]]));
      const r = await run(unpacker, "x.zip", "v.mkv");
      if (r.status !== "done") throw new Error(german(r));
      const slow = async (file: string, copy: string) => {
        const unchanged = await compare(file, copy);
        await fs.appendFile(copy, "!");
        return unchanged;
      };
      expect(await undoOperation(r.record, slow)).toMatchObject({ status: "failed" });
      expect(await tree(p("out"))).toEqual(["a.mkv"]);
    });
  });

  it("ein leerer Teil zählt als fehlend", async () => {
    await fixture("rar4");
    await fs.truncate(p("dl/rar4.r01"), 0);
    const e = await list(unpacker, "rar4.rar").catch((e) => e);
    expect(e).toMatchObject({ problem: "missing" });
    expect(german(e)).toContain("rar4.r01");
  });

  it("ein Kommentar aus lauter Zeilenumbrüchen hält den Server nicht auf", async () => {
    await fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", "video"]], `x\n----------\nPath = a\n${"\n".repeat(60_000)}x`));
    let [last, longest] = [performance.now(), 0];
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 10);
    expect((await list(unpacker, "x.zip")).map((f) => f.path)).toEqual(["v.mkv"]);
    clearInterval(timer);
    expect(Math.max(longest, performance.now() - last)).toBeLessThan(500);
  });

  it("ein Kommentar kann keine Dateien in die Liste schreiben", async () => {
    const comment = "x\n----------\nPath = falsch.srt\nSize = 9\n\nPath = v.mkv.nfo\nSize = 1\n";
    await fs.writeFile(p("dl/x.zip"), zipOf([["v.mkv", "video"]], comment));
    expect((await list(unpacker, "x.zip")).map((f) => f.path)).toEqual(["v.mkv"]);
    await fs.writeFile(p("dl/y.zip"), zipOf([["v.mkv", "video"]], comment.replace(".srt", ".mkv")));
    await expect(list(unpacker, "y.zip")).rejects.toMatchObject({ problem: "unsafe" });
  });

  it("Teile, die Links aus dem Ordner hinaus sind, werden nicht gelesen", async () => {
    await fixture("rar4", "rar5", "split");
    await fs.mkdir(p("woanders"));
    for (const f of await fs.readdir(p("dl"))) {
      if (["rar4.rar", "rar5.part1.rar", "split.7z.001"].includes(f)) continue;
      await fs.rename(p("dl", f), p("woanders", f));
      await fs.symlink(p("woanders", f), p("dl", f));
    }
    for (const archive of ["rar4.rar", "rar5.part1.rar", "split.7z.001"])
      await expect(list(unpacker, archive)).rejects.toMatchObject({ problem: "missing" });
  });

  it("Namen, die 7-Zip nicht wiederfindet: klare Meldung schon in der Vorschau, ein Untertitel wird ausgelassen", async () => {
    const latin1 = (name: string) => Buffer.from(name, "latin1");
    for (const name of [latin1("Für.mkv"), "a\nb.mkv"]) {
      await fs.writeFile(p("dl/x.zip"), zipOf([[name, "video"]]));
      const e = await list(unpacker, "x.zip").catch((e) => e);
      expect(e).toMatchObject({ problem: "unsafe" });
      expect(german(e)).toContain("nicht lesbar");
    }
    await fs.writeFile(
      p("dl/x.zip"),
      zipOf([
        ["v.mkv", "video"],
        [latin1("Für.srt"), "x"],
      ]),
    );
    expect((await list(unpacker, "x.zip")).map((f) => f.path)).toEqual(["v.mkv"]);
  });

  it("ungewöhnliche Schreibweisen: doppelte Schrägstriche, gleiche Namen, Datei und Ordner eines Namens", async () => {
    const files: [string, string][] = [
      ["a//b.mkv", "1"],
      ["c/./d.mkv", "22"],
      ["w\\y.mkv", "333"],
      ["n\u0308.mkv", "4444"],
      ["\u00f1.mkv", "55555"],
      ["A.mkv", "6"],
      ["a.mkv", "77"],
      ["S/a.mkv", "888"],
      ["@a.mkv", "9"],
      ["*.mkv", "10"],
      ["😀.mkv", "e"],
      ["x.mkv", "Datei"],
      ["x.mkv/y.nfo", "darunter"],
    ];
    await fs.writeFile(p("dl/x.zip"), zipOf(files));
    const listed = await list(unpacker, "x.zip");
    expect(listed).toHaveLength(files.length);
    for (const [i, f] of listed.entries()) {
      const r = await run(unpacker, "x.zip", f.path, p(`out/${i}`));
      if (r.status !== "done") throw new Error(`${f.path}: ${german(r)}`);
      expect([f.path, await fs.readFile(p(`out/${i}`), "utf8")]).toEqual([f.path, files[i]![1]]);
      expect([f.path, await undoOperation(r.record, (file, copy) => unpacker.compare(file, copy))]).toEqual([f.path, { status: "undone" }]);
    }
  });

  it("ein Archiv, das keins ist", async () => {
    await fs.writeFile(p("dl/x.rar"), "<html>");
    await expect(list(unpacker, "x.rar")).rejects.toMatchObject({ problem: "damaged" });
  });

  it("Rückgängig löscht die entpackte Datei nur, solange das Archiv vollständig da ist", async () => {
    await fixture("rar5");
    const r = await run(unpacker, "rar5.part1.rar", `${NAME}.mkv`, p("out/Dark/a.mkv"));
    if (r.status !== "done") throw new Error("not unpacked");
    const packed = (file: string, copy: string) => unpacker.compare(file, copy);
    await fs.rename(p("dl/rar5.part4.rar"), p("away"));
    const refused = await undoOperation(r.record, packed);
    expect(refused.status === "failed" && text(refused.reason, "de")).toContain("letzte Kopie und bleibt: Vom Archiv fehlt ein Teil");
    expect(await tree(p("out"))).toEqual(["Dark", "Dark/a.mkv"]);
    await fs.rename(p("away"), p("dl/rar5.part4.rar"));
    expect(await undoOperation(r.record, packed)).toEqual({ status: "undone" });
    expect(await tree(p("out"))).toEqual([]);
    expect(await tree(p("dl"))).toHaveLength(4);
  });
});

describe("mit einem nachgestellten Programm", () => {
  const free = async () => 10 ** 12;
  async function fake(options: Parameters<typeof fake7z>[1], limits: Partial<UnpackLimits> = {}, space = free) {
    const tool = await fake7z(tmp, options);
    await fs.writeFile(p("dl/x.rar"), RAR_MAGIC);
    return { unpacker: new Unpacker([tool.command], limits, space), calls: tool.calls };
  }
  const list5 = [{ name: "v.mkv", size: 5 }];
  /** Fails, says why, and leaves nothing but the archive. */
  async function fails(unpacker: Unpacker, message: string) {
    const r = await run(unpacker, "x.rar", "v.mkv", p("out/Dark/a.mkv"));
    expect(r.status).toBe("failed");
    expect(german(r)).toContain(message);
    expect(await tree(p("out"))).toEqual([]);
    expect(await tree(p("dl"))).toEqual(["x.rar"]);
  }

  it("entpackt und gibt den Namen erst der fertigen Datei", async () => {
    const { unpacker } = await fake({
      list: list5,
      extract: `ls -A "$(dirname "$0")/out" >&2; ls -A ${p("out")} > ${p("seen")}; printf video`,
    });
    const bytes: number[] = [];
    expect(await run(unpacker, "x.rar", "v.mkv", undefined, { onBytes: (n) => bytes.push(n) })).toMatchObject({ status: "done" });
    expect(await fs.readFile(p("seen"), "utf8")).toMatch(/^\.namarr-\w+\.part\n$/);
    expect(await tree(p("out"))).toEqual(["a.mkv"]);
    expect(bytes.at(-1)).toBe(5);
  });

  it("überschreibt nichts: weder das Ziel noch eine Datei, die währenddessen auftaucht", async () => {
    const { unpacker } = await fake({ list: list5, extract: `echo fremd > ${p("out/b.mkv")}; printf video` });
    await fs.writeFile(p("out/a.mkv"), "alt");
    expect(await run(unpacker, "x.rar", "v.mkv")).toMatchObject({ status: "skipped" });
    expect(await run(unpacker, "x.rar", "v.mkv", p("out/b.mkv"))).toMatchObject({ status: "failed" });
    expect(await fs.readFile(p("out/a.mkv"), "utf8")).toBe("alt");
    expect(await fs.readFile(p("out/b.mkv"), "utf8")).toBe("fremd\n");
    expect(await tree(p("out"))).toEqual(["a.mkv", "b.mkv"]);
  });

  it("ein Link unter dem vorläufigen Namen wird nicht verfolgt", async () => {
    const { unpacker } = await fake({ list: list5 });
    await fs.writeFile(p("fremd"), "fremd");
    let part = "";
    const onStep = (s: OperationStep) => {
      part = s.part;
    };
    await run(unpacker, "x.rar", "v.mkv", undefined, { onStep });
    await fs.rm(p("out/a.mkv"));
    await fs.symlink(p("fremd"), part);
    expect(await run(unpacker, "x.rar", "v.mkv")).toMatchObject({ status: "done" });
    expect(await fs.readFile(p("fremd"), "utf8")).toBe("fremd");
  });

  it("schreibt nie in eine vorhandene Datei", async () => {
    const { unpacker } = await fake({ list: list5 });
    await fs.writeFile(p("out/fremd"), "fremd");
    const source = await unpacker.source(packedPath(p("dl/x.rar"), "v.mkv"));
    await expect(source.write(p("out/fremd"), {})).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readFile(p("out/fremd"), "utf8")).toBe("fremd");
  });

  it("wird der Datenträger mittendrin voll: klare Meldung, nichts bleibt liegen", async () => {
    const { unpacker } = await fake({ list: list5 });
    const full = () => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    };
    const r = await run(unpacker, "x.rar", "v.mkv", undefined, { onBytes: full });
    expect(german(r)).toContain("Zu wenig freier Platz");
    expect(await tree(p("out"))).toEqual([]);
  });

  it("fehlt ein Teil mittendrin, wird das Programm gar nicht erst gefragt", async () => {
    const { unpacker, calls } = await fake({ list: list5 });
    await fs.writeFile(p("dl/x.r01"), "");
    const e = await list(unpacker, "x.rar").catch((e) => e);
    expect(e).toMatchObject({ problem: "missing" });
    expect(german(e)).toContain("x.r00");
    expect(await calls()).toEqual([]);
  });

  it("gibt dem Programm nichts aus der eigenen Umgebung mit", async () => {
    const { unpacker } = await fake({ list: list5, extract: `env > ${p("env")}; printf video` });
    process.env.NAMARR_GEHEIM = "streng";
    try {
      await run(unpacker, "x.rar", "v.mkv");
    } finally {
      delete process.env.NAMARR_GEHEIM;
    }
    expect(await fs.readFile(p("env"), "utf8")).not.toContain("streng");
  });

  it("mehr Bytes als gelistet: sofort Schluss", async () => {
    const { unpacker } = await fake({ list: list5, extract: "exec yes" });
    await fails(unpacker, "mehr");
  });

  it("weniger Bytes als gelistet oder ein Fehler am Ende: keine Datei", async () => {
    await fails((await fake({ list: list5, extract: "printf vid" })).unpacker, "beschädigt");
    await fails((await fake({ list: list5, extract: "printf video; exit 2" })).unpacker, "beschädigt");
    await fails((await fake({ list: list5, extract: "printf vi; kill -9 $$" })).unpacker, "beschädigt");
  });

  it("hängt das Programm, wird es beendet", { timeout: 10_000 }, async () => {
    const { unpacker } = await fake({ list: list5, extract: `echo $$ > ${p("pid")}; printf vi; exec sleep 60` }, { stallMs: 300 });
    await fails(unpacker, "reagiert nicht");
    const pid = Number(await fs.readFile(p("pid"), "utf8"));
    await expect.poll(() => fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).toBe("");
  });

  it("solange es etwas von sich hören lässt, hängt es nicht", { timeout: 10_000 }, async () => {
    const { unpacker } = await fake(
      { list: list5, extract: "for i in 1 2 3 4 5; do sleep 0.2; echo $i% >&2; done; printf video" },
      { stallMs: 700 },
    );
    expect(await run(unpacker, "x.rar", "v.mkv")).toMatchObject({ status: "done" });
  });

  it("hängt es beim Lesen der Liste, endet auch das", { timeout: 10_000 }, async () => {
    const { unpacker } = await fake({ list: list5, before: "exec sleep 60" }, { listMs: 1000 });
    await expect(list(unpacker, "x.rar")).rejects.toMatchObject({ problem: "stalled" });
  });

  it("Abbrechen beendet das Programm und räumt auf", { timeout: 10_000 }, async () => {
    const { unpacker } = await fake({ list: list5, extract: "printf vi; exec sleep 60" });
    const stop = new AbortController();
    const running = run(unpacker, "x.rar", "v.mkv", undefined, { abort: stop.signal, onBytes: () => stop.abort() });
    expect(await running).toMatchObject({ status: "failed" });
    expect(await tree(p("out"))).toEqual([]);
  });

  it("zu wenig Platz: es wird gar nicht erst angefangen", async () => {
    const { unpacker, calls } = await fake({ list: list5 }, { reserve: 100 }, async () => 104);
    await fails(unpacker, "Platz");
    expect((await calls()).filter((c) => c.startsWith("e "))).toEqual([]);
  });

  it("Obergrenzen: Größe, Verhältnis zum Archiv, Zahl der Dateien, Arbeitsspeicher, Länge der Liste", async () => {
    const tooLarge = async (options: Parameters<typeof fake7z>[1], limits: Partial<UnpackLimits> = {}) =>
      expect(list((await fake(options, limits)).unpacker, "x.rar")).rejects.toMatchObject({ problem: "tooLarge" });
    await tooLarge({ list: [{ name: "v.mkv", size: 101 }] }, { bytes: 100 });
    await tooLarge({ list: [{ name: "v.mkv", size: 200 }] }, { ratioFrom: 0 });
    await tooLarge({ list: [1, 2, 3].map((n) => ({ name: `${n}.mkv`, size: 1 })) }, { files: 2 });
    await tooLarge({ list: [{ name: "v.mkv", size: 1, more: "Method = v7:m3:32G" }] });
    await tooLarge({ list: [{ name: "v.mkv", size: 1, more: "Method = LZMA2:32" }] });
    await tooLarge({ list: list5, before: "yes | head -c 200000" }, { listing: 100_000 });
    expect(await list((await fake({ list: [{ name: "v.mkv", size: 1, more: "Method = LZMA2:26" }] })).unpacker, "x.rar")).toHaveLength(1);
  });

  it("ändert sich das Archiv zwischen Vorschau, Start und Ende, gilt das Ergebnis nicht", async () => {
    const { unpacker } = await fake({ list: list5, extract: `printf x >> ${p("dl/x.rar")}; printf video` });
    await fails(unpacker, "geändert");
    await expect(unpacker.source(packedPath(p("dl/x.rar"), "v.mkv"), 6)).rejects.toMatchObject({ problem: "changed" });
  });

  it("Name und Archiv stehen hinter --, ohne Platzhalter, ohne Rückfrage", async () => {
    const { unpacker, calls } = await fake({ list: [{ name: "-o$(touch x)*.mkv", size: 5 }] });
    expect(await run(unpacker, "x.rar", "-o$(touch x)*.mkv")).toMatchObject({ status: "done" });
    const [, extract] = await calls();
    expect(extract).toMatch(/^e -so .*-p .*-spd .*-tRar5 -- \S+x\.rar -o\$\(touch x\)\*\.mkv$/);
  });

  it("ohne Programm oder ohne RAR darin: klare Meldung", async () => {
    await fs.writeFile(p("dl/x.rar"), RAR_MAGIC);
    const none = new Unpacker([p("gibt-es-nicht")]);
    expect(await none.available()).toBe("missing");
    await expect(list(none, "x.rar")).rejects.toMatchObject({ problem: "tool" });
    const { unpacker } = await fake({ codecs: "7z zip" });
    expect(await unpacker.available()).toBe("noRar");
    await expect(list(unpacker, "x.rar")).rejects.toMatchObject({ problem: "tool" });
  });

  it("nach einem Absturz: die halbe Datei geht, eine fertige kommt in den Verlauf, eine fremde bleibt", async () => {
    const step: OperationStep = {
      action: "unpack",
      from: packedPath(p("dl/x.rar"), "v.mkv"),
      to: p("out/a.mkv"),
      size: 5,
      part: p("out/.namarr-1.part"),
      backup: p("out/a.mkv.namarr-bak-1"),
    };
    // Halfway, an old file moved aside
    await fs.writeFile(step.part, "vi");
    await fs.writeFile(step.backup!, "alt");
    expect(await recoverStep(step)).toBeUndefined();
    expect(await tree(p("out"))).toEqual(["a.mkv"]);
    expect(await fs.readFile(step.to, "utf8")).toBe("alt");
    // Finished, only the history is missing
    await fs.rename(step.to, step.backup!);
    await fs.writeFile(step.to, "video");
    expect(await recoverStep(step)).toMatchObject({ action: "unpack", to: step.to, backup: step.backup });
    // Somebody else's file took the name while it was unpacked
    await fs.rm(step.backup!);
    await fs.writeFile(p("dl/x.rar"), RAR_MAGIC);
    await fs.writeFile(step.part, "video");
    expect(await recoverStep({ ...step, backup: undefined })).toBeUndefined();
    expect(await tree(p("out"))).toEqual(["a.mkv"]);
  });

  it("nach einem Absturz, das Archiv ist weg: eine vollständige Datei bleibt, eine halbe geht", async () => {
    const step = (size: number, backup?: string): OperationStep => ({
      action: "unpack",
      from: packedPath(p("dl/weg.rar"), "v.mkv"),
      to: p("out/a.mkv"),
      size,
      part: p("out/.namarr-1.part"),
      backup,
    });
    await fs.writeFile(step(6).part, "video");
    expect(await recoverStep(step(6))).toBeUndefined();
    expect(await tree(p("out"))).toEqual([]);
    await fs.writeFile(step(5).part, "video");
    expect(await recoverStep(step(5))).toMatchObject({ action: "unpack", to: p("out/a.mkv") });
    // Never over another file
    await fs.writeFile(step(5).part, "neuer");
    expect(await recoverStep(step(5))).toMatchObject({ to: p("out/a (1).mkv") });
    expect(await fs.readFile(p("out/a.mkv"), "utf8")).toBe("video");
    expect(await tree(p("out"))).toEqual(["a (1).mkv", "a.mkv"]);
  });

  it("liegt das Video schon entpackt daneben, zählt es als vorhanden", async () => {
    const { unpacker } = await fake({ list: [{ name: "Subs/v.srt", size: 1 }, ...list5] });
    const scanned = await scanPacked(p("dl"), unpacker);
    expect(scanned.files).toMatchObject([{ path: packedPath(p("dl/x.rar"), "v.mkv"), size: 5, companions: [{ suffix: ".srt" }] }]);
    await fs.writeFile(p("dl/V.mkv"), "vi");
    expect(await scanPacked(p("dl"), unpacker)).toMatchObject({ files: [], present: [{ size: 5 }] });
    await fs.rm(p("dl/V.mkv"));
    await fs.mkdir(p("dl/other"));
    await fs.writeFile(p("dl/other/x.mkv"), "video");
    expect(await scanPacked(p("dl"), unpacker)).toMatchObject({ files: [], present: [{ size: 5 }] });
  });
});
