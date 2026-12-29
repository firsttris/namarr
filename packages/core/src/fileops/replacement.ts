import type { MediaInfo } from "../scanner/inspect.ts";
import type { ReleaseInfo } from "../types.ts";
import { audioRank, qualityOf, rankOf } from "./quality.ts";

/** Whether a new file is really better than the one it would replace. Pure: what was read is passed in. */

export type Version = {
  size: number;
  /** As ffprobe read it; unset: nobody could tell. */
  media?: MediaInfo;
  /** What its name says; only the source is taken from there. */
  release?: ReleaseInfo;
  /** The release and file names, to tell a copy filmed in a cinema and what else makes it less than it looks. */
  name?: string | string[];
  /** What the library knows the film or series by: their words are no tags in `name`. */
  titles?: string[];
  /** Languages of the subtitle files that are with it and would be gone with it (old) or come along (new). */
  sidecars?: string[];
  /** Damaged or unreadable for sure by the file check, though it may still read like a whole one. */
  broken?: boolean;
};

export type Loss =
  | { kind: "audio"; language: string }
  | { kind: "channels" | "codec"; language: string }
  | { kind: "subtitles"; language: string; forced?: boolean }
  /** A commentary or audio description, which is no dub of its language. */
  | { kind: "commentary" | "description"; language: string }
  | { kind: "resolution" | "hdr" | "shorter" | "bitrate" | "source" | "sound" | "cam" | "threeD" | "dubbed" | "screener" | "altered" };
/** What leaves it open, beside what could not be read. */
export type Doubt = "short" | "longer" | "noWanted" | "oldUnreadable" | "noRuntime";
export type Gain = "resolution" | "language" | "hdr" | "channels" | "repaired";
export type ReplacementVerdict = "better" | "unsure" | "notBetter" | "unknown";

export type ReplacementJudgement = {
  verdict: ReplacementVerdict;
  gains: Gain[];
  losses: Loss[];
  /** The new file itself is unfit. */
  damaged?: "unreadable" | "truncated" | "short";
  /** Something could not be compared, e.g. a track that names no language. */
  unsure: boolean;
  doubts?: Doubt[];
};

/** Below this share of the running time it is no other cut, but a part or another video; a little less is one. */
const SHORT = 0.7;
const SHORTER = 0.95;
const LONGER = 1.05;
/** Of the old video bit rate: below it the picture is likely worse; a newer codec needs far less. */
const LEAN = 0.6;
const LEAN_NEWER = 0.3;

const CAM = /^(cam|camrip|hdcam|hqcam|ts|hdts|tsrip|hdtsrip|pdvdrip|telesync|tc|hdtc|telecine)$/i;

const MAYBE_CAM = /cam|ts|tc|telesync|telecine|pdvd/i;

const wordsOf = (name: string) => name.split(/[. _()[\]-]+/).filter(Boolean);
/** As two names of one title compare: case, accents and punctuation aside. */
const plain = (word: string) =>
  word
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Takes the first run of the words of each title out of `words`. */
function without(words: string[], titles: string[]): string[] {
  let left = words;
  for (const title of titles) {
    const parts = wordsOf(title).map(plain).filter(Boolean);
    if (!parts.length) continue;
    const at = left.findIndex((_, i) => parts.every((part, j) => plain(left[i + j] ?? "") === part));
    if (at >= 0) left = [...left.slice(0, at), ...left.slice(at + parts.length)];
  }
  return left;
}

/**
 * Filmed in a cinema or copied from a reel, as the name says it behind the title. `titles`: what the library knows the
 * film, or the series and its episode, by; their words are no tags, wherever they stand.
 */
/** The words of a name that are tags, not part of the title. */
function tagsOf(name: string, titles: string[]): string[] {
  const all = wordsOf(name.replace(/\.(mkv|mp4|avi|m4v|ts|m2ts|mov|wmv)$/i, ""));
  const words = without(all, titles);
  // Before the year or the episode it is the title ("Cam (2018)")
  const from = words.findIndex((w) => /^((19|20)\d\d|s\d\d(e\d+)*|\d{3,4}[pi])$/i.test(w));
  // Without such a mark the first word is the title, unless the title is already taken out
  return words.slice(from < 0 ? (words.length < all.length ? 0 : 1) : from + 1);
}

