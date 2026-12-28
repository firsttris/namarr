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
/** Where the whole season runs about double, no file of it is below this. */
const ALL_LONG = 1.5;
/** Two groups of lengths: at least this much longer is the shortest of the upper one than the longest of the lower. */
const JUMP = 1.25;
/** The middle of the upper group is this many times that of the lower: two episodes, not one and a long one. */
const PAIR: [number, number] = [1.7, 2.4];
/** A group is about one kind of file when its longest is at most this much longer than its shortest. */
const SPREAD = 1.56;
/** A source that counts the ads says 30 for 21: a double file runs only so much longer than it says. */
const LONG_WITH_ADS = 1.3;
/** A real half is about half as long as its episode, also when the source counts the ads; a whole one is not below this. */
const WHOLE = 0.68;
/** Under this share of its episode a part is a part for sure, whatever its name says. */
const SURELY_HALF = 0.6;
/**
 * Where the source's episodes are used up exactly, n per file, a file needs only this share of n of them: 1.3 times for
 * two, as a source may name the time slot with its ads or a rough average.
 */
const EXACT_FIT = 0.65;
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

/** A part that is about as long as a whole episode is none. */
function judgePart(f: SeasonFile, sibling: number | undefined): FileDoubt | undefined {
  if (f.part === undefined || !f.duration || !f.expected) return undefined;
  // The shorter of the two: a source that counts the ads names more than the episodes run
  const reference = Math.min(f.expected, sibling === undefined ? f.expected : sibling * f.count);
  return f.duration >= WHOLE * reference ? { cause: "parts" } : undefined;
}

const long = (runs: number, one: number): FileDoubt => ({ cause: "long", times: Math.max(2, Math.round(runs / one)) });

/** A whole file whose running time and the source's are known, both per episode. */
type Timed = { at: number; runs: number; says: number };

/**
 * The season's lengths fall into two groups with a clear gap, the upper about twice the lower: those hold two episodes.
 * A season that simply varies has no such gap. Returns the shortest length of the upper group and the lower's middle.
 */
function upperGroup(timed: Timed[]): { from: number; one: number } | undefined {
  const sorted = timed.map((t) => t.runs).sort((a, b) => a - b);
  let at = 0;
  let jump = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]! / sorted[i - 1]! <= jump) continue;
    jump = sorted[i]! / sorted[i - 1]!;
    at = i;
  }
  if (jump < JUMP) return undefined;
  const [low, up] = [sorted.slice(0, at), sorted.slice(at)];
  const ratio = median(up) / median(low);
  const one = [low, up].every((group) => group.at(-1)! <= SPREAD * group[0]!);
  const says = median(timed.map((t) => t.says));
  return one && ratio >= PAIR[0] && ratio <= PAIR[1] && median(up) >= LONG_WITH_ADS * says ? { from: up[0]!, one: median(low) } : undefined;
}

/** Which whole files run so long that they hold several episodes: by the first rule that fits the season. */
function longOnes(files: SeasonFile[], seasonSize: number | undefined, found: (FileDoubt | undefined)[]): void {
  const timed = files.flatMap((f, at): Timed[] =>
    f.part === undefined && f.duration && f.expected ? [{ at, runs: f.duration / f.count, says: f.expected / f.count }] : [],
  );
  if (!timed.length) return;
  const mark = (of: Timed[], one: (t: Timed) => number) => {
    for (const t of of) found[t.at] = long(t.runs, one(t));
  };
  const ratios = timed.map((t) => t.runs / t.says);
  // All of the season is about double, however much the lengths differ: no average of the source explains that
  if (median(ratios) >= LONG && ratios.every((r) => r >= ALL_LONG)) {
    mark(timed, (t) => t.says);
    return;
  }
  const filled = seasonSize === undefined ? undefined : filledExactly(files, seasonSize);
  if (filled) for (const t of timed) found[t.at] = { cause: "long", times: filled };
  // A source that knows each episode's length is taken at its word, a double-length pilot included
  else if (new Set(timed.map((t) => t.says)).size > 1)
    mark(
      timed.filter((t) => t.runs >= LONG * t.says),
      (t) => t.says,
    );
  else {
    const upper = upperGroup(timed);
    if (upper)
      mark(
        timed.filter((t) => t.runs >= upper.from),
        () => upper.one,
      );
  }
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
  const found: (FileDoubt | undefined)[] = files.map((f) => judgePart(f, sibling(f)));
  longOnes(files, seasonSize, found);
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
 * them: parts, files that stand out by size and a few spread over the season. As soon as one of those runs long, against
 * the source or against the others, all.
 */
export function runningTimeCandidates(files: { size: number; expected?: number; part?: number; duration?: number }[]): number[] {
  const judged = files.flatMap((f, i) => (f.expected ? [i] : []));
  if (judged.length <= SMALL) return judged;
  const read = judged.filter((k) => files[k]!.part === undefined && files[k]!.duration);
  const lengths = read.map((k) => files[k]!.duration!);
  const stands = lengths.length > 1 && Math.max(...lengths) >= PAIR[0] * Math.min(...lengths);
  if (stands || read.some((k) => files[k]!.duration! >= LONG_WITH_ADS * files[k]!.expected!)) return judged;
  // The lower quarter: with half the files double, the median itself would be a double one and none would stand out
  const sizes = judged.map((i) => files[i]!.size).sort((a, b) => a - b);
  const usual = sizes[Math.floor(sizes.length / 4)]!;
  const spread = new Set([0, 1, 2, 3].map((k) => judged[Math.round((k * (judged.length - 1)) / 3)]!));
  return judged.filter((i) => spread.has(i) || files[i]!.part !== undefined || files[i]!.size >= HEAVY * usual);
}
