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
  /** The release or file name, to tell a copy filmed in a cinema. */
  name?: string;
  /** Languages of the subtitle files that are with it and would be gone with it (old) or come along (new). */
  sidecars?: string[];
  /** Damaged or unreadable for sure by the file check, though it may still read like a whole one. */
  broken?: boolean;
};

export type Loss =
  | { kind: "audio"; language: string }
  | { kind: "channels" | "codec"; language: string }
  | { kind: "subtitles"; language: string; forced?: boolean }
  | { kind: "resolution" | "hdr" | "shorter" | "bitrate" | "source" | "sound" | "cam" };
/** What leaves it open, beside what could not be read. */
export type Doubt = "short" | "longer" | "noWanted" | "oldUnreadable";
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

const CAM = /^(cam|camrip|hdcam|ts|hdts|telesync|tc|hdtc|telecine)$/i;

const MAYBE_CAM = /cam|ts|tc|telesync|telecine/i;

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
export function isCamRip(name: string, titles: string[] = []): boolean {
  // Said for nearly every name, so that a whole library is checked in no time
  if (!MAYBE_CAM.test(name)) return false;
  const all = wordsOf(name.replace(/\.(mkv|mp4|avi|m4v|ts|m2ts|mov|wmv)$/i, ""));
  const words = without(all, titles);
  // Before the year or the episode it is the title ("Cam (2018)")
  const from = words.findIndex((w) => /^((19|20)\d\d|s\d\d(e\d+)*|\d{3,4}[pi])$/i.test(w));
  // Without such a mark the first word is the title, unless the title is already taken out
  return words.slice(from < 0 ? (words.length < all.length ? 0 : 1) : from + 1).some((w) => CAM.test(w));
}

/** Of the picture. Where only the file's total is known, the sound comes off it: unset where that cannot be told. */
export function videoRate(v: Pick<Version, "media" | "size">): number | undefined {
  const m = v.media;
  if (m?.videoBitRate) return m.videoBitRate;
  if (!m?.duration || m.audio.some((a) => !a.bitRate)) return undefined;
  const rest = (v.size * 8) / m.duration - m.audio.reduce((sum, a) => sum + a.bitRate!, 0);
  return rest > 0 ? rest : undefined;
}

const languagesOf = (media: MediaInfo) => media.audio.map((a) => a.language ?? "und");
/** The best of the tracks in a language. */
const bestOf = (media: MediaInfo, language: string, of: (a: MediaInfo["audio"][number]) => number | undefined) =>
  Math.max(0, ...media.audio.filter((a) => (a.language ?? "und") === language).map((a) => of(a) ?? 0));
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
  else if (a.duration && b.duration && a.duration < b.duration * SHORTER) losses.push({ kind: "shorter" });
  else if (a.duration && b.duration && a.duration > b.duration * LONGER) doubts.push("longer");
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
  compare("hdr", a.hdr ?? "SDR", b.hdr ?? "SDR");

  const [codec, was] = [rankOf("codec", a.videoCodec), rankOf("codec", b.videoCodec)];
  const newer = codec !== undefined && was !== undefined && codec > was;
  const [rate, bitRateBefore] = [videoRate(next), videoRate(old)];
  if (!b.problem && rate && bitRateBefore && rate < bitRateBefore * (newer ? LEAN_NEWER : LEAN)) losses.push({ kind: "bitrate" });

  const [mine, theirs] = [qualityOf(next.release), qualityOf(old.release)];
  const [source, from] = [rankOf("source", mine.source), rankOf("source", theirs.source)];
  if (source !== undefined && from !== undefined && source < from) losses.push({ kind: "source" });
  if (next.name && isCamRip(next.name)) losses.push({ kind: "cam" });

  const [now, before] = [languagesOf(a), languagesOf(b)];
  if (!a.audio.length) losses.push({ kind: "sound" });
  else if (!now.includes(wanted) && !now.includes("und") && !before.includes(wanted)) doubts.push("noWanted");
  if (before.length && !before.includes(wanted) && !before.includes("und") && now.includes(wanted)) gains.push("language");
  for (const language of new Set(before)) {
    if (!now.includes(language)) {
      if (language === "und" || !a.audio.length) continue;
      // A track that names no language may be the one
      if (now.includes("und")) unsure = true;
      else losses.push({ kind: "audio", language });
      continue;
    }
    const [x, y] = [bestOf(a, language, (t) => t.channels), bestOf(b, language, (t) => t.channels)];
    if (x && y && x > y && language === wanted) gains.push("channels");
    else if (x && y && x < y) losses.push({ kind: "channels", language });
    const [c, d] = [bestOf(a, language, audioRank), bestOf(b, language, audioRank)];
    if (c && d && c < d) losses.push({ kind: "codec", language });
  }
  if (before.includes("und") && a.audio.length < b.audio.length) unsure = true;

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
