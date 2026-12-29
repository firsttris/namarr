import { describe, expect, it } from "vitest";
import { isCamRip, judgeRelease, judgeReplacement, type ReplacementVerdict, type Version } from "../src/fileops/replacement.ts";
import type { MediaInfo } from "../src/scanner/inspect.ts";

const media = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  size: 1,
  mtime: 1,
  resolution: "720p",
  videoCodec: "H.264",
  audio: [{ codec: "ac3", channels: 6, language: "de" }],
  subtitles: [],
  duration: 3600,
  ...over,
});
const file = (over: Partial<MediaInfo> = {}, more: Partial<Version> = {}): Version => ({ size: 1000, media: media(over), ...more });
const judge = (next: Version, old: Version = file()) => judgeReplacement(next, old, "de");

describe("Ist die neue Datei wirklich besser?", () => {
  it("besser: höhere Auflösung und nichts verloren", () => {
    expect(judge(file({ resolution: "1080p" }))).toMatchObject({ verdict: "better", losses: [] });
  });

  it("nicht besser: dasselbe noch einmal, auch wenn sie größer ist", () => {
    expect(judge(file({}, { size: 5000 })).verdict).toBe("notBetter");
  });

  it("nicht besser: beschädigt oder viel kürzer", () => {
    expect(judge(file({ resolution: "2160p", problem: "truncated" })).verdict).toBe("notBetter");
    expect(judge(file({ resolution: "2160p", duration: 600 })).verdict).toBe("notBetter");
  });

  it("nicht eindeutig: besser, aber eine Sprache geht verloren", () => {
    const old = file({
      audio: [
        { codec: "ac3", channels: 6, language: "de" },
        { codec: "ac3", channels: 6, language: "en" },
      ],
    });
    const result = judge(file({ resolution: "1080p" }), old);
    expect(result.verdict).toBe("unsure");
    expect(result.losses).toContainEqual({ kind: "audio", language: "en" });
  });

  it("nennt verlorene Untertitel, auch erzwungene und die eigenen Dateien, die mit der alten gehen", () => {
    const old = file({ subtitles: [{ language: "de", forced: true }] }, { sidecars: ["en"] });
    const result = judge(file({ resolution: "1080p" }), old);
    expect(result.losses).toContainEqual({ kind: "subtitles", language: "de", forced: true });
    expect(result.losses).toContainEqual({ kind: "subtitles", language: "en" });
    expect(result.verdict).toBe("unsure");
  });

  it("nicht besser: nur Verluste", () => {
    expect(judge(file({ audio: [{ codec: "ac3", channels: 6, language: "en" }] })).verdict).toBe("notBetter");
  });

  it("besser: die gewünschte Sprache kommt dazu", () => {
    const old = file({ audio: [{ codec: "ac3", language: "en" }] });
    const next = file({
      audio: [
        { codec: "ac3", language: "de" },
        { codec: "ac3", language: "en" },
      ],
    });
    expect(judge(next, old)).toMatchObject({ verdict: "better", gains: ["language"] });
  });

  it("nicht eindeutig: eine Tonspur ohne Sprache kann die fehlende sein", () => {
    const old = file({
      audio: [
        { codec: "ac3", language: "de" },
        { codec: "ac3", language: "en" },
      ],
    });
    const next = file({ resolution: "1080p", audio: [{ codec: "ac3", language: "de" }, { codec: "ac3" }] });
    const result = judge(next, old);
    expect(result.verdict).toBe("unsure");
    expect(result.losses).toEqual([]);
  });

  it("nicht zu beurteilen, wenn eine Datei nicht gelesen werden konnte", () => {
    expect(judge({ size: 1 }).verdict).toBe("unknown");
    expect(judge(file(), { size: 1 }).verdict).toBe("unknown");
  });

  it("nicht eindeutig: nur der Name verspricht eine bessere Quelle", () => {
    const old = file({}, { release: { languages: [], source: "WEB" } });
    expect(judge(file({}, { release: { languages: [], source: "BluRay" } }), old).verdict).toBe("unsure");
  });

  it("besser: ersetzt eine beschädigte Datei", () => {
    expect(judge(file(), file({ problem: "truncated" }))).toMatchObject({ verdict: "better", gains: ["repaired"] });
  });
});