/**
 * Filmed in a cinema or copied from a reel, as the name says it behind the title. `titles`: what the library knows the
 * film, or the series and its episode, by; their words are no tags, wherever they stand.
 */
export function isCamRip(name: string, titles: string[] = []): boolean {
  // Said for nearly every name, so that a whole library is checked in no time
  if (!MAYBE_CAM.test(name)) return false;
  return tagsOf(name, titles).some((w) => CAM.test(w));
}

/** What else a name can say that makes a file less than its numbers: two pictures in one, other sound, an early copy. */
const FLAWS = {
  threeD: /^(3d|hsbs|sbs|hou|htab)$/i,
  dubbed: /^(md|ld|ac3md|ac3ld|linedubbed|micdubbed|mic|line)$/i,
  screener: /^(dvdscr|bdscr|screener|scr|r5|workprint|sample)$/i,
  /** Not what the disc or the stream had: burnt-in subtitles, a picture blown up. */
  altered: /^(hc|korsub|hardsub|hardcoded|upscaled|upscale)$/i,
};
type Flaw = keyof typeof FLAWS;

function flawsOf(name: string, titles: string[] = []): Flaw[] {
  const tags = tagsOf(name, titles);
  // "Line.Dubbed" and "Mic.Dubbed" are two words
  const words = tags.map((w, i) => (/^(line|mic)$/i.test(w) && /^dubbed$/i.test(tags[i + 1] ?? "") ? `${w}Dubbed` : w));
  return (Object.keys(FLAWS) as Flaw[]).filter((flaw) => words.some((w) => FLAWS[flaw].test(w)));
}

/** What a name warns of behind the title: filmed in a cinema, two pictures in one, poorer sound, an early copy. */
export const nameWarnings = (name: string, titles: string[] = []): ("cam" | Flaw)[] => [
  ...(isCamRip(name, titles) ? (["cam"] as const) : []),
  ...flawsOf(name, titles),
];

/** Of the picture. Where only the file's total is known, the sound comes off it: unset where that cannot be told. */
export function videoRate(v: Pick<Version, "media" | "size">): number | undefined {
  const m = v.media;
  if (m?.videoBitRate) return m.videoBitRate;
  if (!m?.duration || m.audio.some((a) => !a.bitRate)) return undefined;
  const rest = (v.size * 8) / m.duration - m.audio.reduce((sum, a) => sum + a.bitRate!, 0);
  return rest > 0 ? rest : undefined;
}

type Track = MediaInfo["audio"][number];

/** A commentary and an audio description are no dub: they neither stand for a language nor get lost unnoticed. */
export const specialOf = (t: Track): "commentary" | "description" | undefined => {
  // The flag is often missing where the title of the track says it
  if (t.commentary || /comment|kommentar/i.test(t.title ?? "")) return "commentary";
  const title = t.title ?? "";
  return t.visualImpaired || t.descriptions || DESCRIBES.test(title) || /\bAD\b/.test(title) ? "description" : undefined;
};
const DESCRIBES = /audio[ -]?descri|audiodeskription|descriptive|hörfilm|sehbehindert/i;
const dubsOf = (media: MediaInfo) => media.audio.filter((t) => !specialOf(t));
const languagesOf = (media: MediaInfo) => dubsOf(media).map((a) => a.language ?? "und");
const tracksIn = (media: MediaInfo, language: string) => dubsOf(media).filter((a) => (a.language ?? "und") === language);
/** The best of the tracks in a language; undefined: none of them tells. */
const bestOf = (media: MediaInfo, language: string, of: (a: Track) => number | undefined) => {
  const told = tracksIn(media, language).flatMap((a) => of(a) ?? []);
  return told.length ? Math.max(...told) : undefined;
};
/** Bit/s of the whole file, which the picture cannot exceed. */
const totalRate = (v: Version) => (v.media?.duration ? (v.size * 8) / v.media.duration : undefined);
const subtitlesOf = (v: Version) => [
  ...(v.media?.subtitles ?? []).map((s) => ({ language: s.language ?? "und", forced: s.forced })),
  ...(v.sidecars ?? []).map((language) => ({ language, forced: false })),
];

