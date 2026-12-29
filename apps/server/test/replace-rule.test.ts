import type { MediaInfo, Version } from "@namarr/core";
import { describe, expect, it } from "vitest";
import { FACTS, type Fact, mayReplaceUnasked, type Proof, unproven } from "../src/server/replace-rule.server.ts";

type Track = MediaInfo["audio"][number];
const de: Track = { codec: "ac3", channels: 6, language: "de" };
const en: Track = { codec: "ac3", channels: 6, language: "en" };
const commentary: Track = { ...en, channels: 2, commentary: true };

const file = (media: Partial<MediaInfo> = {}, more: Partial<Version> = {}): Version => ({
  size: 8e9,
  release: { languages: [], source: "BluRay" },
  name: "Dune.mkv",
  titles: ["Dune"],
  sidecars: [],
  ...more,
  media: {
    size: 8e9,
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
const older = (media: Partial<MediaInfo> = {}, more: Partial<Version> = {}) =>
  file({ resolution: "720p", videoBitRate: 4e6, ...media }, more);

/** One proof in which every fact holds; each case changes what one fact is about. */
const base = (): Proof => ({ next: file(), old: older(), otherEdition: false, onePart: false, sure: true });
const proof = (change: Partial<Proof>): Proof => ({ ...base(), ...change });

type Standing = "lost" | "unknown" | "equal" | "better";
/** A fact without an entry here does not compile: none can be forgotten. */
const CASES: Record<Fact, Record<Standing, Partial<Proof>>> = {
  runtime: {
    lost: { next: file({ duration: 6000 }) },
    unknown: { next: file({ duration: undefined }) },
    equal: { next: file({ duration: 7200 }) },
    better: { next: file({ duration: 7300 }) },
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
  // Over a PQ picture (HDR10, DV) there may lie HDR10+, which ffprobe does not see
  hdr: {
    lost: { old: older({ hdr: "HDR10" }) },
    unknown: { old: older({ hdr: "HDR10" }), next: file({ hdr: "HDR10" }) },
    equal: { old: older({ hdr: "HLG" }), next: file({ hdr: "HLG" }) },
    better: { next: file({ hdr: "HDR10" }) },
  },
  audio: {
    lost: { next: file({ audio: [de] }) },
    unknown: { next: file({ audio: [de, { codec: "ac3", language: "en" }] }) },
    equal: { old: older({ audio: [de, en, commentary] }), next: file({ audio: [de, en, commentary] }) },
    better: { next: file({ audio: [{ ...de, codec: "truehd", channels: 8 }, en] }) },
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

  it("nimmt eine genannte Rate, wie sie ist", () => {
    expect(asks(file({ videoBitRate: 9e6 }, { size: 1e9 }), older())).toBe(false);
  });

  it("fragt, wenn selbst das Mindeste stark komprimiert wäre, und ohne Laufzeit", () => {
    expect(asks(silent({}, 2.5e9), older({ videoBitRate: 1e6 }))).toBe(true);
    expect(asks(silent({ duration: undefined }), older())).toBe(true);
  });
});

describe("HDR10+ sieht ffprobe nicht", () => {
  const asks = (old: Version, next: Version) => unproven(proof({ old, next })).includes("hdr");

  it("fragt nur, wo die alte Datei PQ hat", () => {
    expect(asks(older(), file({ hdr: "HDR10" }))).toBe(false);
    expect(asks(older({ hdr: "HLG" }), file({ hdr: "HLG" }))).toBe(false);
    expect(asks(older({ hdr: "HDR10" }), file({ hdr: "HDR10" }))).toBe(true);
    expect(asks(older({ hdr: "DV" }), file({ hdr: "DV" }))).toBe(true);
  });

  it("zählt ein HDR10+ im Namen der neuen nicht gegen sie, wo nichts verloren gehen kann", () => {
    const next = file({ hdr: "HDR10" }, { release: { languages: [], hdr: "HDR10+" } });
    expect(asks(older(), next)).toBe(false);
  });
});
