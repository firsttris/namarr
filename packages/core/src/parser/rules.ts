import type { Parsed } from "../types.ts";

/** A span of the name a rule consumed. The title ends where the first span starts. */
export type Hit = { rule: string; start: number; end: number; boundsTitle: boolean };

/** A token that is only a release token in release context (English, Extended, Web, Real). */
export type Pending = { rule: string; start: number; end: number; commit: () => void };

export type ParseContext = {
  /** File name without extension and without a leading `[Group]`. */
  name: string;
  out: Parsed;
  hits: Hit[];
  pending: Pending[];
  /** Confidence of the episode numbering, set by the rule that found it. */
  episodeConfidence: number;
  /** A leading `[Group]` tag was found (typical for anime releases). */
  bracketGroup: boolean;
  /** A number like a year that lies in the future ("Blade Runner 2049"): part of the title, but no episode. */
  futureYear?: boolean;
  /** What made it an extra: `suffix` is certain, a `word` can belong to the title of the folder. */
  extraBy?: "suffix" | "word";
  /** The season stands alone ("Folge 5 - Staffel 3"), not together with the episode: a season folder knows better. */
  looseSeason?: boolean;
};

export type ParserRule = { name: string; apply(ctx: ParseContext): void };

// Token boundaries: separators, brackets or start/end, never inside a word or number.
const L = "(?<![a-z0-9])";
const R = "(?![a-z0-9])";
const SEP = "[ ._-]";

const compiled = new Map<string, RegExp>();
/** Compiled once; `scan` starts each one from the front. The bodies are fixed, so the map stays small. */
function re(body: string): RegExp {
  let pattern = compiled.get(body);
  if (!pattern) {
    pattern = new RegExp(`${L}(?:${body})${R}`, "gi");
    compiled.set(body, pattern);
  }
  return pattern;
}

function overlaps(ctx: ParseContext, start: number, end: number): boolean {
  const hitsSpan = (h: { start: number; end: number }) => start < h.end && end > h.start;
  return ctx.hits.some(hitsSpan) || ctx.pending.some(hitsSpan);
}

/** Nothing or only an article: "Uncut", "The English". What follows has to be the title. */
const isNoTitle = (text: string) => /^(?:the|a|an|der|die|das)?$/i.test(text.replace(/[^\p{L}\p{N}]+/gu, ""));

function hit(ctx: ParseContext, rule: string, m: RegExpExecArray, boundsTitle = true): void {
  ctx.hits.push({ rule, start: m.index, end: m.index + m[0].length, boundsTitle });
}

/** Runs `pattern` over the name and calls `onMatch` for every match not already consumed. */
function scan(ctx: ParseContext, pattern: RegExp, onMatch: (m: RegExpExecArray) => unknown): void {
  pattern.lastIndex = 0;
  for (let m = pattern.exec(ctx.name); m; m = pattern.exec(ctx.name)) {
    if (overlaps(ctx, m.index, m.index + m[0].length)) continue;
    if (onMatch(m) === false) break;
  }
}

/** Defers a match until {@link resolvePending} decides whether it sits in release context. */
function weak(ctx: ParseContext, rule: string, m: RegExpExecArray, commit: () => void): void {
  ctx.pending.push({ rule, start: m.index, end: m.index + m[0].length, commit });
}