/** `expected`: seconds the file should run, where that is known. */
export function judgeReplacement(next: Version, old: Version, wanted: string, expected?: number): ReplacementJudgement {
  const none: ReplacementJudgement = { verdict: "unknown", gains: [], losses: [], unsure: true };
  const a = next.media;
  const b = old.media;
  if (!a) return none;
  const runs = expected ?? (b && !b.problem ? b.duration : undefined);
  const tooShort = Boolean(a.duration && runs && a.duration < runs * SHORT);
  // About as long as the old one, which plays: not damaged, but what a short episode looks like
  const alike = Boolean(a.duration && b?.duration && !b.problem && a.duration >= b.duration * SHORTER && a.duration <= b.duration * LONGER);
  const damaged = a.problem ?? (tooShort && !alike ? ("short" as const) : undefined);
  if (damaged) return { verdict: "notBetter", gains: [], losses: [], damaged, unsure: false };
  if (!b) return none;

  const gains: Gain[] = [];
  const losses: Loss[] = [];
  const doubts: Doubt[] = [];
  let unsure = false;
  const short = !alike && Boolean(expected && b.duration && b.duration < expected * SHORT);
  if (old.broken || b.problem || short) gains.push("repaired");
  // How long it should be: as long as the old one, which also a damaged file mostly still tells. Where that one is too
  // short itself or cannot be read, what is expected of it
  const long = short ? expected : b.problem === "unreadable" ? undefined : (b.duration ?? expected);
  if (a.duration && long && a.duration < long * SHORTER) losses.push({ kind: "shorter" });
  else if (a.duration && long && a.duration > long * LONGER) doubts.push("longer");
  // Neither a part nor another cut can be ruled out
  if (!a.duration) doubts.push("noRuntime");
  // What it held cannot be told, so neither what would be lost
  if (b.problem === "unreadable") doubts.push("oldUnreadable");
  if (tooShort) doubts.push("short");

  const compare = (kind: "resolution" | "hdr", x: string | undefined, y: string | undefined) => {
    const [rx, ry] = [rankOf(kind, x), rankOf(kind, y)];
    if (rx === undefined || ry === undefined) unsure ||= rx !== ry && !b.problem;
    else if (rx > ry) gains.push(kind);
    else if (rx < ry) losses.push({ kind });
  };
  compare("resolution", a.resolution, b.resolution);
  // ffprobe reads HDR10+ as HDR10, only the name tells: it is believed for the old file, and for the new one only
  // as far as it keeps up with it
  const plus = (v: Version) => v.media?.hdr === "HDR10" && v.release?.hdr === "HDR10+";
  const was10 = plus(old);
  compare("hdr", was10 && plus(next) ? "HDR10+" : (a.hdr ?? "SDR"), was10 ? "HDR10+" : (b.hdr ?? "SDR"));

  const [codec, was] = [rankOf("codec", a.videoCodec), rankOf("codec", b.videoCodec)];
  const newer = codec !== undefined && was !== undefined && codec > was;
  // Where the new file does not tell the rate of its picture, its whole size still can speak against it
  const own = videoRate(next);
  const [rate, bitRateBefore] = own !== undefined ? [own, videoRate(old)] : [totalRate(next), videoRate(old) ?? totalRate(old)];
  if (!b.problem && rate && bitRateBefore && rate < bitRateBefore * (newer ? LEAN_NEWER : LEAN)) losses.push({ kind: "bitrate" });

  const [mine, theirs] = [qualityOf(next.release), qualityOf(old.release)];
  const [source, from] = [rankOf("source", mine.source), rankOf("source", theirs.source)];
  if (source !== undefined && from !== undefined && source < from) losses.push({ kind: "source" });
  const namesOf = (v: Version) => [v.name ?? []].flat();
  if (namesOf(next).some((n) => isCamRip(n, next.titles))) losses.push({ kind: "cam" });
  const had = new Set(namesOf(old).flatMap((n) => flawsOf(n, old.titles)));
  for (const kind of new Set(namesOf(next).flatMap((n) => flawsOf(n, next.titles)))) if (!had.has(kind)) losses.push({ kind });

  const [now, before] = [languagesOf(a), languagesOf(b)];
  if (!dubsOf(a).length) losses.push({ kind: "sound" });
  else if (!now.includes(wanted) && !now.includes("und") && !before.includes(wanted)) doubts.push("noWanted");
  if (before.length && !before.includes(wanted) && !before.includes("und") && now.includes(wanted)) gains.push("language");
  for (const language of new Set(before)) {
    if (!now.includes(language)) {
      // What an unnamed track was, nobody knows, so neither whether it is still there
      if (language === "und") unsure = true;
      if (language === "und" || !dubsOf(a).length) continue;
      // A track that names no language may be the one
      if (now.includes("und")) unsure = true;
      else losses.push({ kind: "audio", language });
      continue;
    }
    const [x, y] = [bestOf(a, language, (t) => t.channels), bestOf(b, language, (t) => t.channels)];
    // One side does not tell: fewer channels or a weaker sound cannot be ruled out
    if ((x === undefined) !== (y === undefined)) unsure = true;
    if (x !== undefined && y !== undefined && x > y && language === wanted) gains.push("channels");
    else if (x !== undefined && y !== undefined && x < y) losses.push({ kind: "channels", language });
    const [c, d] = [bestOf(a, language, audioRank), bestOf(b, language, audioRank)];
    const codecs = (media: MediaInfo) =>
      tracksIn(media, language)
        .map((t) => t.codec)
        .sort()
        .join();
    if (c !== undefined && d !== undefined && c < d) losses.push({ kind: "codec", language });
    else if ((c === undefined || d === undefined) && codecs(a) !== codecs(b)) unsure = true;
  }
  if (before.includes("und") && dubsOf(a).length < dubsOf(b).length) unsure = true;
  const specials = (media: MediaInfo) =>
    new Map(
      media.audio.flatMap((t) => {
        const kind = specialOf(t);
        const language = t.language ?? "und";
        return kind ? [[`${kind} ${language}`, { kind, language }] as const] : [];
      }),
    );
  const kept = specials(a);
  for (const [key, loss] of specials(b)) if (!kept.has(key)) losses.push(loss);

  const have = subtitlesOf(next);
  const lost = new Map(subtitlesOf(old).map((s) => [`${s.language}${s.forced}`, s]));
  for (const { language, forced } of lost.values()) {
    if (have.some((s) => s.language === language && s.forced === forced)) continue;
    if (language === "und" || have.some((s) => s.language === "und" && s.forced === forced)) unsure = true;
    else losses.push({ kind: "subtitles", language, ...(forced ? { forced } : {}) });
  }

  // Only a name says it, or a newer codec: that is no proof that it looks better
  const promised = (source ?? Number.NaN) > (from ?? Number.NaN) || newer;
  unsure ||= doubts.length > 0;

  const verdict: ReplacementVerdict = gains.length
    ? losses.length || unsure
      ? "unsure"
      : "better"
    : promised && !losses.length
      ? "unsure"
      : "notBetter";
  return { verdict, gains, losses, unsure, ...(doubts.length ? { doubts } : {}) };
}

