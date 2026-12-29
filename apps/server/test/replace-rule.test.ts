import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { inspectVideo, type MediaInfo, probeFrames, type Version } from "@namarr/core";
import { describe, expect, it } from "vitest";
import {
  FACTS,
  type Fact,
  mayReplaceUnasked,
  type Proof,
  pictureBounds,
  unknownWords,
  unlisted,
  unproven,
} from "../src/server/replace-rule.server.ts";

type Track = MediaInfo["audio"][number];
const de: Track = { codec: "ac3", channels: 6, language: "de", bitRate: 640_000, sampleRate: 48_000 };
const en: Track = { codec: "ac3", channels: 6, language: "en", bitRate: 640_000, sampleRate: 48_000 };
const commentary: Track = { ...en, channels: 2, commentary: true };

const file = (media: Partial<MediaInfo> = {}, more: Partial<Version> = {}): Version => ({
  // As large as its picture and sound make it: a rate that does not fit the size is not believed
  size: (((media.videoBitRate ?? 9e6) + 1.35e6) * (media.duration ?? 7200)) / 8,
  release: { languages: [], source: "BluRay" },
  name: "Dune.mkv",
  titles: ["Dune"],
  sidecars: [],
  ...more,
  media: {
    size: more.size ?? (((media.videoBitRate ?? 9e6) + 1.35e6) * (media.duration ?? 7200)) / 8,
    mtime: 1,
    resolution: "1080p",
    videoCodec: "H.264",
    videoBitRate: 9e6,
    duration: 7200,
    bitDepth: 8,
    frameRate: 23.976,
    width: 1920,
    height: 1080,
    interlaced: false,
    chapters: 12,
    fonts: 0,
    audio: [de, en],
    subtitles: [],
    ...media,
  },
});
const older = (media: Partial<MediaInfo> = {}, more: Partial<Version> = {}) =>
  file({ resolution: "720p", videoBitRate: 4e6, ...media }, more);

/** One proof in which every fact holds; each case changes what one fact is about. */
const base = (): Proof => ({ next: file(), old: older(), otherEdition: false, onePart: false, sure: true });
const proof = (change: Partial<Proof>): Proof => ({ ...base(), ...change });

