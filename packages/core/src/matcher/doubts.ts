/**
 * Whether the numbers of a season can be trusted: how long each file runs against what the source says, and against the
 * other files of the season. Pure; the caller reads the running times and says what counts as a season.
 */

export type SeasonFile = {
  /** File name without folders. */
  name: string;
  /** Release group, which is no part of a title. */
  group?: string;
  /** The episode numbers the file stands for, "3" or "3,4". */
  numbers: string;
  /** How many episodes that are. */
  count: number;
  /** The number of a part ("CD2", "S08E20b"). */
  part?: number;
  /** Seconds the file runs; unset or 0: nobody could tell. */
  duration?: number;
  /** Seconds its episodes run according to the source; unset: the source does not say, or it is not to be judged. */
  expected?: number;
  /** The source's season has no such number. */
  unlisted?: boolean;
  /** The name carries the title of another episode of the season. */
  otherTitle?: boolean;
};

export type DoubtCause = "long" | "parts" | "names" | "titles" | "numbers";
export type FileDoubt = { cause: "long"; times: number } | { cause: "parts" | "names" | "titles" };
export type SeasonDoubt = { cause: DoubtCause; n: number; total: number; times?: number };

/** About twice: what a source rounds or averages stays below it (45 for 42 minutes, 30 with ads for 21 or 25). */
const LONG = 1.75;
/** A source that counts the ads says 30 for 21: then only the other files of the season show a double one. */
const LONG_WITH_ADS = 1.3;
/** A file that stands out this much from the others of its season. */
const STANDS_OUT = 1.5;
/** A real half is about half as long as its episode, also when the source counts the ads; a whole one is not below this. */
const WHOLE = 0.68;
/** Under this share of its episode a part is a part for sure, whatever its name says. */
const SURELY_HALF = 0.6;
/**
 * Where the source's episodes are used up exactly, n per file, a file needs only this share of n of them: 1.3 times for
 * two, as a source may name the time slot with its ads or a rough average.
 */
const EXACT_FIT = 0.65;
/** With one running time for the whole season, a file is only double when the next shorter one is this much shorter. */
const GAP = 1.5;
/** Shorter files are about one length when this share of them lies this near their median. */
const ALIKE = 0.8;
const NEAR = 0.15;
/** Files nearly as long as this one are no shorter ones: two double files do not excuse each other. */
const AS_LONG = 0.85;
/** So many other files make a median worth something. */
const SIBLINGS = 3;
/** From this share of a season on, and two files at least, its numbering is in question, not just a file. */
const SEASON_SHARE = 0.25;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Seconds per episode of each whole file that was read, in order, for the median without the file itself. */
function siblingMedian(files: SeasonFile[]): (self: SeasonFile) => number | undefined {
  const times = new Map<SeasonFile, number>();
  for (const f of files) if (f.part === undefined && f.duration) times.set(f, f.duration / f.count);
  const all = [...times.values()].sort((a, b) => a - b);
  return (self) => {
    const own = times.get(self);
    const skip = own === undefined ? -1 : all.indexOf(own);
    const n = all.length - (skip < 0 ? 0 : 1);
    if (n < SIBLINGS) return undefined;
    const at = Math.floor(n / 2);
    return all[skip >= 0 && at >= skip ? at + 1 : at];
  };
}

/** About one length: most of them near their median. */
function alike(lengths: number[]): boolean {
  if (!lengths.length) return true;
  const middle = median(lengths);
  return lengths.filter((d) => Math.abs(d - middle) <= NEAR * middle).length >= ALIKE * lengths.length;
}

/**
 * Where the source names the same time for every episode, that is an average, not this episode's length. A long file
 * then only says something where the shorter ones are about one length, well below it, or all files are about as long
 * as this one. A season that simply varies (streaming: 35 to 140 minutes) says nothing.
 */
