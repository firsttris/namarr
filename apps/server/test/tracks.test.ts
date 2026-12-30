import { MEDIA_VERSION } from "@namarr/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileCondition } from "../src/components/FileCondition.tsx";
import { type FileActions, LibraryFiles, type TitleFile } from "../src/components/LibraryFileCard.tsx";
import { countsAreTelling } from "../src/lib/library-health.ts";
import { audioFormat, audioText, bitRateText, trackNotes, videoDetails } from "../src/lib/tracks.ts";

describe("Namen der Tonformate", () => {
  it.each([
    ["ac3", undefined, "Dolby Digital"],
    ["eac3", undefined, "Dolby Digital Plus"],
    ["eac3", "Dolby Digital Plus + Dolby Atmos", "Dolby Digital Plus Atmos"],
    ["truehd", undefined, "TrueHD"],
    ["truehd", "Dolby TrueHD + Dolby Atmos", "TrueHD Atmos"],
    ["dts", "DTS", "DTS"],
    ["dts", "DTS-HD MA", "DTS-HD MA"],
    ["dts", "DTS-HD MA + DTS:X", "DTS:X"],
    ["dts", "DTS-HD HRA", "DTS-HD HRA"],
    ["aac", "LC", "AAC"],
    ["flac", undefined, "FLAC"],
    ["opus", undefined, "Opus"],
    ["pcm_s24le", undefined, "PCM"],
    ["cook", undefined, "COOK"],
    ["unknown", undefined, undefined],
  ])("%s %s → %s", (codec, profile, name) => {
    expect(audioFormat({ codec, profile })).toBe(name);
  });

  it("schreibt Bitraten in der Sprache des Betrachters", () => {
    expect(bitRateText(768_000, "de-DE")).toBe("768\u00a0kbit/s");
    expect(bitRateText(58_240_000, "de-DE")).toBe("58,2\u00a0Mbit/s");
  });
});

it("nennt die Bitrate des Bildes, sonst die der ganzen Datei und sagt das dazu", () => {
  const media = { width: 1920, height: 1080, bitDepth: 8, frameRate: 23.976, size: 3_000_000_000, duration: 3000 };
  expect(videoDetails({ ...media, videoBitRate: 6_000_000 }, "en-US")).toEqual(["1920×1080", "8-bit", "23.976\u00a0fps", "6\u00a0Mbit/s"]);
  expect(videoDetails(media, "en-US").at(-1)).toBe("8\u00a0Mbit/s total");
  // A cut off file is smaller than its running time says
  expect(videoDetails({ ...media, problem: "truncated" }, "en-US")).not.toContain("8\u00a0Mbit/s total");
  expect(videoDetails({ hdr: "DV" }, "en-US")).toEqual(["Dolby Vision"]);
});

const card = (media: object | null, language = "de") => {
  const file = { size: 1, media: media && { size: 1, mtime: 1, subtitles: [], audio: [], ...media }, sidecars: [] } as never;
  return renderToStaticMarkup(createElement(FileCondition, { file, language, filtered: {} })).replace(/<[^>]+>/g, " ");
};

describe("Was eine Tonspur sonst noch sagt", () => {
  it.each([
    ["de", "Deutsch"],
    ["de", "German DTS-HD MA 7.1"],
    ["en", "DTS 5.1"],
    ["de", "Surround"],
    ["de", "Deutsch Dolby Digital Plus 5.1 @ 640 kbps"],
    ["fr", "Français Stereo"],
  ])("zeigt keinen Titel, der nichts Neues sagt: %s %s", (language, title) => {
    expect(trackNotes({ codec: "ac3", language, title })).toEqual([]);
  });

  it("zeigt Titel, die mehr sagen", () => {
    for (const title of ["Commentary by Ridley Scott", "Isolated score", "Original 1977 theatrical mix"])
      expect(trackNotes({ codec: "ac3", language: "en", title })).toEqual([title]);
  });

  it("benennt Kommentar und Fassungen für Seh- und Hörgeschädigte, ohne den Titel zu wiederholen", () => {
    expect(trackNotes({ codec: "ac3", commentary: true, title: "Commentary" })).toEqual(["Commentary"]);
    expect(trackNotes({ codec: "ac3", visualImpaired: true, descriptions: true })).toEqual(["Audio description"]);
    expect(trackNotes({ codec: "ac3", hearingImpaired: true })).toEqual(["Hearing impaired"]);
  });
});

