import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeOperation,
  type OperationStep,
  partialOf,
  recoverDownload,
  recoverStep,
  saveDownload,
  TARGET_EXISTS,
  undoOperation,
} from "../src/fileops/index.ts";
import { parseFfprobe } from "../src/scanner/index.ts";

let tmp: string;
let to: string;
const bytes = new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHallo\n");
const FROM = "opensubtitles.com/42";
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-download-"));
  to = path.join(tmp, "Film (2006).de.srt");
});
afterEach(async () => {
  await fs.chmod(tmp, 0o755);
  await fs.rm(tmp, { recursive: true, force: true });
});
const saved = async () => {
  const r = await saveDownload(FROM, to, bytes);
  if (r.status !== "done") throw new Error(JSON.stringify(r));
  return r.record;
};

describe("eine geladene Datei ablegen", () => {
  it("liegt vollständig da, ohne Reste, und lässt sich rückgängig machen", async () => {
    const record = await saved();
    expect(record).toMatchObject({ action: "download", from: FROM, to, size: bytes.length, createdDirs: [] });
    expect(await fs.readdir(tmp)).toEqual(["Film (2006).de.srt"]);
    expect(new Uint8Array(await fs.readFile(to))).toEqual(bytes);
    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect(await fs.readdir(tmp)).toEqual([]);
  });

  it("ersetzt nie eine vorhandene Datei, auch keinen kaputten Symlink", async () => {
    await fs.writeFile(to, "meiner");
    expect(await saveDownload(FROM, to, bytes)).toEqual({ status: "skipped", reason: TARGET_EXISTS, to });
    expect(await fs.readFile(to, "utf8")).toBe("meiner");
    await fs.rm(to);
    await fs.symlink(path.join(tmp, "weg"), to);
    expect(await saveDownload(FROM, to, bytes)).toMatchObject({ status: "skipped" });
    expect(await fs.readdir(tmp)).toEqual(["Film (2006).de.srt"]);
  });

  it("legt keinen Ordner an: ist der des Videos weg, scheitert es", async () => {
    to = path.join(tmp, "weg", "Film.de.srt");
    expect(await saveDownload(FROM, to, bytes)).toMatchObject({ status: "failed" });
    expect(await fs.readdir(tmp)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("scheitert ohne Schreibrecht und lässt nichts liegen", async () => {
    await fs.chmod(tmp, 0o555);
    expect(await saveDownload(FROM, to, bytes)).toMatchObject({ status: "failed" });
    expect(await fs.readdir(tmp)).toEqual([]);
  });

  it("räumt einen Rest weg, den ein Absturz hinterließ", async () => {
    await fs.writeFile(partialOf(to), "halb");
    await saved();
    expect(await fs.readdir(tmp)).toEqual(["Film (2006).de.srt"]);
  });

  it("Rückgängig lässt eine geänderte Datei liegen, auch bei gleicher Länge", async () => {
    const record = await saved();
    const file = await fs.open(to, "r+");
    await file.write("2", 0);
    await file.close();
    expect((await fs.stat(to)).size).toBe(record.size);
    expect(await undoOperation(record)).toMatchObject({ status: "failed" });
    expect(await fs.readFile(to, "utf8")).toMatch(/^2/);
  });
});

describe("Absturz beim Ablegen", () => {
  it("vorher notiert, geht die Datei mit Rückgängig, aber nur mit dem geladenen Inhalt", async () => {
    const noted = { ...(await saved()), inode: 0, mtime: undefined };
    const text = await fs.readFile(to, "utf8");
    await fs.writeFile(to, text.replace("Hallo", "Meins"));
    expect(await undoOperation(noted)).toMatchObject({ status: "failed" });
    expect(await fs.readFile(to, "utf8")).toContain("Meins");
    await fs.writeFile(to, text);
    expect(await undoOperation(noted)).toEqual({ status: "undone" });
    expect(await fs.readdir(tmp)).toEqual([]);
  });

  it("ist die Datei schon da, gibt es den Eintrag für den Verlauf; sonst bleibt nichts und nichts Fremdes geht", async () => {
    let step: Parameters<typeof recoverDownload>[0] | undefined;
    const r = await saveDownload(FROM, to, bytes, (s) => {
      step = s;
    });
    expect(await recoverDownload(step!)).toEqual(r.status === "done" && r.record);
    await fs.writeFile(to, "meiner");
    expect(await recoverDownload(step!)).toBeUndefined();
    expect(await fs.readFile(to, "utf8")).toBe("meiner");
    await fs.rm(to);
    await fs.writeFile(partialOf(to), "halb");
    expect(await recoverDownload(step!)).toBeUndefined();
    expect(await fs.readdir(tmp)).toEqual([]);
  });
});

it("eine geladene Datei, die der Nutzer gelöscht hat, gilt als zurückgenommen, aber nicht, wenn ihr Ordner fehlt", async () => {
  await fs.mkdir(path.join(tmp, "Film"));
  to = path.join(tmp, "Film", "Film.de.srt");
  const record = await saved();
  await fs.rm(to);
  expect(await undoOperation(record)).toEqual({ status: "undone" });
  // Perhaps only its drive is not there
  await fs.rmdir(path.join(tmp, "Film"));
  expect(await undoOperation(record)).toMatchObject({ status: "failed" });
});

describe("was zu einer ersetzten Datei gehört", () => {
  const NOW = 1_700_000_000_000;
  const [video, sub] = ["Film.mkv", "Film.de.srt"];
  const at = (name: string) => path.join(tmp, name);
  const bak = (name: string) => `${name}.namarr-bak-${NOW}`;
  let step: OperationStep | undefined;
  beforeEach(async () => {
    await fs.writeFile(at("neu.mkv"), "neues Video");
    await fs.writeFile(at(video), "alt");
    await fs.writeFile(at(sub), "alter Untertitel");
  });
  const replace = (options: Parameters<typeof executeOperation>[1] = {}) =>
    executeOperation(
      { from: at("neu.mkv"), to: at(video), action: "copy" },
      {
        conflict: "overwrite",
        now: () => NOW,
        along: async (old) => (old === at(video) ? [at(sub)] : []),
        onStep: (s) => {
          step = s;
        },
        ...options,
      },
    );

  it("geht mit ins Backup und kommt mit Rückgängig wieder, auch wenn das Backup des Videos fehlt", async () => {
    const r = await replace();
    if (r.status !== "done") throw new Error(JSON.stringify(r));
    expect(r.record.along).toEqual([at(bak(sub))]);
    expect((await fs.readdir(tmp)).sort()).toEqual([bak(sub), video, bak(video), "neu.mkv"].sort());
    await fs.rm(at(bak(video)));
    expect(await undoOperation(r.record)).toEqual({ status: "undone" });
    expect(await fs.readFile(at(sub), "utf8")).toBe("alter Untertitel");
  });

  it("Rückgängig ersetzt keine Datei, die inzwischen so heißt, und lässt im Backup nichts ohne Besitzer zurück", async () => {
    const r = await replace();
    if (r.status !== "done") throw new Error(JSON.stringify(r));
    await fs.writeFile(at(sub), "meiner");
    expect(await undoOperation(r.record)).toEqual({ status: "undone" });
    expect(await fs.readFile(at(sub), "utf8")).toBe("meiner");
    expect((await fs.readdir(tmp)).sort()).toEqual([sub, video, "neu.mkv"].sort());
  });

  it("scheitert das Ersetzen, liegt alles wie vorher; ohne Ersetzen bleibt es, wo es ist", async () => {
    const before = (await fs.readdir(tmp)).sort();
    await fs.mkdir(partialOf(at(video)));
    await fs.writeFile(path.join(partialOf(at(video)), "x"), "");
    expect(await replace()).toMatchObject({ status: "failed" });
    await fs.rm(partialOf(at(video)), { recursive: true });
    expect((await fs.readdir(tmp)).sort()).toEqual(before);
    expect(await replace({ conflict: "skip" })).toMatchObject({ status: "skipped" });
    expect((await fs.readdir(tmp)).sort()).toEqual(before);
  });

  it("kann es nicht beiseite, wird trotzdem ersetzt", async () => {
    const r = await replace({ along: async () => [at("weg.de.srt")] });
    expect(r).toMatchObject({ status: "done" });
    expect(r.status === "done" && r.record.along).toBeUndefined();
    const failing = await replace({
      now: () => NOW + 1,
      along: async () => {
        throw new Error("Ordner nicht lesbar");
      },
    });
    expect(failing).toMatchObject({ status: "done" });
  });

  it("auch wenn das neue aus einem Archiv kommt: Rückgängig vergleicht erst den Inhalt, ein Absturz stellt alles zurück", async () => {
    const write = async (part: string) => void (await fs.writeFile(part, "neues Video"));
    await fs.writeFile(at("neu.zip"), "");
    const from = path.join(at("neu.zip!"), "neu.mkv");
    const unpack = () =>
      executeOperation(
        { from, to: at(video), action: "move" },
        {
          unpack: { size: 11, write },
          conflict: "overwrite",
          now: () => NOW,
          along: async () => [at(sub)],
          onStep: (s) => {
            step = s;
          },
        },
      );
    const before = (await fs.readdir(tmp)).sort();
    const r = await unpack();
    if (r.status !== "done") throw new Error(JSON.stringify(r));
    const other = async () => {
      throw new Error("anderer Inhalt");
    };
    expect(await undoOperation(r.record, other)).toMatchObject({ status: "failed" });
    expect(await fs.readdir(tmp)).toContain(bak(sub));
    expect(await recoverStep(step!)).toMatchObject({ action: "unpack", along: [at(bak(sub))] });
    expect(await undoOperation(r.record, async () => async () => {})).toEqual({ status: "undone" });
    expect((await fs.readdir(tmp)).sort()).toEqual(before);
    await unpack();
    await fs.rm(at(video));
    expect(await recoverStep(step!)).toBeUndefined();
    expect((await fs.readdir(tmp)).sort()).toEqual(before);
  });

  it("nach einem Absturz kommt es mit dem alten Video zurück, oder der Verlauf weiß davon", async () => {
    await replace();
    expect(await recoverStep(step!)).toMatchObject({ backup: at(bak(video)), along: [at(bak(sub))] });
    // Stopped before the new one had its name
    await fs.rm(at(video));
    expect(await recoverStep(step!)).toBeUndefined();
    expect((await fs.readdir(tmp)).sort()).toEqual([sub, video, "neu.mkv"].sort());
    expect(await fs.readFile(at(video), "utf8")).toBe("alt");
  });

  it.each(["copy", "unpack"] as const)("ist nach dem Absturz nur das alte Video zurück, kommt es noch nach: %s", async (action) => {
    await replace();
    await fs.rename(at(bak(video)), at(video));
    expect(await recoverStep({ ...step!, action })).toBeUndefined();
    expect((await fs.readdir(tmp)).sort()).toEqual([sub, video, "neu.mkv"].sort());
  });
});

it("ffprobe nennt die eingebetteten Untertitel mit Sprache", () => {
  const info = parseFfprobe({
    streams: [
      { codec_type: "subtitle", codec_name: "subrip", tags: { language: "ger" } },
      { codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng" }, disposition: { forced: 1 } },
      { codec_type: "subtitle" },
    ],
  });
  expect(info.subtitles).toEqual([
    { codec: "subrip", language: "ger", forced: false },
    { codec: "subrip", language: "eng", forced: true },
    { language: undefined, forced: false },
  ]);
});