describe("Was der Name eines Releases verspricht", () => {
  const present = { resolution: "720p", source: "WEB", videoCodec: "H.264", languages: ["de", "en"], size: 1000 };
  const by = (release: Parameters<typeof judgeRelease>[0], size: number | null = null) =>
    Object.fromEntries(judgeRelease(release, size, present, "de").map((r) => [r.key, r.result]));

  it("besser, schlechter, gleich oder unbekannt je Eigenschaft", () => {
    expect(by({ resolution: "1080p", source: "HDTV", languages: ["de"] }, 2000)).toEqual({
      resolution: "better",
      language: "worse",
      source: "worse",
      codec: "unknown",
      size: "larger",
    });
  });

  it("ein Name ohne Sprache ist unbekannt, nicht schlecht", () => {
    expect(by({ languages: [] }).language).toBe("unknown");
  });
});

const GB = 1e9;
const de5 = { codec: "ac3", channels: 6, language: "de" };
const version = (over: Partial<MediaInfo> = {}, more: Partial<Version> = {}): Version => ({
  size: 8 * GB,
  media: { size: 1, mtime: 1, resolution: "720p", videoCodec: "H.264", audio: [de5], subtitles: [], duration: 7200, ...over },
  ...more,
});
const verdictOf = (next: Version, old: Version, expected?: number) => judgeReplacement(next, old, "de", expected).verdict;

/** Ticked in advance is only "better": what these files lose, or leave open, must not be. */
describe("nicht von selbst als „wirklich besser“ angekreuzt", () => {
  it("mehr Auflösung bei einem Zehntel der Datenrate und demselben Codec", () => {
    // 8 GB in two hours are 8.9 Mbit/s, 800 MB are 0.9 Mbit/s for more than twice the pixels
    expect(
      verdictOf(version({ resolution: "1080p", videoBitRate: 700_000 }, { size: 0.8 * GB }), version({ videoBitRate: 8_300_000 })),
    ).not.toBe("better");
  });

  it("die englische Tonspur fällt von 7.1 auf Stereo", () => {
    const old = version({ audio: [de5, { codec: "truehd", channels: 8, language: "en" }] });
    expect(verdictOf(version({ resolution: "1080p", audio: [de5, { codec: "aac", channels: 2, language: "en" }] }), old)).not.toBe(
      "better",
    );
  });

  it("die gewünschte Tonspur fällt von TrueHD auf AAC", () => {
    const old = version({ audio: [{ codec: "truehd", channels: 8, language: "de" }] });
    expect(verdictOf(version({ resolution: "1080p", audio: [{ codec: "aac", channels: 8, language: "de" }] }), old)).not.toBe("better");
  });

  it("eine Fassung, die 40 Minuten länger läuft", () => {
    expect(verdictOf(version({ resolution: "1080p", duration: 9600 }), version())).not.toBe("better");
  });

  it("die Sprache kommt dazu, aber aus einem HDTV-Mitschnitt statt von der BluRay", () => {
    const old = version({ audio: [{ ...de5, language: "en" }] }, { release: { languages: [], source: "BluRay" } });
    const next = version({ audio: [de5, { ...de5, language: "en" }] }, { release: { languages: [], source: "HDTV" } });
    expect(verdictOf(next, old)).not.toBe("better");
  });

  it("die alte ist nicht lesbar, und die neue hat die gewünschte Sprache nicht", () => {
    const old = version({ problem: "unreadable", resolution: undefined, videoCodec: undefined, duration: undefined, audio: [] });
    expect(verdictOf(version({ resolution: "480p", audio: [{ ...de5, language: "en" }] }), old)).not.toBe("better");
  });

  it("die neue hat gar keinen Ton, die alte ist abgeschnitten", () => {
    expect(verdictOf(version({ audio: [] }), version({ problem: "truncated", audio: [] }))).not.toBe("better");
  });
});