type Standing = "lost" | "unknown" | "equal" | "better";
/** A fact without an entry here does not compile: none can be forgotten. */
const SUB = { language: "de", forced: false };
const CASES: Record<Fact, Record<Standing, Partial<Proof>>> = {
  bitDepth: {
    lost: { old: older({ bitDepth: 10 }) },
    unknown: { next: file({ bitDepth: undefined }) },
    equal: {},
    better: { next: file({ bitDepth: 10 }) },
  },
  frameRate: {
    lost: { old: older({ frameRate: 50 }), next: file({ frameRate: 25 }) },
    unknown: { next: file({ frameRate: undefined }) },
    equal: {},
    better: { next: file({ frameRate: 50 }) },
  },
  shape: {
    lost: { old: older({ width: 960, height: 720 }) },
    unknown: { next: file({ width: undefined }) },
    equal: {},
    better: { next: file({ width: 1920, height: 1088 }) },
  },
  interlaced: {
    lost: { next: file({ interlaced: true }) },
    unknown: { next: file({ interlaced: undefined }) },
    equal: {},
    better: { old: older({ interlaced: true }) },
  },
  chapters: {
    lost: { next: file({ chapters: 0 }) },
    unknown: { next: file({ chapters: undefined }) },
    equal: {},
    better: { next: file({ chapters: 20 }) },
  },
  fonts: {
    lost: { old: older({ subtitles: [{ ...SUB, codec: "ass" }], fonts: 3 }), next: file({ subtitles: [{ ...SUB, codec: "ass" }] }) },
    unknown: { old: older({ subtitles: [{ ...SUB, codec: "ssa" }], fonts: 1 }), next: file({ fonts: undefined }) },
    equal: { old: older({ subtitles: [{ ...SUB, codec: "ass" }], fonts: 3 }), next: file({ fonts: 3 }) },
    better: { old: older({ fonts: 2 }) },
  },
  source: {
    lost: { old: older({}, { release: { languages: [], source: "Remux" } }) },
    unknown: { next: file({}, { release: { languages: [] } }) },
    equal: {},
    better: { next: file({}, { release: { languages: [], source: "Remux" } }) },
  },
  words: {
    lost: { next: file({}, { name: "Dune.2021.1080p.BluRay.ZZTOP.x264-GRP.mkv" }) },
    unknown: { next: file({}, { name: ["Dune.2021.AI.1080p-GRP", "Dune.mkv"] }) },
    equal: { old: older({}, { name: "Dune.2021.ZZTOP.720p.mkv" }), next: file({}, { name: "Dune.2021.ZZTOP.1080p.mkv" }) },
    better: { old: older({}, { name: "Dune.2021.ZZTOP.720p.mkv" }) },
  },
  runtime: {
    lost: { next: file({ duration: 6000 }) },
    unknown: { next: file({ duration: undefined }) },
    equal: { next: file({ duration: 7200 }) },
    better: { next: file({ duration: 7250 }) },
  },
  resolution: {
    lost: { next: file({ resolution: "576p" }) },
    unknown: { next: file({ resolution: undefined }) },
    equal: { next: file({ resolution: "720p" }) },
    better: { next: file({ resolution: "2160p", videoBitRate: 30e6 }) },
  },
  bitrate: {
    lost: { next: file({ videoBitRate: 2e6 }) },
    unknown: { next: file({ videoCodec: "ProRes" }) },
    equal: { next: file({ videoBitRate: 4e6 }) },
    better: { next: file({ videoBitRate: 20e6 }) },
  },
  hdr: {
    lost: { old: older({ hdr: "HDR10", hdr10plus: false }) },
    unknown: { old: older({ hdr: "HDR10" }), next: file({ hdr: "HDR10", hdr10plus: false }) },
    equal: { old: older({ hdr: "HLG" }), next: file({ hdr: "HLG" }) },
    better: { next: file({ hdr: "HDR10", hdr10plus: false }) },
  },
  audio: {
    lost: { next: file({ audio: [de] }) },
    unknown: { next: file({ audio: [de, { codec: "ac3", language: "en", sampleRate: 48_000 }] }) },
    equal: { old: older({ audio: [de, en, commentary] }), next: file({ audio: [de, en, commentary] }) },
    better: { next: file({ audio: [{ ...de, codec: "truehd", channels: 8, bitRate: undefined }, en] }) },
  },
  subtitles: {
    lost: { old: older({ subtitles: [{ language: "de", forced: true }] }) },
    unknown: { old: older({}, { sidecars: ["und"] }) },
    equal: { old: older({ subtitles: [{ language: "de", forced: false }] }), next: file({}, { sidecars: ["de"] }) },
    better: { next: file({ subtitles: [{ language: "de", forced: false }] }) },
  },
  edition: {
    lost: { otherEdition: true },
    unknown: { otherEdition: true },
    equal: { otherEdition: false },
    better: { otherEdition: false },
  },
  threeD: {
    lost: { old: older({}, { name: "Dune.2021.3D.HSBS.mkv" }) },
    unknown: { next: file({}, { name: "Dune.2021.3D.HSBS.mkv" }) },
    equal: { old: older({}, { name: "Dune.2021.3D.mkv" }), next: file({}, { name: "Dune.2021.3D.mkv" }) },
    better: {},
  },
  parts: { lost: { onePart: true }, unknown: { onePart: true }, equal: { onePart: false }, better: {} },
  identity: { lost: { sure: false }, unknown: { sure: false }, equal: { sure: true }, better: {} },
  warnings: {
    lost: { next: file({}, { name: ["Dune.2021.German.MD.1080p-GRP", "Dune.mkv"] }) },
    unknown: { next: file({}, { name: "Dune.2021.SCREENER.mkv" }) },
    equal: { old: older({}, { name: "Dune.2021.TS.mkv" }), next: file({}, { name: "Dune.2021.TS.mkv" }) },
    better: { old: older({}, { name: "Dune.2021.TS.mkv" }) },
  },
  claims: {
    lost: { next: file({ audio: [de] }, { name: "Dune.2021.German.DL.1080p.BluRay-GRP" }) },
    unknown: { next: file({ resolution: "1080p" }, { name: "Dune.2021.2160p.BluRay-GRP" }) },
    equal: { next: file({}, { name: "Dune.2021.German.DL.1080p.BluRay-GRP" }) },
    better: { next: file({ resolution: "2160p", videoBitRate: 30e6 }, { name: "Dune.2021.1080p.BluRay-GRP" }) },
  },
};

