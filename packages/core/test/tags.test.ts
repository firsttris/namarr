import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ReplaceStep, recoverReplace, undoOperation } from "../src/fileops/index.ts";
import { planTags, readTags, restoreTags, type TagChange, writeTags } from "../src/tags/index.ts";
import { FFMPEG, FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";

/** What the next write of a partial file is to do: the disk is full, or it writes something else than asked. */
const disk = vi.hoisted(() => ({ fault: undefined as undefined | "full" | "garbled" }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const open: typeof real.open = async (file, flags, mode) => {
    const handle = await real.open(file, flags, mode);
    if (!disk.fault || !String(file).endsWith(".part")) return handle;
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (data: unknown) => {
      if (disk.fault === "full") {
        await write(Buffer.from(data as Uint8Array).subarray(0, 100));
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
      const garbled = Buffer.from(data as Uint8Array);
      garbled[garbled.length - 3]! ^= 0xff;
      await write(garbled);
    };
    return handle;
  };
  return { ...real, open };
});

const FIXTURES = path.join(import.meta.dirname, "fixtures/tags");
const ALL = ["v24.mp3", "v23.mp3", "rich.flac", "rich.ogg", "rich.opus", "faststart.m4a", "tail.m4a"];

const MB = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const NEW: TagChange = {
  artist: ["Neue Künstlerin"],
  albumArtist: ["Verschiedene"],
  album: "Ein neues Album mit einem deutlich längeren Namen als vorher – Ünïcode",
  title: "Neuer Titel",
  track: 4,
  trackTotal: 12,
  disc: 2,
  discTotal: 3,
  date: "2001-04-05",
  recordingId: MB(3),
  releaseTrackId: MB(4),
  releaseId: MB(5),
  releaseGroupId: MB(6),
  artistIds: [MB(7)],
  albumArtistIds: [MB(8)],
};

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tags-"));
});
afterEach(async () => {
  disk.fault = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

const copy = async (name: string) => {
  const to = path.join(dir, name);
  await fs.copyFile(path.join(FIXTURES, name), to);
  return to;
};
const sha = async (file: string) =>
  createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
const audioMd5 = (file: string) =>
  execFileSync(FFMPEG, ["-v", "error", "-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "-"]).toString();
const decodes = (file: string) =>
  execFileSync(FFMPEG, ["-v", "error", "-xerror", "-i", file, "-map", "0:a", "-f", "md5", "-"], { stdio: "pipe" }).toString();
const probe = (file: string) =>
  JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-of", "json", "-show_format", "-show_streams", "-show_chapters", file]).toString()) as {
    format: { tags?: Record<string, string> };
    streams: { tags?: Record<string, string> }[];
    chapters: { start_time: string }[];
  };
const left = async () => (await fs.readdir(dir)).sort();

/** What of the fixtures' other tags stands in the file as bytes: none of it may get lost. */
const VORBIS = [
  "comment=Kommentar",
  "lyrics=Zeile eins\nZeile zwei",
  "replaygain_track_gain=-3.00 dB",
  "chapter000name=Eins",
  "genre=Rock",
];
const OTHERS = {
  mp3: ["PRIV", "player", "POPM", "a@b.test", "GEOB", "APIC", "COMM", "USLT", "TCON", "CHAP", "CTOC"]
    .map((text) => Buffer.from(text))
    // Written in UTF-16 by the fixture
    .concat(Buffer.from("replaygain_track_gain", "utf16le")),
  m4a: ["covr", "cpil", "tmpo", "replaygain_track_gain", "Zeile eins\nZeile zwei", "Kommentar", "Rock", "chpl"],
};
const othersOf = (name: string) => (name.endsWith(".mp3") ? OTHERS.mp3 : name.endsWith(".m4a") ? OTHERS.m4a : VORBIS);

describe.each(ALL)("Tags in %s", (name) => {
  it("liest die vorhandenen Werte", async () => {
    const { tags } = await readTags(await copy(name));
    expect(tags).toMatchObject({
      title: "Alt Titel",
      artist: ["Alt Künstler"],
      albumArtist: ["Alt Albumkünstler"],
      album: "Alt Album",
      track: 3,
      trackTotal: 9,
      disc: 1,
      discTotal: 2,
      date: "1999-02-03",
      recordingId: MB(1),
      releaseId: MB(2),
    });
  });

  it("schreibt alle Felder und lässt alles andere stehen", async () => {
    const file = await copy(name);
    const before = await fs.readFile(file);
    const result = await writeTags(file, NEW);
    expect(result.status).toBe("written");
    expect((await readTags(file)).tags).toEqual(NEW);
    const after = await fs.readFile(file);
    for (const other of othersOf(name)) {
      expect(before.includes(other), `Fixture: ${other}`).toBe(true);
      expect(after.includes(other), `verloren: ${other}`).toBe(true);
    }
  });

  it.skipIf(!hasFfmpeg)("lässt die Tondaten, Kapitel und das Bild, wie sie waren", async () => {
    const file = await copy(name);
    const [md5, was] = [audioMd5(file), probe(file)];
    await writeTags(file, NEW);
    expect(audioMd5(file)).toBe(md5);
    expect(() => decodes(file)).not.toThrow();
    const now = probe(file);
    expect(now.chapters).toHaveLength(was.chapters.length);
    expect(now.streams).toHaveLength(was.streams.length);
    const tags = { ...now.format.tags, ...now.streams[0]!.tags };
    const flat = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]));
    expect(flat.title).toBe("Neuer Titel");
    expect(flat.artist).toBe("Neue Künstlerin");
    expect(flat.genre).toBe("Rock");
  });

  it("stellt mit den Undo-Daten die alte Datei Bit für Bit wieder her, auch ohne Backup", async () => {
    const file = await copy(name);
    const before = await sha(file);
    const result = await writeTags(file, NEW);
    if (result.status !== "written") throw new Error(result.status);
    await fs.rm(result.record.backup!);
    // As the history keeps it
    await restoreTags(file, JSON.parse(JSON.stringify(result.undo)));
    expect(await sha(file)).toBe(before);
  });

  it("entfernt ein Feld, wenn es auf null gesetzt wird", async () => {
    const file = await copy(name);
    await writeTags(file, { album: null, disc: null, discTotal: null, recordingId: null });
    const { tags } = await readTags(file);
    expect(tags.album).toBeUndefined();
    expect(tags.disc).toBeUndefined();
    expect(tags.recordingId).toBeUndefined();
    expect(tags.title).toBe("Alt Titel");
    expect(tags.track).toBe(3);
  });

  it("behält die Gesamtzahl, wenn nur die Tracknummer geändert wird", async () => {
    const file = await copy(name);
    await writeTags(file, { track: 5 });
    expect((await readTags(file)).tags).toMatchObject({ track: 5, trackTotal: 9 });
  });

  it("weist eine abgeschnittene Datei zurück und fasst sie nicht an", async () => {
    const file = await copy(name);
    const whole = await fs.readFile(file);
    // In the middle of the tags
    const cut = name === "tail.m4a" ? whole.length - 200 : name.endsWith(".m4a") ? 1000 : name.endsWith(".mp3") ? 200 : 150;
    await fs.writeFile(file, whole.subarray(0, cut));
    const before = await sha(file);
    await expect(writeTags(file, NEW)).rejects.toMatchObject({ name: "TagError" });
    expect(await sha(file)).toBe(before);
    expect(await left()).toEqual([name]);
  });
});