describe("Mitschnitt aus dem Kino", () => {
  it.each(["Dune.2021.German.TS.MD.x264-GRP", "Dune.2021.1080p.HDCAM-GRP", "Dune.2021.TELESYNC.mkv"])("erkennt %s", (name) => {
    expect(isCamRip(name)).toBe(true);
  });
  it.each(["Cam.2018.1080p.WEB.h264-GRP", "Dune.2021.1080p.BluRay.x264-GRP", "Dune (2021).ts", "TS.Spivet.2013.720p"])(
    "hält %s nicht dafür",
    (name) => {
      expect(isCamRip(name)).toBe(false);
    },
  );
});

describe("Aus dem Kino, in der Mediathek: ein Titel ist kein Kinomitschnitt", () => {
  it.each([
    ["Dark - S01E01 - The Cam.mkv", ["Dark", "The Cam"]],
    ["My TS Story.mkv", ["My TS Story"]],
    ["Show S02E03 TC 2000.mkv", ["Show", "TC 2000"]],
    ["Inside the Cam (2019).mkv", ["Inside the Cam"]],
  ])("hält %s nicht dafür, wenn die Titel bekannt sind", (name, titles) => {
    expect(isCamRip(name, titles)).toBe(false);
  });
  it.each([
    ["Dune (2021) TS.mkv", ["Dune"]],
    ["Dune.2021.HDCAM.mkv", ["Dune"]],
    ["Dark - S01E01 - The Cam TELESYNC.mkv", ["Dark", "The Cam"]],
    ["Cam (2018) CAM.mkv", ["Cam"]],
  ])("erkennt %s trotz des Titels", (name, titles) => {
    expect(isCamRip(name, titles)).toBe(true);
  });
});

type Spec = {
  res: string;
  codec: string;
  mbit?: number;
  gb?: number;
  min?: number;
  src?: string;
  hdr?: string;
  audio: string;
  subs?: string;
};
/** `audio`: "de:ac3:6 en:dts:6". `mbit` unset: the file does not name the bit rate of its picture. */
const spec = ({ res, codec, mbit, gb = 5, min = 120, src, hdr, audio, subs }: Spec): Version => {
  const tracks = audio.split(" ").map((t) => {
    const [language, name, channels] = t.split(":");
    return { language, codec: name!, channels: Number(channels) };
  });
  const media: MediaInfo = {
    size: gb * 1e9,
    mtime: 1,
    resolution: res,
    videoCodec: codec,
    hdr,
    videoBitRate: mbit && mbit * 1e6,
    duration: min * 60,
    audio: tracks,
    subtitles: subs ? subs.split(" ").map((language) => ({ language, forced: false })) : [],
  };
  return { size: gb * 1e9, media, release: { languages: [], source: src } };
};
const AVC = "H.264";
const HEVC = "H.265";