describe("Ohne Rückfrage ersetzt nur, was in jedem Punkt belegt gleich oder besser ist", () => {
  it("gilt im Grundfall", () => {
    expect(unproven(base())).toEqual([]);
    expect(mayReplaceUnasked(base())).toBe(true);
  });

  describe.each(FACTS)("%s", (fact) => {
    it.each(["lost", "unknown"] as const)("%s: fragt", (standing) => {
      const changed = proof(CASES[fact][standing]);
      expect(unproven(changed)).toContain(fact);
      expect(mayReplaceUnasked(changed)).toBe(false);
    });
    it.each(["equal", "better"] as const)("%s: steht dem nicht im Weg", (standing) => {
      expect(unproven(proof(CASES[fact][standing]))).not.toContain(fact);
    });
  });

  // Every case of the second review of the pull request
  it.each<[string, Fact, Partial<Proof>]>([
    ["10 auf 8 Bit", "bitDepth", { old: older({ bitDepth: 10 }) }],
    ["960x720 auf 1920x1080", "shape", { old: older({ width: 960, height: 720 }) }],
    [
      "Atmos auf TrueHD ohne",
      "audio",
      {
        old: older({ audio: [{ ...de, codec: "truehd", profile: "Dolby TrueHD + Dolby Atmos" }, en] }),
        next: file({ audio: [{ ...de, codec: "truehd", profile: "Dolby TrueHD" }, en] }),
      },
    ],
    ["AC3 640 auf 192", "audio", { next: file({ audio: [{ ...de, bitRate: 192_000 }, en] }) }],
    ["Kommentar, den nur der Titel nennt", "audio", { next: file({ audio: [de, { ...en, title: "Director's Commentary" }] }) }],
    ["Audiodeskription, die nur der Titel nennt", "audio", { next: file({ audio: [{ ...de, title: "Deutsch (Audiodeskription)" }, en] }) }],
    [
      "eine von zwei deutschen Untertitelspuren",
      "subtitles",
      { old: older({ subtitles: [SUB, { ...SUB, hearingImpaired: true }] }), next: file({ subtitles: [SUB] }) },
    ],
    ["fünf Minuten weniger", "runtime", { next: file({ duration: 6900 }) }],
    ["PAL-Dauer ohne PAL-Bildraten", "runtime", { next: file({ duration: 6905 }) }],
    [
      "Remux, die neue nennt keine Quelle",
      "source",
      { old: older({}, { release: { languages: [], source: "Remux" } }), next: file({}, { release: { languages: [] } }) },
    ],
    ["der Name sagt HDR, die Datei ist SDR", "claims", { next: file({}, { name: "Dune.2021.1080p.HDR.mkv" }) }],
    [
      "der Name sagt DTS 5.1, die Datei hat AAC Stereo",
      "claims",
      { next: file({ audio: [{ ...de, codec: "aac", channels: 2 }] }, { name: "Dune.2021.German.DTS.5.1.1080p.mkv" }) },
    ],
  ])("fragt: %s", (_, fact, change) => {
    expect(unproven(proof(change))).toContain(fact);
  });

  it("nimmt die PAL-Beschleunigung nicht für eine Kürzung", () => {
    const pal = { old: older({ duration: 7200, frameRate: 23.976 }), next: file({ duration: 6905, frameRate: 25 }) };
    expect(unproven(proof(pal))).not.toContain("runtime");
    expect(unproven(proof(pal))).not.toContain("frameRate");
  });

  it.each([
    "HC",
    "KORSUB",
    "HARDSUB",
    "UPSCALED",
    "AI.UPSCALE",
    "WORKPRINT",
    "R5",
    "SCR",
    "HTAB",
    "H-OU",
    "HDTSRip",
    "TSRip",
    "HQCAM",
    "PDVDRip",
    "MIC",
    "LiNE",
    "SAMPLE",
  ])("fragt bei %s im Namen", (word) => {
    expect(mayReplaceUnasked(proof({ next: file({}, { name: `Dune.2021.German.1080p.BluRay.${word}.x264-GRP.mkv` }) }))).toBe(false);
  });

  it("nennt das Wort, das niemand liest, die Release-Gruppe aber nicht", () => {
    const next = file({}, { name: "Dune.2021.German.1080p.BluRay.ZZTOP.x264-GRP.mkv" });
    expect(unknownWords(proof({ next }))).toEqual(["ZZTOP"]);
  });

  it("sagt, wo ffprobe etwas nennt, das keine Liste kennt", () => {
    expect(unlisted({ streams: [{ codec_name: "h264", brand_new: 1, disposition: { novel: 1 } }], format: { size: "1" } })).toEqual([
      "disposition.novel",
      "stream.brand_new",
    ]);
  });

  it("kennt auch die Felder, die erst andere Versionen von ffprobe nennen", () => {
    const fields =
      "dmix_mode ltrt_cmixlev ltrt_surmixlev loro_cmixlev loro_surmixlev divx_packed quarter_sample mime_codec_string seek_preroll alpha_mode ts_id ts_packetsize missing_streams";
    expect(unlisted({ streams: [Object.fromEntries(fields.split(" ").map((f) => [f, "1"]))] })).toEqual([]);
  });

  it("misst eine beschädigte alte Datei an der Laufzeit aus den Metadaten", () => {
    const broken = older({ duration: 7200 }, { broken: true });
    expect(unproven(proof({ old: broken }))).toContain("runtime");
    expect(unproven(proof({ old: broken, expected: 7200 }))).not.toContain("runtime");
    expect(unproven(proof({ old: broken, expected: 8400 }))).toContain("runtime");
  });

  it("nennt ein Bild, das stark komprimiert ist, nie besser", () => {
    expect(unproven(proof({ old: older({ videoBitRate: 1e6 }), next: file({ videoBitRate: 2e6 }) }))).toContain("bitrate");
  });

  it("hält Kommentar und Audiodeskription für eigene Spuren, nie für den Ton des Films", () => {
    const next = file({ audio: [de, { ...en, commentary: true }] });
    expect(unproven(proof({ next }))).toContain("audio");
    expect(unproven(proof({ next: file({ audio: [{ ...de, visualImpaired: true }, en] }) }))).toContain("audio");
  });
});