/** What a file holds, for putting a release next to it. */
export type Present = {
  resolution?: string;
  source?: string;
  videoCodec?: string;
  /** Of the audio; unset: unknown. */
  languages?: string[];
  size: number;
};

export type Property = {
  key: "resolution" | "language" | "source" | "codec" | "size";
  /** `larger`/`smaller`: a size says nothing about better or worse. */
  result: "better" | "worse" | "same" | "unknown" | "larger" | "smaller";
};

/** A release name is a promise: what it says, next to what the present file has. */
export function judgeRelease(
  release: Pick<ReleaseInfo, "resolution" | "source" | "videoCodec" | "languages">,
  size: number | null,
  present: Present,
  wanted: string,
): Property[] {
  const by = (kind: "resolution" | "source" | "codec", x: string | undefined, y: string | undefined): Property["result"] => {
    const [a, b] = [rankOf(kind, x), rankOf(kind, y)];
    return a === undefined || b === undefined ? "unknown" : a > b ? "better" : a < b ? "worse" : "same";
  };
  const language = (): Property["result"] => {
    const have = present.languages;
    if (!release.languages.length || !have?.length) return "unknown";
    const lost = have.some((l) => l !== "und" && !release.languages.includes(l));
    const gained = !have.includes(wanted) && !have.includes("und") && release.languages.includes(wanted);
    if (gained) return lost ? "unknown" : "better";
    return lost ? "worse" : "same";
  };
  return [
    { key: "resolution", result: by("resolution", release.resolution, present.resolution) },
    { key: "language", result: language() },
    { key: "source", result: by("source", release.source, present.source) },
    { key: "codec", result: by("codec", release.videoCodec, present.videoCodec) },
    {
      key: "size",
      result: size === null || !present.size || size === present.size ? "unknown" : size > present.size ? "larger" : "smaller",
    },
  ];
}
