import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planTags, readTags, restoreTags, type TagChange, writeTags } from "../src/tags/index.ts";
import { fixture, frame, id3v1, mpegAudio, sha, syncsafe, tag, text, unsynchronise } from "./tags-helpers.ts";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tags-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const made = async (name: string, ...parts: Buffer[]) => {
  const file = path.join(dir, name);
  await fs.writeFile(file, Buffer.concat(parts));
  return file;
};

/** Refused with a reason, and the file as it was, with nothing beside it. */
async function refused(file: string, change: TagChange, reason: RegExp, code = "unsupported") {
  const before = await sha(file);
  await expect(writeTags(file, change)).rejects.toMatchObject({ code, message: expect.stringMatching(reason) });
  expect(await sha(file)).toBe(before);
  expect(await fs.readdir(dir)).toEqual([path.basename(file)]);
}

/** Written, and undone to the byte. */
async function writtenAndBack(file: string, change: TagChange) {
  const before = await sha(file);
  const result = await writeTags(file, change);
  if (result.status !== "written") throw new Error(result.status);
  const after = await fs.readFile(file);
  await restoreTags(file, JSON.parse(JSON.stringify(result.undo)));
  expect(await sha(file)).toBe(before);
  await fs.writeFile(file, after);
  return { result, after };
}

const PICTURE = Buffer.from([0, 0x69, 0x6d, 0x67, 0, 3, 0, 0xff, 0xd8, 0xff, 0xe0, 0xff, 0x00, 0x12, 0xff, 0xff, 0xd9]);

describe("ID3: Versionen und Kopf", () => {
  it("weist ID3v2.2 mit Grund zurück", async () => {
    const audio = await mpegAudio();
    const v22 = Buffer.concat([Buffer.from("TT2"), Buffer.from([0, 0, 4, 0]), Buffer.from("Alt")]);
    await refused(await made("a.mp3", tag(2, 0, v22), audio), { title: "Neu" }, /ID3v2\.2/);
  });

  it.each([
    ["einen erweiterten Kopf", 0x40],
    ["ein experimentelles Zeichen", 0x20],
    ["einen Fuß", 0x10],
    ["ein unbekanntes Zeichen", 0x01],
  ])("weist ein Tag mit %s zurück", async (_, flags) => {
    const file = await made("a.mp3", tag(4, flags, text(4, "TIT2", "Alt")), await mpegAudio());
    await refused(file, { title: "Neu" }, /extended header|footer|flag/i);
  });

  it.each([3, 4])("bleibt bei ID3v2.%i", async (version) => {
    const file = await made("a.mp3", tag(version, 0, text(version, "TIT2", "Alt")), await mpegAudio());
    const { after } = await writtenAndBack(file, { title: "Neu" });
    expect(after[3]).toBe(version);
  });

  it("weist eine Datei mit zwei ID3-Tags hintereinander zurück", async () => {
    const one = tag(4, 0, text(4, "TIT2", "Alt"));
    for (const between of [Buffer.alloc(0), Buffer.alloc(100)]) {
      const file = await made("a.mp3", one, between, one, await mpegAudio());
      await refused(file, { title: "Neu" }, /second ID3/i);
      await fs.rm(file);
    }
  });

  it("weist eine Datei mit einem ID3v2-Tag am Ende zurück", async () => {
    const body = text(4, "TIT2", "Hinten");
    const appended = Buffer.concat([tag(4, 0x10, body), Buffer.from("3DI"), Buffer.from([4, 0, 0x10]), syncsafe(body.length)]);
    for (const tail of [appended, Buffer.concat([appended, id3v1({ title: "x" })])]) {
      const file = await made("a.mp3", tag(4, 0, text(4, "TIT2", "Alt")), await mpegAudio(), tail);
      await refused(file, { title: "Neu" }, /at the end/i);
      await fs.rm(file);
    }
  });

  it("lässt ID3v1 und APE am Ende Byte für Byte stehen", async () => {
    const ape = Buffer.concat([Buffer.from("APETAGEX"), Buffer.alloc(24), Buffer.from("REPLAYGAIN_TRACK_GAIN\0-3 dB")]);
    const tail = Buffer.concat([ape, id3v1({ title: "Alt", genre: 17 })]);
    const file = await made("a.mp3", tag(3, 0, text(3, "TIT2", "Alt")), await mpegAudio(), tail);
    const { after } = await writtenAndBack(file, { title: "Ein viel längerer Titel als vorher" });
    expect(after.subarray(-tail.length).equals(tail)).toBe(true);
  });
});