describe("Eine Datei auf der Titelseite", () => {
  it("zeigt jede Tonspur für sich, auch zwei derselben Sprache", () => {
    const text = card({
      audio: [
        { codec: "truehd", channels: 8, language: "en" },
        { codec: "ac3", channels: 2, bitRate: 192_000, language: "en" },
      ],
    });
    expect(text).toContain("TrueHD 7.1");
    expect(text).toContain("Dolby Digital 2.0 · 192\u00a0kbit/s");
    expect(text).toContain("No German audio");
  });

  it("versteckt bei vielen Spuren den Rest, die gesuchte Sprache steht vorn", () => {
    const audio = [...Array.from({ length: 11 }, () => ({ codec: "ac3", language: "en" })), { codec: "aac", language: "de" }];
    const text = card({ audio });
    expect(text.match(/Dolby Digital|AAC/g)).toHaveLength(4);
    expect(text).toContain("AAC");
    expect(text).toContain("8 more");
  });

  it("zeigt eine früher gelesene Datei mit dem, was damals gespeichert wurde", () => {
    const text = card({ resolution: "1080p", videoCodec: "H.264", audio: [{ codec: "dts", channels: 6, language: "de" }] });
    expect(text).toContain("DTS 5.1");
    expect(text).not.toContain("Video");
    expect(text).not.toMatch(/undefined|NaN/);
  });

  it("sagt nichts über eine noch nicht untersuchte Datei", () => {
    const text = card(null);
    // The fields are there, with nothing claimed in them
    expect(text).not.toMatch(/None|No German/);
    expect(text.match(/–/g)).toHaveLength(3);
  });
});

it.each([
  [6, "5.1(side)", "5.1"],
  [6, "6.0", "6.0"],
  [7, "7.0", "7.0"],
  [8, "7.1(wide)", "7.1"],
  [2, "stereo", "2.0"],
  [1, "mono", "1.0"],
  [4, "quad(side)", "4.0"],
  [6, "hexagonal", "6.0"],
  [6, undefined, "5.1"],
  [5, "5 channels", "5ch"],
])("benennt %i Kanäle in der Anordnung %s als %s", (channels, channelLayout, name) => {
  expect(audioText({ codec: "flac", channels, channelLayout }, "en-US")).toBe(`FLAC ${name}`);
});

describe("Titel, die mehr sagen als die Spur selbst", () => {
  it.each([
    ["ger", "DE"],
    ["en", "eng"],
  ])("Kürzel der eigenen Sprache zählen nicht: %s %s", (language, title) => {
    expect(trackNotes({ codec: "ac3", language, title })).toEqual([]);
  });

  it("das Kürzel einer anderen Sprache schon", () => {
    expect(trackNotes({ codec: "ac3", language: "en", title: "PL" })).toEqual(["PL"]);
  });

  it("Atmos und DTS:X bleiben, wenn das Profil sie nicht nennt", () => {
    expect(trackNotes({ codec: "truehd", title: "TrueHD Atmos 7.1" })).toEqual(["TrueHD Atmos 7.1"]);
    expect(trackNotes({ codec: "truehd", profile: "Dolby TrueHD + Dolby Atmos", title: "TrueHD Atmos 7.1" })).toEqual([]);
    expect(trackNotes({ codec: "dts", profile: "DTS-HD MA", title: "DTS:X 7.1" })).toEqual(["DTS:X 7.1"]);
    expect(trackNotes({ codec: "dts", profile: "DTS-HD MA + DTS:X", title: "DTS:X 7.1" })).toEqual([]);
  });
});

const forced = [
  { language: "de", forced: true },
  { language: "en", forced: false },
];

it("führt erzwungene Untertitel mit auf", () => {
  expect(card({ audio: [{ codec: "aac" }], subtitles: forced })).toMatch(/English[\s\S]*German \(forced\)/);
});

it("zeigt zu einer unlesbaren Datei keine leere Liste", () => {
  const file = { size: 1, media: { size: 1, mtime: 1, audio: [], subtitles: [], problem: "unreadable" }, sidecars: [] } as never;
  expect(renderToStaticMarkup(createElement(FileCondition, { file, language: "de", filtered: {} }))).not.toContain("<ul");
});

it("bietet „Spuren“ nur an, wo die Seite noch nicht alles zeigt", () => {
  const buttons = (media: object | null) => {
    const file = {
      id: 1,
      path: "/m/a.mkv",
      size: 1,
      media: media && { size: 1, mtime: 1, audio: [], subtitles: [], ...media },
      sidecars: [],
    } as unknown as TitleFile;
    const no = () => {};
    const actions: FileActions = {
      root: "/m",
      all: [file],
      language: "de",
      filtered: {},
      tooShort: {},
      probes: {},
      toggleProbe: no,
      play: no,
      external: no,
      archive: no,
      archiving: false,
      sidecars: () => null,
    };
    return renderToStaticMarkup(createElement(LibraryFiles, { files: [file], label: "A", actions }));
  };
  expect(buttons(null)).toContain("View tracks: a.mkv");
  expect(buttons({})).toContain("View tracks: a.mkv");
  expect(buttons({ version: MEDIA_VERSION })).not.toContain("View tracks: a.mkv");
});

it("lässt die Zahlen am Filter stehen, während nur schon gelesene Dateien neu gelesen werden", () => {
  const titles = [{ fileCount: 2, health: { inspected: 1 } }];
  const state = { available: true, running: true, unread: 0 };
  expect(countsAreTelling(state, titles)).toBe(true);
  expect(countsAreTelling({ ...state, unread: 1 }, titles)).toBe(false);
  expect(countsAreTelling({ ...state, running: false, unread: 1 }, titles)).toBe(true);
  expect(countsAreTelling(state, [{ fileCount: 2, health: { inspected: 0 } }])).toBe(false);
});