function amongOthers(f: SeasonFile, files: SeasonFile[]): boolean {
  const own = f.duration! / f.count;
  const others = files.flatMap((o) => (o !== f && o.part === undefined && o.duration ? [o.duration / o.count] : []));
  const shorter = others.filter((d) => d < AS_LONG * own);
  if (!shorter.length) return !alike(others);
  return !alike(shorter) || own < GAP * Math.max(...shorter);
}

const averaged = (files: SeasonFile[]) => new Set(files.flatMap((f) => (f.expected ? [f.expected / f.count] : []))).size === 1;

function judge(f: SeasonFile, sibling: number | undefined, varying: SeasonFile[] | undefined): FileDoubt | undefined {
  const { duration, expected } = f;
  if (!duration || !expected) return undefined;
  const others = sibling === undefined ? undefined : sibling * f.count;
  // The shorter of the two: a source that counts the ads names more than the episodes run
  const reference = Math.min(expected, others ?? expected);
  if (f.part !== undefined) return duration >= WHOLE * reference ? { cause: "parts" } : undefined;
  const againstSource =
    duration >= LONG * expected && (others === undefined || duration >= STANDS_OUT * others || others >= LONG * expected);
  const againstSeason = others !== undefined && duration >= LONG * others && duration >= LONG_WITH_ADS * expected;
  if (!againstSource && !againstSeason) return undefined;
  if (varying && amongOthers(f, varying)) return undefined;
  return { cause: "long", times: Math.max(2, Math.round(duration / (againstSource ? expected : reference))) };
}

/** Where the words of a release begin: what stands before is show, number and title. */
const RELEASE =
  /^(?:\d{3,4}[pi]|[xh]26[45]|[xh]|hevc|avc|web|webrip|webdl|bluray|bdrip|brrip|hdtv|dvdrip|remux|german|english|ger|eng|multi|dl|dubbed|subbed|proper|repack|aac\d*|ac3|dts|ddp?\d*)$/;
const PART_WORD = /^(?:cd|dvd|disc|disk|part|pt|teil)$/;

/** The words of a name that could tell two episodes apart: without part, checksum, group, quality and language. */
export function wordsOf(name: string, group?: string, part?: number): string[] {
  const tokens = name
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (RELEASE.test(t)) break;
    if (PART_WORD.test(t) && /^(?:\d+|[ivx]+)$/.test(tokens[i + 1] ?? "")) i++;
    else if (/^(?:cd|dvd|disc|disk|part|pt|teil)\d+$/.test(t) || /^[a-d]$/.test(t) || /^[0-9a-f]{8}$/.test(t)) continue;
    else if (t !== group?.toLowerCase()) out.push(t.replace(/^(s\d+e\d+|\d+x\d+)[a-d]$/, "$1"));
  }
  // "Title.1.German": the bare number before the language is the part
  if (part !== undefined && out.at(-1) === String(part)) out.pop();
  return out;
}

/** Each of the two has a word the other one lacks: another title or another number, not just a longer name. */
const differ = (a: string[], b: string[]) => a.some((w) => !b.includes(w)) && b.some((w) => !a.includes(w));

/** Without running times the name has to say whether files on one number are parts of one episode. */
function byName(files: SeasonFile[], found: (FileDoubt | undefined)[]): void {
  const numbered = new Map<string, number[]>();
  files.forEach((f, i) => {
    if (f.part !== undefined) numbered.set(f.numbers, [...(numbered.get(f.numbers) ?? []), i]);
  });
  for (const same of numbered.values()) {
    const surely = (f: SeasonFile) => Boolean(f.duration && f.expected && f.duration < SURELY_HALF * f.expected);
    if (same.length < 2 || same.every((i) => surely(files[i]!))) continue;
    const words = same.map((i) => wordsOf(files[i]!.name, files[i]!.group, files[i]!.part));
    if (words.some((w) => differ(w, words[0]!))) for (const i of same) found[i] ??= { cause: "names" };
  }
}

