import { execFileSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ReplaceStep, recoverReplace, undoOperation } from "../src/fileops/index.ts";
import { msg } from "../src/i18n.ts";
import { NAMES, planChapters, readChapters, withChapters } from "../src/tracks/chapters.ts";
import { copyWithout } from "../src/tracks/copy.ts";
import { scanChapters, writeChapters } from "../src/tracks/index.ts";
import { readMatroska } from "../src/tracks/matroska.ts";
import { verifyChapters, verifyCopy } from "../src/tracks/verify.ts";
import { build, model } from "./tracks-build.ts";
import { FFMPEG, FFPROBE, hasFfmpeg, probeAll } from "./tracks-helpers.ts";

const tools = { ffprobe: FFPROBE };
let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-chapters-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

/** A minute of picture and two sound tracks, with the chapters of `chapters` (seconds and name). */
async function video(name = "e.mkv", chapters: [number, string][] = [], more: string[] = []) {
  const file = path.join(dir, name);
  const meta = path.join(dir, "meta.txt");
  await fs.writeFile(
    meta,
    `;FFMETADATA1\n${chapters.map(([at, title], i) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${at * 1000}\nEND=${(chapters[i + 1]?.[0] ?? 60) * 1000}\ntitle=${title}\n`).join("")}`,
  );
  execFileSync(FFMPEG, [
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=60:s=64x48:r=5", "-f", "lavfi", "-i", "sine=f=440:d=60"],
    ...["-i", meta, "-map", "0", "-map", "1", "-map_metadata", "2", "-map_chapters", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
    ...["-c:a", "aac", "-metadata:s:a:0", "language=ger", ...more, file],
  ]);
  await fs.rm(meta);
  return file;
}

/** Every packet of every stream, as ffmpeg reads it: nothing of the film may differ. */
const packets = (file: string) =>
  execFileSync(FFMPEG, ["-v", "error", "-i", file, "-map", "0", "-c", "copy", "-f", "framemd5", "-"])
    .toString()
    .split("\n")
    .filter((l) => !l.startsWith("#"))
    .join("\n");

const chaptersOfFile = async (file: string) =>
  (await probeAll(file)).chapters.map((c) => [Number((c as unknown as { start_time: string }).start_time), c.tags?.title]);

const write = async (file: string, wanted: { intro?: { start: number; end: number }; credits?: { start: number; end: number } }) => {
  const { seen } = await scanChapters(file, tools);
  return writeChapters(file, { ...wanted, seen, tools });
};
const INTRO = { start: 5, end: 25 };
const CREDITS = { start: 45, end: 55 };

describe.skipIf(!hasFfmpeg)("Kapitel für Vorspann und Abspann", { timeout: 60_000 }, () => {
  it("schreibt sie in eine Datei ohne Kapitel; alles andere bleibt, die alte Datei ist die Sicherung", async () => {
    const file = await video();
    const before = await fs.readFile(file);
    const streams = (await probeAll(file)).streams;
    const data = packets(file);
    const record = await write(file, { intro: INTRO, credits: CREDITS });
    expect(await chaptersOfFile(file)).toEqual([
      [0, NAMES.cold],
      [5, "Opening"],
      [25, NAMES.episode],
      [45, "Ending"],
      [55, NAMES.after],
    ]);
    expect((await probeAll(file)).streams).toEqual(streams);
    expect(packets(file)).toBe(data);
    expect(record.action).toBe("chapters");
    expect(record.removed?.size).toBe(before.length);
    expect((await fs.readFile(record.backup!)).equals(before)).toBe(true);

    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect((await fs.readdir(dir)).sort()).toEqual(["e.mkv"]);
  });

  it("behält die vorhandenen Kapitel", async () => {
    const file = await video("e.mkv", [
      [0, "Kapitel 1"],
      [30, "Kapitel 2"],
    ]);
    const data = packets(file);
    await write(file, { intro: INTRO, credits: CREDITS });
    expect(await chaptersOfFile(file)).toEqual([
      [0, "Kapitel 1"],
      [5, "Opening"],
      [25, NAMES.episode],
      [30, "Kapitel 2"],
      [45, "Ending"],
      [55, NAMES.after],
    ]);
    expect(packets(file)).toBe(data);
  });

  it("lässt einen vorhandenen Vorspann in Ruhe und fügt nur den Abspann hinzu", async () => {
    const file = await video("e.mkv", [
      [0, "Intro"],
      [20, "Folge"],
    ]);
    expect(await scanChapters(file, tools)).toMatchObject({ keptIntro: true, keptCredits: false, chapters: 2 });
    await write(file, { intro: INTRO, credits: CREDITS });
    expect((await chaptersOfFile(file)).map((c) => c[1])).toEqual(["Intro", "Folge", "Ending", NAMES.after]);
  });

  it("weigert sich, wenn nichts mehr hinzuzufügen ist", async () => {
    const file = await video("e.mkv", [
      [0, "Opening"],
      [50, "Credits"],
    ]);
    const before = await fs.readFile(file);
    await expect(write(file, { intro: INTRO, credits: CREDITS })).rejects.toThrow(msg("intro_refused_nothing"));
    expect((await fs.readFile(file)).equals(before)).toBe(true);
  });

  it.each([
    ["kurz davor", 5.4, 24.8],
    ["kurz danach", 4.6, 25.3],
    ["genau dort", 5, 25],
  ])("schreibt den Vorspann auch, wenn schon ein Kapitel der Datei %s beginnt", async (_, start, end) => {
    const file = await video("e.mkv", [
      [0, "Kapitel 1"],
      [5, "Kapitel 2"],
      [25, "Kapitel 3"],
    ]);
    await write(file, { intro: { start, end } });
    const chapters = await chaptersOfFile(file);
    expect(chapters.map((c) => c[1])).toEqual(["Kapitel 1", "Kapitel 2", "Opening", "Kapitel 3"]);
    expect(chapters[2]![0]).toBeGreaterThan(5);
    expect(chapters[2]![0]).toBeLessThan(5.01);
  });

  it("weigert sich bei anderen Containern", async () => {
    const file = await video("e.mp4");
    await expect(scanChapters(file, tools)).rejects.toThrow(msg("intro_refused_container"));
  });

  it.each([
    ["außerhalb der Laufzeit", { intro: { start: 5, end: 90 } }],
    ["verkehrt herum", { intro: { start: 20, end: 5 } }],
    ["überlappend", { intro: { start: 5, end: 50 }, credits: CREDITS }],
  ])("nimmt keine Zeiten %s", async (_, wanted) => {
    const file = await video();
    await expect(write(file, wanted)).rejects.toThrow(msg("intro_refused_times"));
  });

  async function fails(reason: string, more: Partial<Parameters<typeof writeChapters>[1]>) {
    const file = await video();
    const before = await fs.readFile(file);
    const { seen } = await scanChapters(file, tools);
    await expect(writeChapters(file, { intro: INTRO, seen, tools, ...more })).rejects.toThrow(reason);
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(await fs.readdir(dir)).toEqual(["e.mkv"]);
  }

  it("ändert nichts bei voller Platte", () => fails(msg("tracks_error_noSpace"), { freeSpace: async () => 1000 }));
  it("ändert nichts, wenn die Datei seit der Vorschau anders ist", () => fails(msg("tracks_refused_changed"), { seen: "0".repeat(64) }));
  it("ändert nichts beim Abbrechen", async () => {
    const stop = new AbortController();
    await fails(msg("tracks_error_cancelled"), { signal: stop.signal, onPart: () => stop.abort() });
  });
  it("lässt eine Datei in Ruhe, die während des Schreibens ersetzt wurde", async () => {
    const file = await video();
    const { seen } = await scanChapters(file, tools);
    const work = writeChapters(file, {
      intro: INTRO,
      seen,
      tools,
      // At once: a write still on its way could land after the new file took the place
      onPart: () => writeFileSync(file, "someone else's"),
    });
    await expect(work).rejects.toThrow();
    expect(await fs.readdir(dir)).toEqual(["e.mkv"]);
  });
  it("meldet ein weggefallenes Laufwerk und lässt nichts Halbes liegen", async () => {
    const file = await video();
    const { seen } = await scanChapters(file, tools);
    const gone = `${dir}-weg`;
    // At once: a rename still on its way can land after the new file was begun, and then that one goes with the drive
    const work = writeChapters(file, { intro: INTRO, seen, tools, onPart: () => renameSync(dir, gone) });
    await expect(work).rejects.toThrow();
    await fs.rename(gone, dir).catch(() => {});
    expect((await fs.readdir(dir)).sort()).toEqual(["e.mkv"]);
  });
  it("räumt das Halbe von einem beim Schreiben weggefallenen Laufwerk auf, sobald es wieder da ist", async () => {
    // Large enough that progress is told while the new file is being written
    const file = await video("e.mkv", [], ["-c:a", "pcm_s16le"]);
    const before = await fs.readFile(file);
    const { seen } = await scanChapters(file, tools);
    const gone = `${dir}-weg`;
    let part = "";
    let cut = false;
    const work = writeChapters(file, {
      intro: INTRO,
      seen,
      tools,
      onPart: (p) => (part = p),
      onProgress: () => {
        if (cut || !existsSync(part)) return;
        cut = true;
        renameSync(dir, gone);
      },
    });
    await expect(work).rejects.toThrow();
    expect(cut).toBe(true);
    // Out of reach while the drive is gone; the server keeps the note until it can look again
    await fs.rename(gone, dir);
    expect((await fs.readdir(dir)).sort()).toEqual([path.basename(part), "e.mkv"]);
    expect(await recoverReplace({ file, part })).toEqual({ done: true });
    expect(await fs.readdir(dir)).toEqual(["e.mkv"]);
    expect((await fs.readFile(file)).equals(before)).toBe(true);
  });
  it("bringt nach einem Absturz beim Tausch die Datei wieder in Ordnung", async () => {
    const file = await video();
    const before = await fs.readFile(file);
    const { seen } = await scanChapters(file, tools);
    let step: ReplaceStep | undefined;
    await expect(
      writeChapters(file, {
        intro: INTRO,
        seen,
        tools,
        onStep: (s) => {
          step = s;
          throw new Error("crash");
        },
      }),
    ).rejects.toThrow("crash");
    expect(await recoverReplace(step!)).toEqual({ done: true });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(await fs.readdir(dir)).toEqual(["e.mkv"]);
  });
});

describe("Kapitel in Dateien aller Bauarten", () => {
  const nothing = { numbers: new Set<number>(), uids: new Set<string>() };

  it("die Kopie mit Kapiteln sagt sonst dasselbe wie das Original", async () => {
    for (let seed = 1; seed <= 120; seed++) {
      const source = path.join(dir, `${seed}.mkv`);
      const target = path.join(dir, `${seed}.copy.mkv`);
      await fs.writeFile(source, build(model(seed)));
      const m = await readMatroska(source);
      const { node, written } = withChapters(undefined, [
        { start: 1, end: 2, name: "Opening", skipType: 1 },
        { start: 2, name: "Episode" },
      ]);
      await copyWithout(source, target, m, { gone: [], chapters: node });
      expect(await verifyCopy(source, target, nothing, { chapters: true }), `seed ${seed}`).toBeUndefined();
      const added = written.map((c) => ({
        uid: c.uid,
        start: c.start * 1e9,
        end: c.end && c.end * 1e9,
        name: c.name,
        skipType: c.skipType,
      }));
      expect(await verifyChapters(source, target, added), `seed ${seed}`).toBeUndefined();
      const again = await readMatroska(target);
      expect(readChapters([...again.meta.values()].find((n) => n.id === 0x1043a770)).atoms.map((a) => a.names[0])).toEqual([
        "Opening",
        "Episode",
      ]);

      // And once more, into the chapters that are there now
      const third = path.join(dir, `${seed}.third.mkv`);
      const next = withChapters(
        [...again.meta.values()].find((n) => n.id === 0x1043a770),
        [{ start: 4, name: "Ending" }],
      );
      await copyWithout(target, third, again, { gone: [], chapters: next.node });
      expect(await verifyCopy(target, third, nothing, { chapters: true }), `seed ${seed}`).toBeUndefined();
      const more = next.written.map((c) => ({ uid: c.uid, start: c.start * 1e9, name: c.name }));
      expect(await verifyChapters(target, third, more), `seed ${seed}`).toBeUndefined();
    }
  }, 60_000);

  it("die Prüfung merkt, wenn ein Kapitel anders ist oder fehlt", async () => {
    const source = path.join(dir, "a.mkv");
    const target = path.join(dir, "b.mkv");
    await fs.writeFile(source, build(model(3)));
    const { node, written } = withChapters(undefined, [{ start: 1, name: "Opening" }]);
    await copyWithout(source, target, await readMatroska(source), { gone: [], chapters: node });
    const [c] = written;
    expect(await verifyChapters(source, target, [{ uid: c!.uid, start: 2e9, name: "Opening" }])).toBeDefined();
    expect(await verifyChapters(source, target, [{ uid: c!.uid, start: 1e9, name: "Intro" }])).toBeDefined();
    expect(await verifyChapters(source, target, [])).toBeDefined();
    expect(await verifyCopy(source, target, nothing)).toBeDefined();
  });
});

describe("Was zu den Kapiteln dazukommt", () => {
  const plan = (atoms: { start: number; names: string[]; skipType?: number }[], wanted: Parameters<typeof planChapters>[1]) =>
    planChapters({ atoms: atoms.map((a) => ({ ...a, top: true })) }, wanted, 1000);

  it("nennt die Kapitel so, dass Jellyfin und mpv sie erkennen", () => {
    // jellyfin-plugin-chapter-segments, PluginConfiguration.cs, ignoring case; po5/chapterskip
    const jellyfin = {
      intro: /intro|opening|^OP$/i,
      outro: /outro|closing|credits|ending|^ED$/i,
      others:
        /break|ad|advertisement|intermission|advert|commercial|preview|next time on|next on|sneak peek|recap|last time on|previously on/i,
    };
    expect(NAMES.intro).toMatch(jellyfin.intro);
    expect(NAMES.intro).toMatch(/^Opening/);
    expect(NAMES.credits).toMatch(jellyfin.outro);
    expect(NAMES.credits).toMatch(/^Ending/);
    for (const name of [NAMES.cold, NAMES.episode, NAMES.after])
      for (const pattern of Object.values(jellyfin)) expect(name).not.toMatch(pattern);
    for (const pattern of [jellyfin.outro, jellyfin.others]) expect(NAMES.intro).not.toMatch(pattern);
    for (const pattern of [jellyfin.intro, jellyfin.others]) expect(NAMES.credits).not.toMatch(pattern);
  });

  it.each(["Intro", "OP", "Opening Credits", "Vorspann"])("erkennt „%s“ als vorhandenen Vorspann", (name) => {
    expect(plan([{ start: 0, names: [name] }], { intro: INTRO })).toMatchObject({ keptIntro: true, add: [] });
  });

  it.each(["Introduction", "Defending the wall", "Pending", "Openings night"])("hält „%s“ weder für Vorspann noch Abspann", (name) => {
    const got = plan([{ start: 500, names: [name] }], { intro: INTRO, credits: CREDITS });
    expect(got).toMatchObject({ keptIntro: false, keptCredits: false });
  });

  it.each(["Credits", "End Credits", "Endcredits", "ED 1", "Abspann", "Outro"])("erkennt „%s“ als vorhandenen Abspann", (name) => {
    expect(plan([{ start: 500, names: [name] }], { credits: CREDITS }).keptCredits).toBe(true);
  });

  it("erkennt ihn auch an der Art statt am Namen", () => {
    expect(plan([{ start: 0, names: ["Teil 1"], skipType: 1 }], { intro: INTRO }).keptIntro).toBe(true);
  });

  it("nimmt ein vorhandenes Kapitel als Grenze, aber nie mit demselben Anfang", () => {
    const { add } = plan(
      [
        { start: 0, names: ["1"] },
        { start: 5.4, names: ["2"] },
        { start: 25.2, names: ["3"] },
      ],
      { intro: INTRO },
    );
    expect(add).toEqual([{ start: 5.401, end: 25, name: "Opening", skipType: 1 }]);
  });
});
