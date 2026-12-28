import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trackLanguage } from "../src/scanner/subtitles.ts";
import { type RemoveOptions, removeTracks, scanTracks, suggestRemoval } from "../src/tracks/index.ts";
import { readMatroska } from "../src/tracks/matroska.ts";
import { FFPROBE, hasFfmpeg, probeAll } from "./tracks-helpers.ts";
import { type El, editMkv, elements, master, plain, text, uint } from "./tracks-mkv.ts";

const tools = { ffprobe: FFPROBE };
let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-remove-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

async function remove(file: string, streams = [3], options: Partial<RemoveOptions> = {}) {
  const { seen } = await scanTracks(file, tools);
  return removeTracks(file, { remove: streams, seen, tools, ...options });
}

const subtitleDefaults = async (file: string) =>
  (await probeAll(file)).streams.filter((s) => s.codec_type === "subtitle").map((s) => s.disposition.default);

describe("Vorschlag", () => {
  it("der Kommentar in der gewünschten Sprache ersetzt nicht den Filmton", () => {
    const tracks = [
      { index: 1, type: "audio" as const, language: "en", default: true },
      { index: 2, type: "audio" as const, language: "de", commentary: true },
    ];
    expect(suggestRemoval(tracks, ["de"])).toEqual([]);
  });
  it("Hörfilm in der gewünschten Sprache ebenso wenig", () => {
    const tracks = [
      { index: 1, type: "audio" as const, language: "en" },
      { index: 2, type: "audio" as const, language: "de", title: "Hörfilmfassung" },
    ];
    expect(suggestRemoval(tracks, ["de"])).toEqual([]);
  });
  it("Nynorsk ist Norwegisch", () => {
    const language = (l: string) => trackLanguage(l);
    const tracks = [
      { index: 1, type: "audio" as const, language: language("nor") },
      { index: 2, type: "subtitle" as const, language: language("nno") },
    ];
    expect(suggestRemoval(tracks, [language("nor")!])).toEqual([]);
  });
});

describe.skipIf(!hasFfmpeg)("Was eine neu geschriebene Datei verlöre", () => {
  it("Untertitel ohne Standard-Markierung bleiben aus", async () => {
    const file = plain(dir, "a.mkv");
    expect(await subtitleDefaults(file)).toEqual([0, 0]);
    await remove(file);
    expect(await subtitleDefaults(file)).toEqual([0, 0]);
  });

  it("MKV: zwei Darsteller in den Tags bleiben zwei", async () => {
    const file = plain(dir, "a.mkv");
    const actor = (name: string) => master(0x67c8, text(0x45a3, "ACTOR"), text(0x4487, name));
    editMkv(file, (find) => find(0x1254c367).kids!.push(master(0x7373, master(0x63c0), actor("Anna"), actor("Bernd"))));
    const names = () => elements(file, 0x4487).map(String).filter((s) => ["Anna", "Bernd"].includes(s)); // biome-ignore format: short
    expect(names()).toEqual(["Anna", "Bernd"]);
    await remove(file);
    expect(names()).toEqual(["Anna", "Bernd"]);
  });

  it("MKV: Zusatzdaten der Bilder ohne Zuordnung in der Spur (HDR10+ aus VP9) bleiben", async () => {
    const file = plain(dir, "a.mkv");
    editMkv(file, (find, segment) => {
      const video = find(0x1654ae6b).kids!.find((k) => k.id === 0xae)!;
      video.kids = [...video.kids!.filter((k) => k.id !== 0x55ee), uint(0x55ee, 4)];
      const more = () => master(0x75a1, master(0xa6, uint(0xee, 4), { id: 0xa5, data: Buffer.from("b5003c0001040140", "hex") }));
      for (const c of segment.kids!.filter((k) => k.id === 0x1f43b675))
        c.kids = c.kids!.map((k) => (k.id === 0xa3 && k.data![0] === 0x81 ? master(0xa0, { id: 0xa1, data: k.data! }, more()) : k));
    });
    const before = elements(file, 0xa5).length;
    expect(before).toBeGreaterThan(70);
    await remove(file);
    expect(elements(file, 0xa5)).toHaveLength(before);
  });

  it("MKV: eine Sprache, die nur als LanguageBCP47 dasteht, bleibt", async () => {
    const file = plain(dir, "a.mkv");
    editMkv(file, (find) => {
      const sound = find(0x1654ae6b).kids!.filter((k) => k.id === 0xae)[1]!;
      sound.kids = [...sound.kids!.filter((k) => k.id !== 0x22b59c), text(0x22b59d, "de")];
    });
    const language = () => {
      let entry = {} as El;
      editMkv(file, (find) => (entry = find(0x1654ae6b).kids!.filter((k) => k.id === 0xae)[1]!));
      return entry.kids!.filter((k) => [0x22b59c, 0x22b59d].includes(k.id)).map((k) => `${k.data}`);
    };
    expect(language()).toEqual(["de"]);
    await remove(file);
    expect(language()).toEqual(["de"]);
  });

  it("MKV: was nur als LanguageBCP47 dasteht, gilt: deutscher Ton wird nicht als englischer vorgeschlagen", async () => {
    const file = plain(dir, "a.mkv");
    editMkv(file, (find) => {
      const sound = find(0x1654ae6b).kids!.filter((k) => k.id === 0xae)[2]!;
      sound.kids = [...sound.kids!.filter((k) => k.id !== 0x22b59c), text(0x22b59d, "de")];
    });
    const { tracks } = await scanTracks(file, tools);
    expect(tracks.find((t) => t.index === 2)?.language).toBe("de");
    expect(suggestRemoval(tracks, ["de"])).not.toContain(2);
  });
});

it("40 MB leere Elemente halten die Prüfung nicht auf", { timeout: 60_000 }, async () => {
  const body = Buffer.alloc(40_000_000);
  for (let i = 0; i < body.length; i += 2) body.writeUInt16BE(0xec80, i);
  const size = Buffer.alloc(8);
  size.writeUInt32BE(0x01000000);
  size.writeUInt32BE(body.length, 4);
  const file = path.join(dir, "a.mkv");
  await fs.writeFile(file, Buffer.concat([Buffer.from("1a45dfa38018538067", "hex"), size, body]));
  const waited = new Promise((resolve) => setTimeout(resolve, 10_000, "still reading"));
  expect(await Promise.race([readMatroska(file).then(() => "done", () => "refused"), waited])).not.toBe("still reading"); // biome-ignore format: one line
});