describe("ID3: Unsynchronisation", () => {
  const frames = (version: number, flags = 0) => [
    frame(version, "APIC", PICTURE, flags),
    text(version, "TIT2", "Alt ÿà", flags),
    text(version, "TALB", "Album", flags),
  ];

  it("schreibt ein unsynchronisiertes 2.3-Tag ohne das Zeichen neu, mit denselben Bildern", async () => {
    const body = unsynchronise(Buffer.concat(frames(3)));
    expect(body.length).toBeGreaterThan(Buffer.concat(frames(3)).length);
    const file = await made("a.mp3", tag(3, 0x80, body), await mpegAudio());
    expect((await readTags(file)).tags).toMatchObject({ title: "Alt ÿà", album: "Album" });
    const { after } = await writtenAndBack(file, { album: "Neu" });
    expect(after[5]).toBe(0);
    // The picture as it was before unsynchronisation
    expect(after.includes(PICTURE)).toBe(true);
    expect((await readTags(file)).tags).toMatchObject({ title: "Alt ÿà", album: "Neu" });
  });

  it("ebenso ein 2.4-Tag, dessen Rahmen einzeln unsynchronisiert sind, mit Längenangabe", async () => {
    const each = [
      ["APIC", PICTURE, 0x02],
      ["TIT2", Buffer.from("\0Alt ÿà", "latin1"), 0x03],
    ] as const;
    const body = Buffer.concat(
      each.map(([id, content, flags]) => {
        const packed = unsynchronise(content);
        return frame(4, id, flags & 1 ? Buffer.concat([syncsafe(content.length), packed]) : packed, flags);
      }),
    );
    const file = await made("a.mp3", tag(4, 0x80, body), await mpegAudio());
    const { after } = await writtenAndBack(file, { album: "Neu" });
    expect(after[5]).toBe(0);
    expect(after.includes(PICTURE)).toBe(true);
    expect((await readTags(file)).tags).toMatchObject({ title: "Alt ÿà", album: "Neu" });
  });

  it("weist ein Tag zurück, das unsynchronisiert heißt und es nicht ist", async () => {
    const wrong = await made("a.mp3", tag(3, 0x80, Buffer.concat(frames(3))), await mpegAudio());
    await refused(wrong, { album: "Neu" }, /unsynchroni/i);
    await fs.rm(wrong);
    // 2.4: the tag says all frames are, and one does not
    const half = await made("b.mp3", tag(4, 0x80, Buffer.concat(frames(4))), await mpegAudio());
    await refused(half, { album: "Neu" }, /unsynchroni/i);
  });
});

describe("ID3: komprimierte und verschlüsselte Rahmen", () => {
  const opaque = async (id: string, version = 4) =>
    made(
      "a.mp3",
      tag(
        version,
        0,
        Buffer.concat([frame(version, id, Buffer.from([1, 2, 3, 4]), version === 4 ? 0x04 : 0x40), text(version, "TCON", "Rock")]),
      ),
      await mpegAudio(),
    );

  it.each<[string, TagChange]>([
    ["TIT2", { title: "Neu" }],
    ["TIT2", { title: null }],
    ["TRCK", { trackTotal: 3 }],
    ["TXXX", { releaseId: "00000000-0000-0000-0000-000000000001" }],
    ["UFID", { recordingId: "00000000-0000-0000-0000-000000000001" }],
  ])("weist die Datei zurück, wenn ein zu änderndes Feld in einem solchen Rahmen %s steht", async (id, change) => {
    for (const version of [3, 4]) {
      const file = await opaque(id, version);
      await refused(file, change, /compressed or encrypted/);
      await expect(planTags(file, change)).rejects.toMatchObject({ code: "unsupported" });
      await fs.rm(file);
    }
  });

  it("lässt ihn stehen, wenn ein anderes Feld geändert wird", async () => {
    const file = await opaque("TIT2");
    const { after } = await writtenAndBack(file, { album: "Neu" });
    expect(after.includes(frame(4, "TIT2", Buffer.from([1, 2, 3, 4]), 0x04))).toBe(true);
  });
});

describe("MP3 mit nur einem ID3v1-Tag", () => {
  const v1 = id3v1({ title: "Titel", artist: "Wer", album: "Platte", year: "1987", comment: "Notiz", track: 7, genre: 17 });

  it("nimmt, was es nicht ändert, in das neue Tag mit und lässt den Block stehen", async () => {
    const file = await made("a.mp3", await mpegAudio(), v1);
    expect((await readTags(file)).tags).toEqual({ title: "Titel", artist: ["Wer"], album: "Platte", date: "1987", track: 7 });
    const { result, after } = await writtenAndBack(file, { album: "Neu" });
    // The diff names only what changes
    expect(result.diff).toEqual([{ field: "album", from: "Platte", to: "Neu" }]);
    expect((await readTags(file)).tags).toEqual({ title: "Titel", artist: ["Wer"], album: "Neu", date: "1987", track: 7 });
    // Genre and comment, which namarr does not write
    expect(after.includes(Buffer.from("TCON"))).toBe(true);
    expect(after.includes(Buffer.from("\x0317"))).toBe(true);
    expect(after.includes(Buffer.from("COMM"))).toBe(true);
    expect(after.includes(Buffer.from("Notiz"))).toBe(true);
    expect(after.subarray(-128).equals(v1)).toBe(true);
  });

  it("nimmt ein entferntes Feld nicht mit", async () => {
    const file = await made("a.mp3", await mpegAudio(), v1);
    await writeTags(file, { album: null });
    expect((await readTags(file)).tags).toEqual({ title: "Titel", artist: ["Wer"], date: "1987", track: 7 });
  });

  it("schreibt nichts, wenn sich nichts ändert", async () => {
    const file = await made("a.mp3", await mpegAudio(), v1);
    expect(await writeTags(file, { title: "Titel" })).toEqual({ status: "unchanged" });
  });
});