describe("Vorschau und Namen", () => {
  it("nennt je Feld alt und neu und lässt Gleiches weg", async () => {
    const file = await copy("rich.flac");
    const before = await sha(file);
    const { diff } = await planTags(file, { title: "Alt Titel", album: "Anderes", releaseGroupId: MB(6), date: null });
    expect(diff).toEqual([
      { field: "album", from: "Alt Album", to: "Anderes" },
      { field: "date", from: "1999-02-03", to: null },
      { field: "releaseGroupId", from: null, to: MB(6) },
    ]);
    expect(await sha(file)).toBe(before);
  });

  it("schreibt nichts, wenn sich nichts ändert", async () => {
    const file = await copy("v24.mp3");
    const { ino, mtimeMs } = await fs.stat(file);
    expect(await writeTags(file, { title: "Alt Titel", track: 3 })).toEqual({ status: "unchanged" });
    expect(await fs.stat(file)).toMatchObject({ ino, mtimeMs });
    expect(await left()).toEqual(["v24.mp3"]);
  });

  it("benutzt in Vorbis-Kommentaren die Namen von Picard", async () => {
    const file = await copy("rich.ogg");
    await writeTags(file, NEW);
    const text = (await fs.readFile(file)).toString("latin1");
    for (const comment of [
      `MUSICBRAINZ_TRACKID=${MB(3)}`,
      `MUSICBRAINZ_RELEASETRACKID=${MB(4)}`,
      `MUSICBRAINZ_ALBUMID=${MB(5)}`,
      `MUSICBRAINZ_RELEASEGROUPID=${MB(6)}`,
      `MUSICBRAINZ_ARTISTID=${MB(7)}`,
      `MUSICBRAINZ_ALBUMARTISTID=${MB(8)}`,
      "TRACKNUMBER=4",
      "TRACKTOTAL=12",
      "TOTALTRACKS=12",
      "DISCNUMBER=2",
      "DISCTOTAL=3",
      "TOTALDISCS=3",
    ])
      expect(text).toContain(comment);
  });

  it("benutzt in MP4 die Freiform-Namen von Picard", async () => {
    const file = await copy("tail.m4a");
    await writeTags(file, NEW);
    const text = (await fs.readFile(file)).toString("latin1");
    for (const atom of ["Track Id", "Release Track Id", "Album Id", "Release Group Id", "Artist Id", "Album Artist Id"])
      expect(text).toContain(`MusicBrainz ${atom}`);
  });

  it("lässt eine ID3v2.3-Datei bei 2.3 und verbindet mehrere Künstler mit Schrägstrich", async () => {
    const file = await copy("v23.mp3");
    const tail = (await fs.readFile(file)).subarray(-128);
    await writeTags(file, { artist: ["Eins", "Zwei"], artistIds: [MB(3), MB(4)], date: "2001-04-05" });
    const bytes = await fs.readFile(file);
    expect(bytes[3]).toBe(3);
    expect(bytes.includes("TYER")).toBe(true);
    expect(bytes.includes("TDRC")).toBe(false);
    // The old ID3v1 tag at the end is not touched
    expect(bytes.subarray(-128).equals(tail)).toBe(true);
    expect((await readTags(file)).tags).toMatchObject({ artist: ["Eins/Zwei"], artistIds: [MB(3), MB(4)], date: "2001-04-05" });
    expect(await writeTags(file, { artist: ["Eins", "Zwei"] })).toEqual({ status: "unchanged" });
  });

  /** An MP3 made by hand: these text frames before the sound of a fixture. */
  const mp3Of = async (version: number, frames: Record<string, string>) => {
    const audio = await fs.readFile(path.join(FIXTURES, "v24.mp3"));
    const made = Object.entries(frames).map(([id, text]) => {
      const content = Buffer.from(`\0${text}`, "latin1");
      const head = Buffer.alloc(10);
      head.write(id, "latin1");
      head[7] = content.length;
      return Buffer.concat([head, content]);
    });
    const body = Buffer.concat(made);
    const file = path.join(dir, "made.mp3");
    const header = Buffer.from([0x49, 0x44, 0x33, version, 0, 0, 0, 0, 0, body.length]);
    await fs.writeFile(file, Buffer.concat([header, body, audio.subarray(10 + audio.readUInt8(8) * 128 + audio.readUInt8(9))]));
    return file;
  };

  it("lässt Felder, die nicht geändert werden, auch in ungewohnter Schreibweise stehen", async () => {
    // Two artists in one 2.3 frame, and totals without a number
    const file = await mp3Of(3, { TPE2: "Eins\0Zwei", TRCK: "/9", TPOS: "/2", TYER: "1999", TDAT: "xx" });
    const result = await writeTags(file, { title: "Neu" });
    expect(result).toMatchObject({ status: "written", diff: [{ field: "title", from: null, to: "Neu" }] });
    const text = (await fs.readFile(file)).toString("latin1");
    for (const kept of ["Eins\0Zwei", "/9", "/2", "xx"]) expect(text).toContain(kept);
    expect((await readTags(file)).tags).toMatchObject({ albumArtist: ["Eins", "Zwei"], trackTotal: 9, discTotal: 2 });
  });

  it("legt in einer MP4-Datei ohne Metadaten die Kästen an", async () => {
    const file = await copy("tail.m4a");
    const bytes = await fs.readFile(file);
    // The box holding the tags becomes free room
    bytes.write("free", bytes.indexOf("udta"));
    await fs.writeFile(file, bytes);
    await writeTags(file, NEW);
    expect((await readTags(file)).tags).toEqual(NEW);
  });

  it("schreibt in eine MP4-Datei mit leerem Metadaten-Kasten", async () => {
    const file = await copy("faststart.m4a");
    const bytes = await fs.readFile(file);
    bytes.write("free", bytes.indexOf("ilst"));
    await fs.writeFile(file, bytes);
    await writeTags(file, NEW);
    expect((await readTags(file)).tags).toEqual(NEW);
  });

  it("schreibt mehrere Künstler als mehrere Werte", async () => {
    for (const name of ["v24.mp3", "rich.flac", "rich.opus", "tail.m4a"]) {
      const file = await copy(name);
      await writeTags(file, { artist: ["Eins", "Zwei"], artistIds: [MB(3), MB(4)] });
      expect((await readTags(file)).tags, name).toMatchObject({ artist: ["Eins", "Zwei"], artistIds: [MB(3), MB(4)] });
    }
  });

  it("weist Werte zurück, die kein Tag sein können", async () => {
    const file = await copy("rich.flac");
    for (const change of [
      { track: 0 },
      { track: 1.5 },
      { date: "gestern" },
      { title: "a\0b" },
      { recordingId: "not an ID" },
      { artistIds: [MB(1), "x"] },
    ] as TagChange[])
      await expect(writeTags(file, change)).rejects.toMatchObject({ code: "value" });
  });
});