/** Tokens that are hardly ever the last word of a title. Not "English" or "French" ("Johnny English"). */
const BEFORE_YEAR = /^(?:dl|dual[ ._-]?audio|german|deutsch|uncut|unrated|extended.*|theatrical.+|directors?'?s?.?cut)$/i;

/**
 * The tokens between title and year: "8.Mile.German.DL.2002.1080p", "The.Last.Stand.UNCUT.2013". A
 * "German" before the year is the title when the language follows: "The.Good.German.2006.German.DL".
 */
function beforeYear(ctx: ParseContext, pending: Pending[]): Pending[] {
  const year = ctx.hits.find((h) => h.rule === "year");
  if (!year) return [];
  const text = (p: Pending) => ctx.name.slice(p.start, p.end);
  const isGerman = (p: Pending) => /^(?:german|deutsch)$/i.test(text(p));
  const found: Pending[] = [];
  let start = year.start;
  for (const p of [...pending].reverse()) {
    if (p.start >= start) continue;
    if (!/^[ ._([-]*$/.test(ctx.name.slice(p.end, start))) break;
    // "French.DL": in front of DL any language is one.
    const ofDual = p.rule === "language" && found[0] !== undefined && /^d(?:l|ual)/i.test(text(found[0]));
    if (!ofDual && !BEFORE_YEAR.test(text(p))) break;
    if (isGerman(p) && pending.some((q) => q.start > year.start && isGerman(q))) break;
    found.unshift(p);
    start = p.start;
  }
  // Something has to be left as the title: "Uncut.2011", "The.German.2005".
  return isNoTitle(ctx.name.slice(0, start)) ? [] : found;
}

/**
 * Accepts a pending token when a strong release token precedes it, or when the next
 * token is itself a release token (not a year): "German.DL.1080p" but not "The.English.Patient.1996".
 * In front of the year only what {@link beforeYear} is sure of.
 */
export function resolvePending(ctx: ParseContext): void {
  const pending = [...ctx.pending].sort((a, b) => a.start - b.start);
  const accepted = new Set<Pending>(beforeYear(ctx, pending));
  const firstStrong = Math.min(...ctx.hits.filter((h) => h.boundsTitle).map((h) => h.start));
  // "(2019) The Making Of": with the year in front, what follows is the title and no extra.
  const titleInFront = !isNoTitle(ctx.name.slice(0, firstStrong));
  for (const p of pending) if (firstStrong < p.start && (p.rule !== "extra" || titleInFront)) accepted.add(p);
  for (const p of [...pending].reverse()) {
    if (accepted.has(p) || p.rule === "extra") continue;
    // "The.English.S01E01", "Opus.1080p": without the word nothing would be left as the title.
    if (isNoTitle(ctx.name.slice(0, p.start))) continue;
    const next = p.end + (/^[ ._-]*/.exec(ctx.name.slice(p.end))?.[0].length ?? 0);
    const followed =
      ctx.hits.some((h) => h.boundsTitle && h.rule !== "year" && h.start === next) ||
      pending.some((q) => accepted.has(q) && q.start === next);
    if (followed) accepted.add(p);
  }
  for (const p of pending) {
    if (!accepted.has(p)) continue;
    p.commit();
    ctx.hits.push({ rule: p.rule, start: p.start, end: p.end, boundsTitle: true });
  }
  ctx.pending = [];
}

/** First match wins: a table of `[pattern, value]` pairs, earlier entries take priority. */
function table(
  name: string,
  field: (ctx: ParseContext, value: string) => void,
  entries: [string, string, "weak"?][],
  allWeak = false,
): ParserRule {
  return {
    name,
    apply(ctx) {
      let found = false;
      const set = (value: string) => {
        if (!found) field(ctx, value);
        found = true;
      };
      for (const [body, value, strength] of entries) {
        scan(ctx, re(body), (m) => {
          if (allWeak || strength === "weak") weak(ctx, name, m, () => set(value));
          else {
            hit(ctx, name, m);
            set(value);
          }
        });
      }
    },
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** More episodes than this in one file are rare: "S01E05-10 Tage" is more likely a title. */
const WIDE_RANGE = 4;

/**
 * The episodes of `S01E01-02`, `E01+E02`, `1x01-02`: `rest` are the numbers after the first, `dashed`
 * makes them a range. A number that cannot be the end of the range ("S01E05-100.Dinge") is not one.
 * `marked`: the numbers carry an `E` of their own, so a long range is meant.
 */
export function episodeSpan(first: number, rest: number[], dashed: boolean, marked: boolean): { episodes: number[]; sure: boolean } {
  const last = rest.at(-1);
  if (last === undefined || last <= first) return { episodes: [first], sure: true };
  if (!dashed) return { episodes: [...new Set([first, ...rest])], sure: true };
  if (last - first > 50) return { episodes: [first], sure: marked === false };
  return { episodes: range(first, last), sure: marked || last - first <= WIDE_RANGE };
}

/** A doubtful span stays below what the matcher takes for a sure structure. */
export const DOUBTFUL = 0.7;

function setEpisode(ctx: ParseContext, season: number | undefined, episodes: number[], confidence: number) {
  if (season !== undefined) ctx.out.season = season;
  ctx.out.episodes = episodes;
  ctx.episodeConfidence = Math.max(ctx.episodeConfidence, confidence);
}

const hasEpisode = (ctx: ParseContext) => ctx.out.episodes.length > 0 || ctx.out.absolute !== undefined || ctx.out.date !== undefined;

export const sampleRule: ParserRule = {
  name: "sample",
  apply(ctx) {
    scan(ctx, re("sample"), (m) => {
      ctx.out.sample = true;
      hit(ctx, "sample", m);
    });
  },
};

/** `(2010)`, `(2010) [1080p] {edition-…}`: the name of a film is complete here. */
const COMPLETE = /[([](?:19|20)\d{2}[)\]](?:\s*[[{(][^\])}]*[\])}])*\s*$/;
/** `S01E06`, `1x06`, or the number alone: `06`, `Folge 6`. */
const ENDS_IN_EPISODE = /(?:(?<![a-z0-9])(?:s\d{1,4}[ ._-]?ep?\d{1,4}|\d{1,2}x\d{2,3})|^(?:(?:folge|episode|ep?)[ ._-]?)?\d{1,3})$/i;

/**
 * Trailers and other extras; they are skipped, so only what can be nothing else. `Movie (2010)-short` as Plex
 * and Jellyfin name them, but not "The-Big-Short", "x264-SCENE" or the episode "06 - Das Blind-Interview". The
 * words themselves only behind the year or a release token: "The.Making.Of.2019" is a title.
 */
export const extraRule: ParserRule = {
  name: "extra",
  apply(ctx) {
    const mark = (by: ParseContext["extraBy"]) => {
      ctx.out.extra = true;
      ctx.extraBy = by;
    };
    const suffix = /-(trailer|teaser|scene|clip|interview|behindthescenes|deleted(?:scenes?)?|featurette|short)\d*$/i.exec(ctx.name);
    const alone = /^(?:trailer|teaser|featurette)[ ._-]?\d{0,2}$/i.exec(ctx.name);
    if (alone) {
      mark("word");
      hit(ctx, "extra", alone);
      return;
    }
    if (suffix) {
      const before = ctx.name.slice(0, suffix.index);
      // No release group is called like these, so a year or resolution anywhere in front is enough.
      const plain =
        /^(?:trailer|teaser|behind|deleted|featurette)/i.test(suffix[1]!) &&
        /(?<!\d)(?:(?:19|20)\d{2}|\d{3,4}p)(?!\d)/i.test(before) &&
        !/(?<![a-z0-9])(?:s\d+[ ._-]?e\d+|\d{1,2}x\d{2,3})/i.test(before);
      if (plain || COMPLETE.test(before) || ENDS_IN_EPISODE.test(before)) {
        mark("suffix");
        hit(ctx, "extra", suffix);
        return;
      }
    }
    const words = `trailer|teaser|featurettes?|making${SEP}of|behind${SEP}the${SEP}scenes|deleted${SEP}scenes?|outtakes|gag${SEP}reel`;
    scan(ctx, re(words), (m) =>
      weak(ctx, "extra", m, () => {
        // "Show.S01E05.Making.of.a.Murderer" is an episode with that title.
        if (!hasEpisode(ctx) && ctx.out.season === undefined) mark("word");
      }),
    );
  },
};

export const resolutionRule: ParserRule = {
  name: "resolution",
  apply(ctx) {
    scan(ctx, re("(2160|1440|1080|720|576|480|360)([pi])|4k|uhd"), (m) => {
      ctx.out.release.resolution ??= m[1] ? `${m[1]}${m[2]!.toLowerCase()}` : "2160p";
      hit(ctx, "resolution", m);
    });
  },
};

export const sourceRule = table("source", (ctx, v) => (ctx.out.release.source = v), [
  [`(?:bd${SEP}?)?remux`, "Remux"],
  [`blu${SEP}?ray|bdrip|brrip`, "BluRay"],
  ["bd", "BluRay", "weak"],
  [`web${SEP}?dl`, "WEB-DL"],
  [`web${SEP}?rip`, "WEBRip"],
  ["web", "WEB", "weak"],
  ["hdtv|pdtv|sdtv", "HDTV"],
  ["hdrip", "HDRip"],
  [`dvd${SEP}?rip|dvd${SEP}?r|dvd9|dvd5|dvd`, "DVD"],
]);

export const videoCodecRule = table("videoCodec", (ctx, v) => (ctx.out.release.videoCodec = v), [
  [`x${SEP}?265|h${SEP}?265|hevc`, "H.265"],
  [`x${SEP}?264|h${SEP}?264|avc`, "H.264"],
  ["av1", "AV1"],
  ["xvid|divx", "XviD"],
]);

const AUDIO: [string, string][] = [
  [`dts${SEP}?hd(?:${SEP}?ma)?|dts${SEP}?x`, "DTS-HD"],
  ["truehd", "TrueHD"],
  [`dd\\+|ddp|e${SEP}?ac${SEP}?3`, "DD+"],
  [`dd|ac${SEP}?3`, "AC3"],
  ["dts", "DTS"],
  ["aac", "AAC"],
  ["flac", "FLAC"],
  ["mp3", "MP3"],
];

export const audioRule: ParserRule = {
  name: "audio",
  apply(ctx) {
    for (const [body, value] of AUDIO) {
      // Channels often stick to the codec: DDP5.1, AAC2.0, DTS-HD.MA.7.1
      scan(ctx, re(`(?:${body})(?:${SEP}?([1-9])[ ._]([01]))?`), (m) => {
        ctx.out.release.audioCodec ??= value;
        if (m[1]) ctx.out.release.audioChannels ??= `${m[1]}.${m[2]}`;
        hit(ctx, "audio", m);
      });
    }
    // Written together: "tvs-show-dd51-dl-18p".
    scan(ctx, re("(?:ddp?|dts|aac)([257])([01])"), (m) => {
      if (m.index === 0) return;
      ctx.out.release.audioChannels ??= `${m[1]}.${m[2]}`;
      hit(ctx, "audio", m);
    });
    scan(ctx, re("atmos"), (m) => void hit(ctx, "audio", m));
    // A word of its own, too: "Mr. Holland's Opus".
    scan(ctx, re("opus"), (m) => weak(ctx, "audio", m, () => (ctx.out.release.audioCodec ??= "Opus")));
  },
};

export const hdrRule = table("hdr", (ctx, v) => (ctx.out.release.hdr = v), [
  [`hdr10\\+|hdr10plus`, "HDR10+"],
  ["hdr10", "HDR10"],
  ["hdr", "HDR"],
  [`dovi|dolby${SEP}?vision`, "DV"],
  ["dv", "DV", "weak"],
]);

const LANGUAGES: [string, string][] = [
  ["german|deutsch|ger", "de"],
  ["english|eng", "en"],
  ["french|fra|vff", "fr"],
  ["spanish|spa", "es"],
  ["italian|ita", "it"],
  ["japanese|jpn|jap", "ja"],
];

export const languageRule: ParserRule = {
  name: "language",
  apply(ctx) {
    const langs = ctx.out.release.languages;
    for (const [body, code] of LANGUAGES) {
      scan(ctx, re(body), (m) =>
        weak(ctx, "language", m, () => {
          if (!langs.includes(code)) langs.push(code);
        }),
      );
    }
    // DL = dual language: the dubbed language plus the original, almost always English.
    scan(ctx, re(`dl|dual${SEP}?audio|dual`), (m) =>
      weak(ctx, "language", m, () => {
        if (!langs.includes("en")) langs.push("en");
      }),
    );
    scan(ctx, re("multi[ ._-]?subs?|multi"), (m) => weak(ctx, "language", m, () => {}));
    scan(ctx, re("dubbed|synced"), (m) => weak(ctx, "language", m, () => (ctx.out.release.dubbed = true)));
  },
};

export const flagsRule: ParserRule = {
  name: "flags",
  apply(ctx) {
    scan(ctx, re("proper|real"), (m) => weak(ctx, "flags", m, () => (ctx.out.release.proper = true)));
    scan(ctx, re("repack|rerip"), (m) => weak(ctx, "flags", m, () => (ctx.out.release.repack = true)));
    scan(ctx, re("internal|int|limited|readnfo|complete|ws|hc"), (m) => weak(ctx, "flags", m, () => {}));
  },
};

export const editionRule = table(
  "edition",
  (ctx, v) => (ctx.out.edition = v),
  [
    [`extended${SEP}directors?'?s?${SEP}?cut`, "Extended Director's Cut"],
    [`directors?'?s?${SEP}?cut|dc`, "Director's Cut"],
    [`extended(?:${SEP}(?:cut|edition|version))?`, "Extended"],
    [`theatrical(?:${SEP}(?:cut|edition))?|kinofassung`, "Theatrical Cut"],
    ["langfassung", "Extended"],
    [`final${SEP}cut`, "Final Cut"],
    [`ultimate${SEP}edition`, "Ultimate Edition"],
    [`special${SEP}edition`, "Special Edition"],
    [`(?:4k${SEP})?remastered`, "Remastered"],
    ["unrated", "Unrated"],
    ["uncut", "Uncut"],
    ["imax", "IMAX"],
    ["criterion", "Criterion"],
    ["redux", "Redux"],
    [`(?:zack${SEP})?snyder'?s?${SEP}cut`, "Snyder Cut"],
    [`work${SEP}?print`, "Workprint"],
    [`open${SEP}matte`, "Open Matte"],
    [`collector'?s${SEP}edition`, "Collector's Edition"],
    [`anniversary${SEP}edition`, "Anniversary Edition"],
    ["uncensored", "Uncensored"],
    ["despecialized(?:[ ._-]edition)?", "Despecialized"],
  ],
  true,
);

/**
 * Talk shows and daily news: Show.2026.09.28, and as German stations write it: heute-show vom 28.09.2026.
 * Next to an episode number ("Show.S01E05.17.03.2024") the date says nothing more.
 */
export const dateRule: ParserRule = {
  name: "date",
  apply(ctx) {
    const set = (m: RegExpExecArray, year: string, month: string, day: string) => {
      if (!hasEpisode(ctx)) {
        ctx.out.date = `${year}-${month}-${day}`;
        ctx.episodeConfidence = Math.max(ctx.episodeConfidence, 0.85);
      }
      hit(ctx, "date", m);
      return false;
    };
    const YEAR = "((?:19|20)\\d{2})";
    const MONTH = "(0[1-9]|1[0-2])";
    const DAY = "(0[1-9]|[12]\\d|3[01])";
    scan(ctx, re(`${YEAR}${SEP}${MONTH}${SEP}${DAY}`), (m) => set(m, m[1]!, m[2]!, m[3]!));
    if (ctx.hits.some((h) => h.rule === "date")) return;
    scan(ctx, re(`(?:vom${SEP})?${DAY}${SEP}${MONTH}${SEP}${YEAR}`), (m) => (m.index === 0 ? undefined : set(m, m[3]!, m[2]!, m[1]!)));
  },
};

/** The halves of a split episode: `a` is the first. */
const letterPart = (letter: string) => letter.toLowerCase().charCodeAt(0) - 96;

// What joins two episode numbers. Without an `E` the number has to follow directly: "S01E05-06", but
// "S01E05 - 10 Tage" is episode 5 with a title.
const JOIN = "[ ._]?[-+&]?[ ._]?";

/** S01E01, S01E01E02, S01E01-E03, S02E04-05, S01E01-S01E02, S01E01+02, S01EP05, S2019E05, S08E20a (first part of a split episode) */
export const seasonEpisodeRule: ParserRule = {
  name: "seasonEpisode",
  apply(ctx) {
    const SEASON = "(?:19|20)\\d{2}|\\d{1,2}";
    const more = `(?:${JOIN}(?:s(?:${SEASON})${SEP}?)?ep?|[-+&])\\d{1,4}(?![0-9])`;
    scan(ctx, re(`s(${SEASON})${SEP}?ep?(\\d{1,4})((?:${more})+|[a-d])?`), (m) => {
      const season = Number(m[1]);
      const tail = m[3] ?? "";
      if (/^[a-d]$/i.test(tail)) ctx.out.part = letterPart(tail);
      // "S01E05-7 Zwerge": a bare number is written like the first one, or it is none.
      const numbers = [...tail.matchAll(/(?:s(\d+)[ ._-]?)?(ep?)?(\d+)/gi)].filter((n) => n[2] || n[3]!.length >= m[2]!.length);
      const span = episodeSpan(
        Number(m[2]),
        numbers.map((n) => Number(n[3])),
        tail.includes("-"),
        numbers.every((n) => n[2]),
      );
      // "S01E12-S02E01": a file over two seasons has no name of its own.
      const oneSeason = numbers.every((n) => n[1] === undefined || Number(n[1]) === season);
      setEpisode(ctx, season, oneSeason ? span.episodes : [Number(m[2])], oneSeason && span.sure ? 0.95 : DOUBTFUL);
      hit(ctx, "seasonEpisode", m);
      return false;
    });
  },
};

/** 1x01, 1x01-02, 1x01-1x02, 1x01a */
export const crossEpisodeRule: ParserRule = {
  name: "crossEpisode",
  apply(ctx) {
    if (hasEpisode(ctx)) return;
    scan(ctx, re(`(\\d{1,2})x(\\d{2,3})(?:([-+&])(?:(\\d{1,2})?x)?(\\d{2,3})|([a-d]))?`), (m) => {
      if (m[6]) ctx.out.part = letterPart(m[6]);
      const span = episodeSpan(Number(m[2]), m[5] ? [Number(m[5])] : [], m[3] === "-", m[4] !== undefined);
      const oneSeason = m[4] === undefined || Number(m[4]) === Number(m[1]);
      setEpisode(ctx, Number(m[1]), oneSeason ? span.episodes : [Number(m[2])], oneSeason && span.sure ? 0.9 : DOUBTFUL);
      hit(ctx, "crossEpisode", m);
      return false;
    });
  },
};

/** "2nd Season", "2. Staffel": the season in words of the title, as anime releases have it. */
export const ordinalSeasonRule: ParserRule = {
  name: "ordinalSeason",
  apply(ctx) {
    if (hasEpisode(ctx) || ctx.out.season !== undefined) return;
    scan(ctx, re(`(\\d{1,2})(?:(?:st|nd|rd|th)[ ._-]season|\\.[ ._]?staffel)`), (m) => {
      // "05 - The 2nd Season", "Folge 5 - 2nd Season": behind the episode it is the episode's title.
      const before = ctx.name.slice(0, m.index);
      if (!before || /(?:^|\s-\s)\d{1,3}\s+-\s|(?<![a-z])(?:folge|episode|ep)[ ._-]*\d/i.test(before)) return;
      ctx.out.season = Number(m[1]);
      hit(ctx, "ordinalSeason", m);
      return false;
    });
  },
};

/** Staffel 2 Folge 3, Season 1 Episode 2, Staffel 2 (Pack), Folge 12 */
export const verboseEpisodeRule: ParserRule = {
  name: "verboseEpisode",
  apply(ctx) {
    if (hasEpisode(ctx)) return;
    const word = `(?:staffel|season|series)`;
    const ep = `(?:folge|episode|ep|e)`;
    // The number follows the word directly: "The Final Season - 28" is an absolute episode, not season 28.
    scan(ctx, re(`${word}[ ._]?(\\d{1,2})(?:${SEP}*${ep}${SEP}*(\\d{1,3})(?:([-+&])(\\d{1,3}))?)?`), (m) => {
      // "Series 7 The Contenders": in front, without an episode, the word is the title.
      if (!m[2] && m.index === 0 && /^series/i.test(m[0])) return;
      if (m[2]) {
        const span = episodeSpan(Number(m[2]), m[4] ? [Number(m[4])] : [], m[3] === "-", false);
        setEpisode(ctx, Number(m[1]), span.episodes, span.sure ? 0.9 : DOUBTFUL);
      } else if (ctx.out.season === undefined) {
        ctx.out.season = Number(m[1]);
        ctx.looseSeason = true;
      }
      hit(ctx, "verboseEpisode", m);
      return false;
    });
    if (hasEpisode(ctx)) return;
    scan(ctx, re(`(?:folge|episode|ep)${SEP}*(\\d{1,4})(?:([-+&])(\\d{1,4}))?|e(\\d{2,4})(?:([-+&]?)e(\\d{2,4}))?`), (m) => {
      // "Star.Wars.Episode.1.Die.dunkle.Bedrohung": the films are no series.
      if (/^star[ ._-]*wars[ ._-]*$/i.test(ctx.name.slice(0, m.index))) return false;
      const [first, joint, second] = m[1] ? [m[1], m[2], m[3]] : [m[4], m[5], m[6]];
      const span = episodeSpan(Number(first), second ? [Number(second)] : [], joint === "-", !m[1]);
      setEpisode(ctx, undefined, span.episodes, span.sure ? 0.75 : DOUBTFUL);
      hit(ctx, "verboseEpisode", m);
      return false;
    });
  },
};

/** Season packs: Show.S02.German.DL.1080p */
export const seasonPackRule: ParserRule = {
  name: "seasonPack",
  apply(ctx) {
    if (hasEpisode(ctx) || ctx.out.season !== undefined) return;
    scan(ctx, re(`s(\\d{1,2})(?:${SEP}?-${SEP}?s(\\d{1,2}))?`), (m) => {
      ctx.out.season = Number(m[1]);
      hit(ctx, "seasonPack", m);
      return false;
    });
  },
};

const looksLikeYear = (n: number, digits: number) => digits === 4 && n >= 1900 && n <= 2099;

/** Anime: [Group] Title - 12 (1080p), Title - 1071v2, [Group]_Title_-_05_[720p], [Group] Title 1071 [1080p] */
export const absoluteEpisodeRule: ParserRule = {
  name: "absoluteEpisode",
  apply(ctx) {
    if (hasEpisode(ctx)) return;
    const set = (m: RegExpExecArray, episodes: number[], confidence: number) => {
      ctx.out.absolute = episodes[0];
      ctx.out.episodes = episodes;
      ctx.episodeConfidence = Math.max(ctx.episodeConfidence, confidence);
      hit(ctx, "absoluteEpisode", m);
      return false;
    };
    // OVAs and specials count on their own; the source may number them differently.
    scan(ctx, /[\s_]-[\s_](?:SP|Special|OVA|OAD)[\s_]?(\d{1,2})(?=$|[ ._]|\s*[[(])/gi, (m) => {
      setEpisode(ctx, 0, [Number(m[1])], 0.6);
      hit(ctx, "absoluteEpisode", m);
      return false;
    });
    if (hasEpisode(ctx)) return;
    scan(ctx, /[\s_]-[\s_](\d{1,4})(?:v\d)?(?:-(\d{1,4})(?:v\d)?)?(\.\d(?!\d))?(?=$|[ ._]|\s*[[(])/g, (m) => {
      const n = Number(m[1]);
      if (looksLikeYear(n, m[1]!.length) && !ctx.bracketGroup) return;
      // "Fear Street - 1666 (2021)" is a film.
      const rest = ctx.name.slice(m.index + m[0].length);
      if (n >= (ctx.bracketGroup ? 1000 : 100) && /^[\s_.]*[([]?(?:19|20)\d{2}(?!\d)/.test(rest)) return;
      if (m[3]) {
        // "12.5" is a recap between two episodes: a special without a number to go by.
        ctx.out.season = 0;
        hit(ctx, "absoluteEpisode", m);
        return false;
      }
      const span = episodeSpan(n, m[2] ? [Number(m[2])] : [], true, false);
      return set(m, span.episodes, span.sure ? (ctx.bracketGroup ? 0.8 : 0.65) : 0.6);
    });
    if (hasEpisode(ctx) || !ctx.bracketGroup || ctx.out.season !== undefined) return;
    // Without the dash the number can belong to the title ("Mob Psycho 100"): never sure.
    scan(ctx, /[\s_](\d{2,4})(?:v\d)?(?=\s*$|[\s_]*[[(])/g, (m) => {
      if (m.index === 0 || looksLikeYear(Number(m[1]), m[1]!.length)) return;
      // "[YTS] Apollo 13 (1995)"
      if (/^[\s_]*[([](?:19|20)\d{2}[)\]]/.test(ctx.name.slice(m.index + m[0].length))) return;
      return set(m, [Number(m[1])], 0.6);
    });
  },
};

const NUMBERING = new Set(["seasonEpisode", "crossEpisode", "verboseEpisode", "absoluteEpisode", "date"]);

const SEASONS = new Set(["seasonPack", "verboseEpisode", "ordinalSeason"]);

/** Where the episode number starts; a season alone ("Show.S01.2019") does not count. */
export const numberingStart = (ctx: ParseContext): number =>
  hasEpisode(ctx) ? Math.min(...ctx.hits.filter((h) => NUMBERING.has(h.rule)).map((h) => h.start)) : Number.POSITIVE_INFINITY;

export const yearRule: ParserRule = {
  name: "year",
  apply(ctx) {
    const found: RegExpExecArray[] = [];
    const next = new Date().getFullYear() + 1;
    scan(ctx, re("(19\\d{2}|20\\d{2})"), (m) => {
      if (Number(m[1]) > next) ctx.futureYear = true;
      else found.push(m);
    });
    // A year at the very start is part of the title (2001: A Space Odyssey, 1917). One behind the
    // episode number belongs to the episode ("S09E01.Camp.Redwood.1984"), not to the show.
    // Same for a later season: "Dark.S02.2019" is not a show from 2019.
    const season = ctx.hits.find((h) => SEASONS.has(h.rule))?.start;
    const ofShow = (f: RegExpExecArray) => f.index < numberingStart(ctx) && ((ctx.out.season ?? 1) <= 1 || f.index < (season ?? Infinity));
    // "Show S01E05 (2019)": in brackets right behind the number it is the show's again. Without them it can as
    // well be the episode's title ("S01E05.1984"): only a hint between shows of the same name.
    const numbered = ctx.hits.filter((h) => NUMBERING.has(h.rule));
    const behind = found.find((f) => numbered.some((h) => h.end <= f.index && /^[ ._([-]*$/.test(ctx.name.slice(h.end, f.index))));
    const bracketed = behind && /[([]/.test(ctx.name[behind.index - 1]!) ? behind : undefined;
    const m = found.filter((f) => f.index > 0 && ofShow(f)).at(-1) ?? bracketed;
    if (!m) {
      if (behind) ctx.out.yearGuess = Number(behind[1]);
      return;
    }
    ctx.out.year = Number(m[1]);
    hit(ctx, "year", m);
  },
};

const RELEASE_TAGS = new Set(["resolution", "source", "videoCodec", "audio", "hdr"]);

/**
 * The number of a split episode behind the episode: "S06E01.Blue.Harvest.Teil.2", "S01E02.Titel.1.GERMAN".
 * It bounds nothing and is only a hint, as "Teil 2" is just as often the title of the episode.
 */
function partHint(ctx: ParseContext): { number: number; named: boolean } | undefined {
  const episode = ctx.hits.find((h) => /episode$/i.test(h.rule) || h.rule === "date");
  if (!episode) return undefined;
  // Behind the first release tag a number belongs to a tag: "Apollo.2.DD5.1.German".
  const tags = ctx.hits.filter((h) => h.start >= episode.end && RELEASE_TAGS.has(h.rule)).map((h) => h.start);
  const rest = ctx.name.slice(episode.end, Math.min(ctx.name.length, ...tags));
  const languages = LANGUAGES.map(([body]) => body).join("|");
  const first = (body: string) => {
    const pattern = re(body);
    pattern.lastIndex = 0;
    return pattern.exec(rest);
  };
  const named = first(`(?:part|pt|teil|cd|disc|disk)${SEP}?(\\d{1,2})`);
  const m = named ?? first(`(?<!\\d[. ])([1-4])(?=${SEP}(?:${languages})${R})`);
  return m ? { number: Number(m[1]), named: named !== null } : undefined;
}

/** What the built-in formats append to half an episode: "Show - S01E02 - Titel - pt1". */
const OWN_SUFFIX = / - (?:pt|part|cd)(\d{1,2})$/;

/** CD1, Disc 2, Part 2 (only after the year, so "Dune Part Two" stays a title) */
export const partRule: ParserRule = {
  name: "part",
  apply(ctx) {
    const own = hasEpisode(ctx) ? OWN_SUFFIX.exec(ctx.name) : null;
    if (own) ctx.out.part ??= Number(own[1]);
    scan(ctx, re(`(?:cd|disc|disk)${SEP}?(\\d{1,2})`), (m) => {
      // "S01E05 - CD 1" can be the title of the episode, "S01E05.CD1" is half of it.
      if (!hasEpisode(ctx) || /^[a-z]+\d/i.test(m[0])) ctx.out.part ??= Number(m[1]);
      hit(ctx, "part", m);
      return false;
    });
    if (ctx.out.part === undefined && hasEpisode(ctx)) {
      const hint = partHint(ctx);
      if (hint?.number) ctx.out.partHint = hint.number;
      if (hint?.number && hint.named) ctx.out.partNamed = true;
      return;
    }
    const year = ctx.hits.find((h) => h.rule === "year");
    if (ctx.out.part !== undefined || !year) return;
    scan(ctx, re(`(?:part|pt|teil)${SEP}?(\\d{1,2})`), (m) => {
      if (m.index < year.start) return;
      ctx.out.part = Number(m[1]);
      hit(ctx, "part", m);
      return false;
    });
  },
};

/** Compact numbering without markers: show.204.mkv, severance.204-205.720p */
export const compactEpisodeRule: ParserRule = {
  name: "compactEpisode",
  apply(ctx) {
    if (hasEpisode(ctx) || ctx.out.season !== undefined || ctx.out.year !== undefined) return;
    // Episode 00 does not exist: "Show.100" stays a title.
    scan(ctx, re("([1-9])(0[1-9]|[1-9]\\d)(?:-([1-9])?(0[1-9]|[1-9]\\d))?"), (m) => {
      if (m.index === 0) return; // a number at the start is the title (300, 911)
      const season = Number(m[1]);
      if (m[3] && Number(m[3]) !== season) return;
      const first = Number(m[2]);
      setEpisode(ctx, season, episodeSpan(first, m[4] ? [Number(m[4])] : [], true, false).episodes, 0.6);
      hit(ctx, "compactEpisode", m);
      return false;
    });
  },
};

/** Release group: the trailing -GRP after the release tokens. */
export const groupRule: ParserRule = {
  name: "group",
  apply(ctx) {
    if (ctx.out.release.group) return;
    const m = /-([a-z0-9][a-z0-9_]*)(?:\[[^\]]*\])?$/i.exec(ctx.name);
    if (!m || overlaps(ctx, m.index, m.index + m[0].length)) return;
    // Only after other release tokens, otherwise "Spider-Man" would yield group "Man".
    if (!ctx.hits.some((h) => h.boundsTitle && h.end <= m.index)) return;
    ctx.out.release.group = m[1];
    ctx.hits.push({ rule: "group", start: m.index, end: m.index + m[0].length, boundsTitle: false });
  },
};

/** Order matters: specific patterns run first and consume their span. `groupRule` runs after {@link resolvePending}. */
export const RULES: ParserRule[] = [
  sampleRule,
  extraRule,
  resolutionRule,
  sourceRule,
  videoCodecRule,
  audioRule,
  hdrRule,
  flagsRule,
  editionRule,
  seasonEpisodeRule,
  crossEpisodeRule,
  ordinalSeasonRule,
  verboseEpisodeRule,
  dateRule,
  seasonPackRule,
  absoluteEpisodeRule,
  yearRule,
  partRule,
  compactEpisodeRule,
  languageRule,
];
