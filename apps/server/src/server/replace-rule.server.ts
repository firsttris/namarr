import { audioRank, type MediaInfo, nameWarnings, parse, type ReplacementJudgement, rankOf, type Version, videoRate } from "@namarr/core";
import { codecNeed, usualVideoRate } from "~/lib/library-savings";

/**
 * Whether a file of a download may take the place of one of the library without asking. Only where every fact is known
 * on both sides and proven equal or better: what is unknown, missing or not compared asks. This is the one place that
 * decides it; the page shows what it says, and replacing decides it again.
 */

/** A new fact needs its proof below and its cases in the table test: neither compiles without. */
export const FACTS = [
  "runtime",
  "resolution",
  "bitrate",
  "hdr",
  "audio",
  "subtitles",
  "edition",
  "threeD",
  "parts",
  "identity",
  "warnings",
  "claims",
] as const;
export type Fact = (typeof FACTS)[number];

export type Proof = {
  next: Version;
  old: Version;
  /** Seconds the old file should run by the metadata. */
  expected?: number;
  /** One of the two names a cut the other does not. */
  otherEdition: boolean;
  /** The film is in parts, and one of them would be replaced. */
  onePart: boolean;
  /** The file is surely of this title and, of a series, of these episodes. */
  sure: boolean;
};

/** A running time this far apart is still the same one. */
const SAME_LENGTH = 0.05;
/** Below this share of the usual bit rate a picture is compressed hard enough to say so. */
export const STARVED = 0.25;

const namesOf = (v: Version) => [v.name ?? []].flat();
const warningsOf = (v: Version) => new Set(namesOf(v).flatMap((n) => nameWarnings(n, v.titles)));

/** The kind of HDR, "SDR" for none; undefined where nobody can tell, also where the name says more than the file. */
function hdrOf(v: Version, isOld: boolean): string | undefined {
  if (!v.media) return undefined;
  const has = v.media.hdr ?? "SDR";
  const said = v.release?.hdr;
  if (!said || said === has || (rankOf("hdr", said) ?? 0) <= (rankOf("hdr", has) ?? 0)) return has;
  // ffprobe reads HDR10+ as HDR10: of the old file the name is believed, what would be lost counts
  return isOld && said === "HDR10+" && has === "HDR10" ? said : undefined;
}

type Track = MediaInfo["audio"][number];

/** What a track is there for: each kind is matched only with its own. */
const roleOf = (t: Track) =>
  t.commentary ? "commentary" : t.visualImpaired || t.descriptions ? "description" : t.hearingImpaired ? "hearing" : "sound";

const known = (t: Track) => Boolean(t.language && t.language !== "und" && t.channels);

/** At least as much of a track: its channels, and its format or a better one. */
function covers(next: Track, old: Track): boolean {
  if (next.channels! < old.channels!) return false;
  if (next.codec === old.codec && next.profile === old.profile) return true;
  const [mine, theirs] = [audioRank(next), audioRank(old)];
  return mine !== undefined && theirs !== undefined && mine >= theirs;
}

/** Every old track has its own counterpart in the new file, of the same language and role. */
function audioKept(next: MediaInfo, old: MediaInfo): boolean {
  if (![...next.audio, ...old.audio].every(known)) return false;
  if (!next.audio.some((t) => roleOf(t) === "sound")) return false;
  const free = [...next.audio];
  // The best first, so that a good track is not spent on a poor one
  return [...old.audio]
    .sort((a, b) => b.channels! - a.channels! || (audioRank(b) ?? 0) - (audioRank(a) ?? 0))
    .every((track) => {
      const fits = free.filter((t) => t.language === track.language && roleOf(t) === roleOf(track) && covers(t, track));
      if (!fits.length) return false;
      const least = fits.sort((a, b) => a.channels! - b.channels! || (audioRank(a) ?? 0) - (audioRank(b) ?? 0))[0]!;
      free.splice(free.indexOf(least), 1);
      return true;
    });
}

const subtitlesOf = (v: Version) => [
  ...(v.media?.subtitles ?? []).map((s) => `${s.language ?? "und"} ${s.forced}`),
  ...(v.sidecars ?? []).map((language) => `${language} false`),
];

const PROVEN: Record<Fact, (p: Proof) => boolean> = {
  runtime: ({ next, old, expected }) => {
    const damaged = old.broken || Boolean(old.media?.problem);
    // A damaged file says nothing reliable about how long it should run
    const should = damaged ? expected : old.media?.duration;
    const is = next.media?.duration;
    return Boolean(is && should && Math.abs(is - should) <= should * SAME_LENGTH);
  },
  resolution: ({ next, old }) => {
    const [mine, theirs] = [rankOf("resolution", next.media?.resolution), rankOf("resolution", old.media?.resolution)];
    return mine !== undefined && theirs !== undefined && mine >= theirs;
  },
  bitrate: ({ next, old }) => {
    // What the rate would be as H.265, so that codecs compare
    const worth = (v: Version) => {
      const rate = videoRate(v);
      const need = codecNeed(v.media?.videoCodec);
      return rate && need ? rate / need : undefined;
    };
    const usual = usualVideoRate(next.media?.resolution, next.media?.videoCodec);
    const [mine, theirs] = [worth(next), worth(old)];
    return Boolean(usual && mine && theirs && videoRate(next)! >= usual * STARVED && mine >= theirs);
  },
  hdr: ({ next, old }) => {
    const [mine, theirs] = [hdrOf(next, false), hdrOf(old, true)];
    if (!mine || !theirs) return false;
    return mine === theirs || theirs === "SDR" || (rankOf("hdr", mine) ?? 0) > (rankOf("hdr", theirs) ?? Infinity);
  },
  audio: ({ next, old }) => Boolean(next.media && old.media && audioKept(next.media, old.media)),
  subtitles: ({ next, old }) => {
    if (!next.media || !old.media) return false;
    const have = new Set(subtitlesOf(next));
    return subtitlesOf(old).every((s) => !s.startsWith("und ") && have.has(s));
  },
  edition: ({ otherEdition }) => !otherEdition,
  threeD: ({ next, old }) => warningsOf(next).has("threeD") === warningsOf(old).has("threeD"),
  parts: ({ onePart }) => !onePart,
  identity: ({ sure }) => sure,
  warnings: ({ next, old }) => {
    const had = warningsOf(old);
    return [...warningsOf(next)].every((w) => w === "threeD" || had.has(w));
  },
  // A file that holds less than its name says is not what it was taken for
  claims: ({ next }) => {
    const media = next.media;
    if (!media) return false;
    return namesOf(next).every((name) => {
      const said = parse(name).release;
      const [claimed, has] = [rankOf("resolution", said.resolution), rankOf("resolution", media.resolution)];
      if (claimed !== undefined && (has === undefined || has < claimed)) return false;
      return said.languages.every((l) => media.audio.some((t) => roleOf(t) === "sound" && t.language === l));
    });
  },
};

export const unproven = (proof: Proof): Fact[] => FACTS.filter((fact) => !PROVEN[fact](proof));

export const mayReplaceUnasked = (proof: Proof) => unproven(proof).length === 0;

/** The whole answer for one file: better, nothing lost or open, every fact proven, and nothing to say beside them. */
export const isFree = (c: { judgement: ReplacementJudgement | "new"; asks: Fact[]; deleted?: boolean; label?: string }) =>
  c.judgement !== "new" &&
  c.judgement.verdict === "better" &&
  !c.judgement.losses.length &&
  !c.judgement.doubts?.length &&
  !c.asks.length &&
  !c.deleted &&
  !c.label;