describe.skipIf(!hasFfmpeg)("Dateien ohne Tags und wachsende Tags", () => {
  const bare = async (name: string, codec: string[], extra: string[] = []) => {
    const file = path.join(dir, name);
    execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "sine=d=1", ...codec, "-map_metadata", "-1", ...extra, "-bitexact", file]);
    return file;
  };

  it.each([
    ["bare.mp3", ["-c:a", "libmp3lame"], ["-id3v2_version", "0", "-write_xing", "0"]],
    ["bare.flac", ["-c:a", "flac"], []],
    ["bare.ogg", ["-c:a", "libvorbis"], []],
    ["bare.opus", ["-c:a", "libopus"], []],
    ["bare.m4a", ["-c:a", "aac"], []],
    ["bare-faststart.m4a", ["-c:a", "aac"], ["-movflags", "+faststart"]],
  ])("legt in %s Tags an", async (name, codec, extra) => {
    const file = await bare(name, codec, extra);
    const [md5, before] = [audioMd5(file), await sha(file)];
    const result = await writeTags(file, NEW);
    if (result.status !== "written") throw new Error(result.status);
    expect((await readTags(file)).tags).toEqual(NEW);
    expect(audioMd5(file)).toBe(md5);
    expect(() => decodes(file)).not.toThrow();
    await restoreTags(file, result.undo);
    expect(await sha(file)).toBe(before);
  });

  it.each(["rich.ogg", "rich.opus", "rich.flac", "v24.mp3", "faststart.m4a", "tail.m4a"])(
    "%s verträgt einen Titel, der viel länger ist, und wieder einen kurzen",
    async (name) => {
      const file = await copy(name);
      const [md5, before] = [audioMd5(file), await sha(file)];
      // Over several Ogg pages, past every padding
      const long = "lang ".repeat(30_000);
      const first = await writeTags(file, { title: long });
      expect((await readTags(file)).tags.title).toBe(long);
      expect(audioMd5(file)).toBe(md5);
      expect(() => decodes(file)).not.toThrow();
      const second = await writeTags(file, { title: "kurz" });
      expect((await readTags(file)).tags.title).toBe("kurz");
      expect(audioMd5(file)).toBe(md5);
      expect(() => decodes(file)).not.toThrow();
      if (first.status !== "written" || second.status !== "written") throw new Error("not written");
      await restoreTags(file, second.undo);
      await restoreTags(file, first.undo);
      expect(await sha(file)).toBe(before);
    },
  );
});