describe("Die Datenrate des Bildes, wo die Datei keine nennt", () => {
  // 8 GB in two hours: 8.9 Mbit/s in all, of which two AC3 tracks take 1.3 at the very most
  const silent = (more: Partial<MediaInfo> = {}, size = 8e9) => file({ videoBitRate: undefined, ...more }, { size });
  const asks = (next: Version, old: Version) => unproven(proof({ next, old })).includes("bitrate");

  it("ist aus Größe, Laufzeit und Ton belegt, wenn schon das Mindeste reicht", () => {
    expect(asks(silent(), older({ videoBitRate: undefined }, { size: 3.6e9 }))).toBe(false);
  });

  it("fragt, wenn das Mindeste der neuen unter dem Höchsten der alten liegt", () => {
    // The old one can hold up to its whole size: 7.8 Mbit/s of H.264
    expect(asks(silent(), older({ videoBitRate: undefined }, { size: 7e9 }))).toBe(true);
  });

  it("rechnet für Ton ohne Angabe das Höchste, was Codec und Kanäle hergeben", () => {
    // Two lossless 7.1 tracks could be all there is in the file
    const track: Track = { codec: "truehd", channels: 8, language: "de" };
    expect(asks(silent({ audio: [track, { ...track, language: "en" }] }), older())).toBe(true);
    const named = { ...track, bitRate: 1e6 };
    expect(asks(silent({ audio: [named, { ...named, language: "en" }] }), older())).toBe(false);
  });

  it("glaubt eine genannte Rate nur, wenn sie zu Größe und Laufzeit passt", () => {
    expect(asks(file(), older())).toBe(false);
    // 9 Mbit/s named, but the whole file is 1.1: a tag copied from another one
    expect(asks(file({ videoBitRate: 9e6 }, { size: 1e9 }), older())).toBe(true);
    // Far below what the size leaves for the picture: the old one's is then taken from its size
    expect(asks(file(), older({ videoBitRate: 1e6 }, { size: 9e9 }))).toBe(true);
  });

  it("fragt, wenn selbst das Mindeste stark komprimiert wäre, und ohne Laufzeit", () => {
    expect(asks(silent({}, 2.5e9), older({ videoBitRate: 1e6 }))).toBe(true);
    expect(asks(silent({ duration: undefined }), older())).toBe(true);
  });
});