describe("FLAC", () => {
  /** The metadata blocks of a FLAC file: type and length. */
  const blocks = (data: Buffer) => {
    const out: { type: number; length: number }[] = [];
    for (let at = data.indexOf("fLaC") + 4, last = false; !last; ) {
      last = Boolean(data[at]! & 0x80);
      out.push({ type: data[at]! & 0x7f, length: data.readUIntBE(at + 1, 3) });
      at += 4 + data.readUIntBE(at + 1, 3);
    }
    return out;
  };

  it("lässt ein ID3-Tag davor stehen", async () => {
    const id3 = tag(4, 0, text(4, "TIT2", "Davor"));
    const file = await made("a.flac", id3, await fixture("rich.flac"));
    const { after } = await writtenAndBack(file, { title: "Neu" });
    expect(after.subarray(0, id3.length).equals(id3)).toBe(true);
    expect((await readTags(file)).tags.title).toBe("Neu");
  });

  it("gleicht mit dem Füllblock aus, solange er reicht, und wächst sonst", async () => {
    const data = await fixture("rich.flac");
    const file = await made("a.flac", data);
    const padding = (b: Buffer) => blocks(b).find((x) => x.type === 1)!.length;
    const small = await writtenAndBack(file, { title: "Alt Titel und mehr" });
    expect(small.after.length).toBe(data.length);
    expect(padding(small.after)).toBeLessThan(padding(data));
    const large = await writtenAndBack(file, { title: "x".repeat(1000) });
    expect(large.after.length).toBeGreaterThan(data.length);
    expect(padding(large.after)).toBe(padding(small.after));
  });

  it("weist mehr ab, als ein Block fassen kann", async () => {
    const file = await made("a.flac", await fixture("rich.flac"));
    await refused(file, { title: "x".repeat(0x1000000) }, /too long/);
  });
});

describe("Speicher", () => {
  it("weist eine Datei über 512 MB zurück, ohne sie zu lesen", async () => {
    const file = await made("big.flac", await fixture("rich.flac"));
    await fs.truncate(file, 513 * 1024 * 1024);
    await expect(writeTags(file, { title: "Neu" })).rejects.toMatchObject({
      code: "unsupported",
      message: expect.stringMatching(/512 MB/),
    });
  });

  it("schreibt nie zwei Dateien zugleich", async () => {
    const files = await Promise.all(["a.flac", "b.flac", "c.flac"].map(async (name) => made(name, await fixture("rich.flac"))));
    let open = 0;
    let most = 0;
    await Promise.all(
      files.map((file) => writeTags(file, { title: "Neu" }, { onStep: () => (most = Math.max(most, ++open)) }).then(() => open--)),
    );
    expect(most).toBe(1);
  });
});

/** A fixed row of numbers, so that a failure can be repeated. */
function numbers(seed: number) {
  return (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
}

describe("Beschädigte Dateien", () => {
  it.each(["v24.mp3", "v23.mp3", "rich.flac", "rich.ogg", "rich.opus", "faststart.m4a", "tail.m4a"])(
    "%s: abgeschnitten, mit unsinnigen Längen oder gekippten Bytes wird richtig geschrieben oder abgelehnt",
    { timeout: 60_000 },
    async (name) => {
      const whole = await fixture(name);
      const random = numbers(whole.length);
      const file = path.join(dir, name);
      const cases: Buffer[] = [];
      for (let cut = 0; cut < whole.length; cut += 131) cases.push(whole.subarray(0, cut));
      for (let i = 0; i < 150; i++) {
        const bytes = Buffer.from(whole);
        const at = random(Math.min(bytes.length - 4, i % 3 ? 1500 : bytes.length - 4));
        if (i % 2) bytes[at] = random(256);
        else bytes.writeUInt32BE([0xffffffff, 0x7fffffff, 0x00ffffff, 1][random(4)]!, at);
        cases.push(bytes);
      }
      for (const bytes of cases) {
        await fs.writeFile(file, bytes);
        try {
          await writeTags(file, { title: "Neu" });
          expect((await readTags(file)).tags.title).toBe("Neu");
        } catch (e) {
          expect(e).toMatchObject({ name: "TagError" });
          expect((await fs.readFile(file)).equals(bytes)).toBe(true);
        }
        await Promise.all((await fs.readdir(dir)).filter((f) => f !== name).map((f) => fs.rm(path.join(dir, f))));
      }
    },
  );
});