const mostOften = <T>(values: T[]): T | undefined => {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/**
 * A season the source lists exactly n times as many episodes of as there are files, and every file that was read runs
 * long enough for n: the case of a source whose times are too generous to show it file by file.
 */
function filledExactly(files: SeasonFile[], seasonSize: number): number | undefined {
  const times = seasonSize / files.length;
  if (!Number.isInteger(times) || times < 2) return undefined;
  if (files.some((f) => f.count !== 1 || f.part !== undefined)) return undefined;
  const read = files.filter((f) => f.duration && f.expected);
  // One unreadable file must not silence the season
  if (read.length < 2 || read.length < 0.75 * files.length) return undefined;
  return read.every((f) => f.duration! >= EXACT_FIT * times * f.expected!) ? times : undefined;
}

/** A long first and last episode are common and shift no numbers: those files ask, not the season. */
function onlyPilotAndFinale(files: SeasonFile[], found: (FileDoubt | undefined)[], doubtful: number, seasonSize?: number): boolean {
  const numbers = files.map((f) => f.numbers.split(",").map(Number));
  const last = seasonSize ?? Math.max(...numbers.flat());
  const ends = files.filter((_, i) => found[i]?.cause === "long" && numbers[i]!.some((n) => n === 1 || n === last));
  return ends.length === doubtful && doubtful < files.length;
}

/**
 * The doubts about the files of one season: each file's own, and whether there are so many that the whole season has to
 * be looked at.
 */
export function seasonDoubts(
  files: SeasonFile[],
  /** How many episodes the source lists for the season. */
  seasonSize?: number,
): { files: (FileDoubt | undefined)[]; season?: SeasonDoubt } {
  const sibling = siblingMedian(files);
  const filled = seasonSize === undefined ? undefined : filledExactly(files, seasonSize);
  const average = averaged(files);
  const found: (FileDoubt | undefined)[] = files.map((f) =>
    filled && f.duration && f.expected ? { cause: "long", times: filled } : judge(f, sibling(f), average ? files : undefined),
  );
  byName(files, found);
  const causes = files.flatMap((f, i): DoubtCause[] => {
    const own = found[i]?.cause;
    const cause = own === "names" ? "parts" : (own ?? (f.otherTitle ? "titles" : f.unlisted ? "numbers" : undefined));
    return cause ? [cause] : [];
  });
  // A file that arrived alone is all the season there is to see
  if (files.length === 1 && files[0]!.otherTitle) found[0] ??= { cause: "titles" };
  if (causes.length < 2 || causes.length < SEASON_SHARE * files.length) return { files: found };
  if (onlyPilotAndFinale(files, found, causes.length, seasonSize)) return { files: found };
  const cause = mostOften(causes)!;
  const times = mostOften(found.flatMap((d) => (d?.cause === "long" ? [d.times] : [])));
  return {
    files: found,
    season: { cause, n: causes.filter((c) => c === cause).length, total: files.length, ...(cause === "long" ? { times } : {}) },
  };
}

/** A season up to this many files is read whole, of a larger one a few spread over it. */
const SMALL = 6;
/** A file this much larger than the others may well hold two episodes. */
const HEAVY = 1.5;

/**
 * Which files of a season to read the running time of, so that a large season on a slow drive does not wait for all of
 * them: parts, files that stand out by size and a few spread over the season. As soon as one of those runs long, all.
 */
export function runningTimeCandidates(files: { size: number; expected?: number; part?: number; duration?: number }[]): number[] {
  const judged = files.flatMap((f, i) => (f.expected ? [i] : []));
  if (judged.length <= SMALL) return judged;
  const long = judged.some((i) => files[i]!.part === undefined && (files[i]!.duration ?? 0) >= LONG_WITH_ADS * files[i]!.expected!);
  if (long) return judged;
  const usual = median(judged.map((i) => files[i]!.size));
  const spread = new Set([0, 1, 2, 3].map((k) => judged[Math.round((k * (judged.length - 1)) / 3)]!));
  return judged.filter((i) => spread.has(i) || files[i]!.part !== undefined || files[i]!.size >= HEAVY * usual);
}