describe("HDR10+, das nur die Bilder verraten", () => {
  const asks = (old: Version, next: Version) => unproven(proof({ old, next })).includes("hdr");
  const hdr = (more: Partial<MediaInfo>) => ({ hdr: "HDR10", ...more });

  it("braucht keine Frage, wenn beide nachgesehen sind", () => {
    expect(asks(older(hdr({ hdr10plus: false })), file(hdr({ hdr10plus: false })))).toBe(false);
    expect(asks(older(hdr({ hdr10plus: false })), file(hdr({ hdr10plus: true })))).toBe(false);
    expect(asks(older(), file(hdr({ hdr10plus: false })))).toBe(false);
    expect(asks(older({ hdr: "HLG" }), file({ hdr: "HLG" }))).toBe(false);
  });

  it("fragt, wenn es verloren ginge oder niemand nachsehen konnte", () => {
    expect(asks(older(hdr({ hdr10plus: true })), file(hdr({ hdr10plus: false })))).toBe(true);
    expect(asks(older(hdr({})), file(hdr({ hdr10plus: false })))).toBe(true);
    expect(asks(older({ hdr: "DV", dvProfile: 8, hdr10plus: false }), file(hdr({ hdr10plus: false })))).toBe(true);
    expect(asks(older({ hdr: "DV", dvProfile: 8, hdr10plus: false }), file({ hdr: "DV", dvProfile: 5, hdr10plus: false }))).toBe(true);
  });

  it("zählt ein HDR10+ im Namen der neuen nicht gegen sie, wo nichts verloren gehen kann", () => {
    const next = file(hdr({ hdr10plus: true }), { release: { languages: [], source: "BluRay", hdr: "HDR10+" } });
    expect(asks(older(), next)).toBe(false);
  });
});