describe("Alltag: fünfzehn Fälle", () => {
  const cases: [string, Spec, Spec, ReplacementVerdict][] = [
    [
      "720p WEB → 1080p WEB",
      { res: "720p", codec: AVC, mbit: 3, src: "WEB-DL", audio: "de:eac3:6" },
      { res: "1080p", codec: AVC, mbit: 5, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "720p x264 → 1080p x265, weniger Datenrate",
      { res: "720p", codec: AVC, mbit: 4.5, src: "WEB-DL", audio: "de:ac3:6" },
      { res: "1080p", codec: HEVC, mbit: 2.5, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "1080p x264 → 1080p x265, weniger Datenrate",
      { res: "1080p", codec: AVC, mbit: 8, src: "BluRay", audio: "de:ac3:6" },
      { res: "1080p", codec: HEVC, mbit: 4, src: "BluRay", audio: "de:ac3:6" },
      "unsure",
    ],
    [
      "XviD SD → 1080p BluRay",
      { res: "480p", codec: "XviD", mbit: 1.2, src: "DVD", audio: "de:mp3:2" },
      { res: "1080p", codec: AVC, mbit: 9, src: "BluRay", audio: "de:ac3:6 en:dts:6" },
      "better",
    ],
    [
      "DVD in MPEG-2 → 1080p WEB",
      { res: "576p", codec: "MPEG2VIDEO", mbit: 6.5, src: "DVD", audio: "de:ac3:6" },
      { res: "1080p", codec: HEVC, mbit: 3, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "DTS → EAC3 bei mehr Auflösung",
      { res: "720p", codec: AVC, mbit: 5, src: "WEB-DL", audio: "de:dts:6" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "Deutsch kommt dazu",
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "en:eac3:6" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6 en:eac3:6" },
      "better",
    ],
    [
      "Deutsch kommt, Englisch geht",
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "en:eac3:6" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      "unsure",
    ],
    [
      "1080p SDR → 2160p HDR",
      { res: "1080p", codec: AVC, mbit: 10, src: "WEB-DL", audio: "de:eac3:6 en:eac3:6" },
      { res: "2160p", codec: HEVC, mbit: 16, src: "WEB-DL", hdr: "DV", audio: "de:eac3:6 en:eac3:6" },
      "better",
    ],
    [
      "Stereo → 5.1",
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:aac:2" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "1080p Remux → 1080p WEB",
      { res: "1080p", codec: AVC, mbit: 28, src: "Remux", audio: "de:dts:6" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      "notBetter",
    ],
    [
      "HDTV 720p → 1080p WEB",
      { res: "720p", codec: AVC, mbit: 4, src: "HDTV", audio: "de:ac3:2" },
      { res: "1080p", codec: AVC, mbit: 5, src: "WEB-DL", audio: "de:eac3:6" },
      "better",
    ],
    [
      "PAL-DVD (4 % schneller) → BluRay",
      { res: "576p", codec: "XviD", mbit: 1.5, min: 115, src: "DVD", audio: "de:ac3:6" },
      { res: "1080p", codec: AVC, mbit: 9, min: 120, src: "BluRay", audio: "de:ac3:6" },
      "better",
    ],
    [
      "dieselbe Datei noch einmal",
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      { res: "1080p", codec: AVC, mbit: 6, src: "WEB-DL", audio: "de:eac3:6" },
      "notBetter",
    ],
    // 3.6 + 1.5 + 1.5 Mbit/s are 6 GB in two hours; the new one names 3.5 Mbit/s for its picture
    [
      "720p mit zweimal DTS, ohne Angabe der Bild-Datenrate → 1080p WEB",
      { res: "720p", codec: AVC, gb: 6, src: "WEB-DL", audio: "de:dts:6 en:dts:6" },
      { res: "1080p", codec: AVC, mbit: 3.5, src: "WEB-DL", audio: "de:eac3:6 en:eac3:6" },
      "better",
    ],
  ];
  it.each(cases)("%s", (_, old, next, expected) => {
    expect(judgeReplacement(spec(next), spec(old), "de").verdict).toBe(expected);
  });

  it("eine Folge, die wirklich kürzer ist als die anderen, lässt sich verbessern", () => {
    // A 30 minute episode in a season of 50 minute ones: the old and the new one run the same
    const old = spec({ res: "480p", codec: AVC, mbit: 1.5, min: 30, audio: "de:ac3:6" });
    const next = spec({ res: "1080p", codec: AVC, mbit: 5, min: 30, audio: "de:ac3:6" });
    expect(judgeReplacement(next, old, "de", 50 * 60)).toMatchObject({ verdict: "unsure", doubts: ["short"] });
  });

  it("die viel zu kurze neue bleibt beschädigt, wenn sie nicht so lang ist wie die alte", () => {
    const old = spec({ res: "480p", codec: AVC, mbit: 1.5, min: 50, audio: "de:ac3:6" });
    const next = spec({ res: "1080p", codec: AVC, mbit: 5, min: 30, audio: "de:ac3:6" });
    expect(judgeReplacement(next, old, "de", 50 * 60).damaged).toBe("short");
  });

  it("ohne Angabe zur Datenrate des Tons heißt es nicht, das Bild sei schwächer", () => {
    const old = spec({ res: "1080p", codec: AVC, gb: 9, audio: "de:dts:6 en:dts:6" });
    const next = spec({ res: "1080p", codec: AVC, mbit: 3.5, audio: "de:dts:6 en:dts:6" });
    expect(judgeReplacement(next, old, "de").losses).toEqual([]);
  });

  it("mit bekannter Datenrate des Tons zählt nur das Bild", () => {
    const old = spec({ res: "1080p", codec: AVC, gb: 9, audio: "de:dts:6" });
    old.media!.audio[0]!.bitRate = 1_500_000;
    // 10 Mbit/s in all, 8.5 of them the picture
    const next = (mbit: number) => judgeReplacement(spec({ res: "1080p", codec: AVC, mbit, audio: "de:dts:6" }), old, "de");
    expect(next(4).losses).toEqual([{ kind: "bitrate" }]);
    expect(next(6).losses).toEqual([]);
  });
});

describe("Weniger Kanäle und Kinoaufnahmen", () => {
  const old = spec({ res: "720p", codec: AVC, mbit: 4, audio: "de:ac3:6 en:eac3:8" });

  it("weniger Kanäle bei gleichem Tonformat", () => {
    const j = judgeReplacement(spec({ res: "1080p", codec: AVC, mbit: 6, audio: "de:ac3:6 en:eac3:2" }), old, "de");
    expect(j).toMatchObject({ verdict: "unsure", losses: [{ kind: "channels", language: "en" }] });
  });

  it("im Kino abgefilmt", () => {
    const cam = {
      ...spec({ res: "1080p", codec: AVC, mbit: 6, audio: "de:ac3:6 en:eac3:8" }),
      name: "Dune.2021.German.1080p.HDCAM.x264-GRP",
    };
    expect(judgeReplacement(cam, old, "de")).toMatchObject({ verdict: "unsure", losses: [{ kind: "cam" }] });
  });
});

describe("Nur eindeutig besser ersetzt ohne Rückfrage: was offen ist oder wegfällt, verhindert es", () => {
  type Track = MediaInfo["audio"][number];
  const de: Track = { codec: "ac3", channels: 6, language: "de" };
  const en: Track = { codec: "ac3", channels: 6, language: "en" };
  const bluray = { languages: [], source: "BluRay" };
  const file = (media: Partial<MediaInfo>, more: Partial<Version> = {}): Version => ({
    size: 5e9,
    release: bluray,
    ...more,
    media: {
      size: more.size ?? 5e9,
      mtime: 1,
      resolution: "1080p",
      videoCodec: "H.264",
      videoBitRate: 9e6,
      duration: 7200,
      audio: [de, en],
      subtitles: [],
      ...media,
    },
  });
  const old = (media: Partial<MediaInfo> = {}, more: Partial<Version> = {}) =>
    file({ resolution: "720p", videoBitRate: 4e6, ...media }, more);
  const verdict = (next: Version, before: Version, expected?: number) => judgeReplacement(next, before, "de", expected).verdict;

  it("ist im Grundfall besser", () => {
    expect(verdict(file({}), old())).toBe("better");
  });

  it.each([
    ["ein Kommentar fiele weg", file({}), old({ audio: [de, en, { ...en, commentary: true }] })],
    ["Englisch ist neu nur ein Kommentar", file({ audio: [de, { ...en, commentary: true }] }), old()],
    ["Deutsch ist neu nur eine Audiodeskription", file({ audio: [{ ...de, visualImpaired: true }, en] }), old()],
    ["eine Audiodeskription fiele weg", file({}), old({ audio: [de, en, { ...de, visualImpaired: true }] })],
    ["die Kanäle der neuen Spur sind unbekannt", file({ audio: [{ codec: "ac3", language: "de" }, en] }), old()],
    [
      "das Tonformat ist nicht einzuordnen",
      file({ audio: [{ ...de, codec: "wmav2" }, en] }),
      old({ audio: [{ ...de, codec: "truehd" }, en] }),
    ],
    ["niemand weiß, was die unbenannte Spur war", file({ audio: [de] }), old({ audio: [{ ...de, language: "und" }] })],
    ["eine unbenannte Spur neben Deutsch", file({}), old({ audio: [de, { ...en, language: "und" }] })],
    ["die neue nennt keine Laufzeit", file({ duration: undefined }), old()],
    ["die alte ist beschädigt und die neue kürzer", file({ duration: 5400 }), old({}, { broken: true })],
    ["die alte ist beschädigt und die neue viel länger", file({ duration: 10800 }), old({}, { broken: true })],
  ])("%s", (_, next, before) => {
    expect(verdict(next, before)).not.toBe("better");
  });

  it("eine beschädigte Datei durch eine gleich lange zu ersetzen bleibt eindeutig", () => {
    expect(verdict(file({}), old({}, { broken: true }))).toBe("better");
  });

  it("HDR10+ sagt nur der Name: HDR10 ist weniger", () => {
    const before = old({ resolution: "1080p", hdr: "HDR10" }, { release: { ...bluray, hdr: "HDR10+" } });
    expect(judgeReplacement(file({ resolution: "2160p", hdr: "HDR10" }), before, "de").losses).toContainEqual({ kind: "hdr" });
    const both = file({ resolution: "2160p", hdr: "HDR10" }, { release: { ...bluray, hdr: "HDR10+" } });
    expect(verdict(both, before)).toBe("better");
  });

  it.each([
    ["ohne beide Datenraten", undefined, 6.9e9],
    ["gegen eine bekannte alte Datenrate", 8e6, 8e9],
  ])("viel kleinere Dateien sprechen für weniger Bild, %s", (_, videoBitRate, size) => {
    const audio = [de, en];
    const next = file({ videoBitRate: undefined, audio }, { size: 0.7e9 });
    expect(judgeReplacement(next, old({ videoBitRate, audio }, { size }), "de").losses).toContainEqual({ kind: "bitrate" });
  });

  it("eine unbekannte Datenrate allein macht nichts unklar", () => {
    expect(verdict(file({ videoBitRate: undefined }, { size: 8e9 }), old({ videoBitRate: undefined }))).toBe("better");
  });

  it.each([
    "Dune.2021.German.3D.HSBS.1080p.BluRay.x264-GRP",
    "Dune.2021.German.1080p.BluRay.HOU.x264-GRP",
    "Dune.2021.German.MD.1080p.BluRay.x264-GRP",
    "Dune.2021.German.LD.1080p.BluRay.x264-GRP",
    "Dune.2021.German.AC3MD.1080p.BluRay.x264-GRP",
    "Dune.2021.German.Line.Dubbed.1080p.BluRay.x264-GRP",
    "Dune.2021.German.Mic.Dubbed.1080p.BluRay.x264-GRP",
    "Dune.2021.German.DVDSCR.1080p.x264-GRP",
    "Dune.2021.German.SCREENER.1080p.x264-GRP",
  ])("der Name %s sagt, dass sie schlechter ist", (name) => {
    expect(verdict(file({}, { name, titles: ["Dune"] }), old())).not.toBe("better");
  });

  it.each([
    ["Step.Up.3D.2010.German.1080p.BluRay.x264-GRP", "Step Up 3D"],
    ["Step Up 3D (2010).mkv", "Step Up 3D"],
    ["Dune.2021.German.DL.1080p.BluRay.x264-GRP", "Dune"],
  ])("der Titel allein nicht: %s", (name, title) => {
    expect(verdict(file({}, { name, titles: [title] }), old())).toBe("better");
  });
});