describe("Die Dateien des Nutzers", () => {
  it("behält die alte Datei als Backup, und Undo der Operation holt sie zurück", async () => {
    const file = await copy("rich.flac");
    const before = await sha(file);
    const result = await writeTags(file, NEW);
    if (result.status !== "written") throw new Error(result.status);
    expect(await sha(result.record.backup!)).toBe(before);
    expect(await undoOperation(result.record)).toEqual({ status: "undone" });
    expect(await sha(file)).toBe(before);
    expect(await left()).toEqual(["rich.flac"]);
  });

  it("macht auch in derselben Millisekunde rückgängig, in der geschrieben wurde", async () => {
    const file = await copy("rich.flac");
    const before = await sha(file);
    const now = () => 1_700_000_000_000;
    const result = await writeTags(file, NEW, { now });
    if (result.status !== "written") throw new Error(result.status);
    const { record } = await restoreTags(file, result.undo, { now });
    expect(record.backup).not.toBe(result.record.backup);
    expect(await sha(file)).toBe(before);
    expect(await sha(result.record.backup!)).toBe(before);
  });

  it("ändert keinen anderen Namen derselben Datei (Hardlink eines Seeds)", async () => {
    const file = await copy("v24.mp3");
    const seed = path.join(dir, "seed.mp3");
    await fs.link(file, seed);
    const before = await sha(seed);
    await writeTags(file, NEW);
    expect(await sha(seed)).toBe(before);
    expect((await fs.stat(seed)).ino).not.toBe((await fs.stat(file)).ino);
  });

  it("behält die Rechte der Datei", async () => {
    const file = await copy("rich.opus");
    await fs.chmod(file, 0o640);
    await writeTags(file, NEW);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
  });

  it.each(["full", "garbled"] as const)("lässt das Original unberührt, wenn die Platte %s schreibt", async (fault) => {
    const file = await copy("rich.flac");
    const before = await sha(file);
    disk.fault = fault;
    await expect(writeTags(file, NEW)).rejects.toThrow(fault === "full" ? "ENOSPC" : /verif/i);
    expect(await sha(file)).toBe(before);
    expect(await left()).toEqual(["rich.flac"]);
  });

  it("räumt auf und lässt alles stehen, wenn vor dem Tausch abgebrochen wird", async () => {
    const file = await copy("rich.ogg");
    const before = await sha(file);
    const stop = () => {
      throw new Error("stopped");
    };
    await expect(writeTags(file, NEW, { onStep: stop })).rejects.toThrow("stopped");
    expect(await sha(file)).toBe(before);
    expect(await left()).toEqual(["rich.ogg"]);
  });

  it("gibt vor dem Tausch den Schritt an, mit dem ein Absturz aufgeräumt wird", async () => {
    const file = await copy("tail.m4a");
    const before = await sha(file);
    let step: ReplaceStep | undefined;
    let part: Buffer | undefined;
    const crash = (found: ReplaceStep) => {
      step = found;
      part = require("node:fs").readFileSync(found.part);
      throw new Error("stopped");
    };
    await expect(writeTags(file, NEW, { onStep: crash })).rejects.toThrow("stopped");
    // As after a crash: the finished new file is still there
    await fs.writeFile(step!.part, part!);
    await recoverReplace(step!);
    expect(await sha(file)).toBe(before);
    expect(await left()).toEqual(["tail.m4a"]);
  });

  it("tauscht nicht, wenn die Datei sich währenddessen geändert hat", async () => {
    const file = await copy("v23.mp3");
    const meddle = () => require("node:fs").appendFileSync(file, "x");
    await expect(writeTags(file, NEW, { onStep: meddle })).rejects.toThrow();
    expect((await readTags(file)).tags.title).toBe("Alt Titel");
    expect(await left()).toEqual(["v23.mp3"]);
  });

  it("stellt nicht wieder her, wenn die Datei seither geändert wurde", async () => {
    const file = await copy("rich.flac");
    const result = await writeTags(file, NEW);
    if (result.status !== "written") throw new Error(result.status);
    await writeTags(file, { title: "Von Hand" });
    const before = await sha(file);
    await expect(restoreTags(file, result.undo)).rejects.toMatchObject({ code: "changed" });
    expect(await sha(file)).toBe(before);
  });

  it("weist eine MP4-Datei zurück, deren Metadaten eine andere Art sind", async () => {
    const file = await copy("tail.m4a");
    const bytes = await fs.readFile(file);
    bytes.write("mdta", bytes.indexOf("mdirappl"));
    await fs.writeFile(file, bytes);
    await expect(writeTags(file, NEW)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("schreibt zwei Änderungen an derselben Datei nacheinander", async () => {
    const file = await copy("rich.flac");
    await Promise.all([writeTags(file, { title: "Eins" }), writeTags(file, { album: "Zwei" })]);
    expect((await readTags(file)).tags).toMatchObject({ title: "Eins", album: "Zwei" });
  });

  it("schreibt nicht durch einen symbolischen Link", async () => {
    const file = await copy("rich.flac");
    const link = path.join(dir, "link.flac");
    await fs.symlink(file, link);
    await expect(writeTags(link, NEW)).rejects.toMatchObject({ code: "not-a-file" });
  });

  it("weist eine Datei zurück, die keine der Formate ist", async () => {
    const file = path.join(dir, "notes.mp3");
    await fs.writeFile(file, "just some text, no audio at all".repeat(100));
    await expect(writeTags(file, NEW)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("weist eine Ogg-Datei mit kaputter Prüfsumme zurück, statt sie zu heilen", async () => {
    const file = await copy("rich.ogg");
    const bytes = await fs.readFile(file);
    bytes[bytes.length - 10]! ^= 1;
    await fs.writeFile(file, bytes);
    await expect(writeTags(file, NEW)).rejects.toMatchObject({ code: "unreadable" });
  });
});