const has = ["ffmpeg", "ffprobe"].every((tool) => {
  try {
    execFileSync(tool, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});

/** A file with a bit of everything: a property namarr does not know of must not pass unnoticed. */
describe.skipIf(!has)("Was ffprobe über eine echte Datei sagt", () => {
  function rich(extension: "mkv" | "mp4") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-probe-"));
    const at = (name: string) => path.join(dir, name);
    fs.writeFileSync(at("subs.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHallo\n");
    fs.writeFileSync(at("font.ttf"), "not really a font");
    fs.writeFileSync(at("meta.txt"), ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n");
    const out = at(`rich.${extension}`);
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x240:d=2:r=25",
      "-f",
      "lavfi",
      "-i",
      "anoisesrc=r=48000:d=2",
      "-i",
      at("subs.srt"),
      "-i",
      at("meta.txt"),
      "-map",
      "0",
      "-map",
      "1",
      "-map",
      "2",
      "-map_chapters",
      "3",
      "-metadata:s:a:0",
      "language=ger",
      "-metadata:s:a:0",
      "title=Kommentar",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "ac3",
      ...(extension === "mkv" ? ["-c:s", "srt", "-attach", at("font.ttf"), "-metadata:s:t:0", "mimetype=font/ttf"] : ["-c:s", "mov_text"]),
      out,
    ]);
    return { dir, out };
  }

  it.each(["mkv", "mp4"] as const)("steht alles in der Liste (%s)", (extension) => {
    const { dir, out } = rich(extension);
    const json = JSON.parse(
      execFileSync("ffprobe", ["-v", "quiet", "-of", "json", "-show_streams", "-show_format", "-show_chapters", out]).toString(),
    );
    fs.rmSync(dir, { recursive: true, force: true });
    expect(unlisted(json)).toEqual([]);
  });

  it("liest Kapitel, Schriften, Abtastrate und HDR10+ (das diese Datei nicht hat)", async () => {
    const { dir, out } = rich("mkv");
    const media = await inspectVideo(out);
    const frames = await probeFrames(out);
    fs.rmSync(dir, { recursive: true, force: true });
    expect(media).toMatchObject({ chapters: 1, fonts: 1, interlaced: false, width: 320, height: 240 });
    // The attached font is sized, so it comes off the picture
    expect(media).toMatchObject({ otherBytes: "not really a font".length });
    expect(media!.otherUnsized).toBeUndefined();
    expect(media!.audio[0]).toMatchObject({ sampleRate: 48_000, title: "Kommentar", bitRate: expect.any(Number) });
    expect(frames).toEqual({ hdr10plus: false, interlaced: false });
  });
});

describe("Die Grenzen der Bildrate sind belegt, nicht geschätzt", () => {
  const bounds = (media: Partial<MediaInfo>, size = 8e9) => pictureBounds(file(media, { size }));
  const silent = (track: Partial<Track>) => ({ videoBitRate: undefined, audio: [{ ...de, bitRate: undefined, ...track }] });
  const total = (8e9 * 8) / 7200;

  it("zieht angehängte Dateien ab, wo ihre Größe zu lesen ist", () => {
    const found = bounds({ videoBitRate: undefined, otherBytes: 7.9e9 })!;
    expect(found.high).toBeLessThan(120_000);
    expect(found.low).toBe(0);
  });

  it("weiß nichts, wo etwas in der Datei steckt, dessen Größe niemand nennt", () => {
    expect(bounds({ videoBitRate: undefined, otherUnsized: true })).toMatchObject({ low: 0 });
    // A named rate proves nothing then either: there is nothing to hold it against
    expect(bounds({ videoBitRate: 9e6, otherUnsized: true })).toMatchObject({ low: 0 });
  });

  it.each([
    ["aac", 320_000],
    ["opus", 510_000],
    ["vorbis", 500_000],
  ])("rechnet für %s in Stereo mit mindestens %d bit/s", (codec, most) => {
    expect(bounds(silent({ codec, channels: 2 }))!.low).toBeLessThanOrEqual(total * 0.98 - most);
  });

  it("sagt über das Bild einer abgeschnittenen alten Datei nichts aus ihrer Größe", () => {
    const old = older({ videoBitRate: undefined, problem: "truncated" }, { size: 2e9 });
    expect(unproven(proof({ old, next: file({ videoBitRate: undefined }, { size: 4e9 }), expected: 7200 }))).toContain("bitrate");
  });

  it("rechnet unkomprimierten Ton aus, was immer ein Tag behauptet", () => {
    const pcm = silent({ codec: "pcm_s24le", channels: 6, sampleRate: 48_000, bitRate: 64_000 });
    expect(bounds(pcm)!.low).toBeLessThan(total - 6 * 24 * 48_000 + 1);
  });

  it("glaubt dem Ton keine Rate, die nicht stimmen kann", () => {
    const tagged = bounds(silent({ codec: "truehd", channels: 8, bitRate: 1000 }))!;
    expect(tagged.low).toBeLessThanOrEqual(bounds(silent({ codec: "truehd", channels: 8 }))!.low);
  });
});

describe.skipIf(!has)("Schriften und eine zweite Videospur sind kein Bild", () => {
  const SECONDS = 4;
  /** A lean picture, alone, with a large font beside it, or with a second video stream. */
  async function lean(extra: "none" | "font" | "video") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-lean-"));
    const at = (name: string) => path.join(dir, name);
    const rate = ["-b:v", "2500k", "-minrate", "2500k", "-maxrate", "2500k", "-bufsize", "1250k", "-x264-params", "nal-hrd=cbr"];
    fs.writeFileSync(at("font.ttf"), Buffer.alloc(4_000_000, 7));
    const out = at("lean.mkv");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=s=1920x1080:r=24:d=${SECONDS},noise=alls=60:allf=t`,
      "-f",
      "lavfi",
      "-i",
      `anoisesrc=r=48000:d=${SECONDS}`,
      ...(extra === "video" ? ["-f", "lavfi", "-i", `testsrc2=s=640x360:r=24:d=${SECONDS},noise=alls=60:allf=t`] : []),
      "-map",
      "0",
      "-map",
      "1",
      ...(extra === "video" ? ["-map", "2"] : []),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      ...rate,
      "-c:a",
      "ac3",
      "-b:a",
      "640k",
      ...(extra === "font" ? ["-attach", at("font.ttf"), "-metadata:s:t:0", "mimetype=font/ttf"] : []),
      out,
    ]);
    const media = (await inspectVideo(out))!;
    const size = fs.statSync(out).size;
    fs.rmSync(dir, { recursive: true, force: true });
    return { size, media };
  }

  it.each(["none", "font", "video"] as const)("rechnet dem Bild nichts zu, was nicht dazugehört (%s)", async (extra) => {
    const found = pictureBounds(await lean(extra))!;
    // The picture is 2.5 Mbit/s: what is taken for certain never lies above it
    expect(found.low).toBeLessThanOrEqual(2_800_000);
    if (extra === "video") expect(found.low).toBe(0);
  });
});
