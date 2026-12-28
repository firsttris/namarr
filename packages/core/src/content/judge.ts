// What a file of the library is, by what speaks of it besides its present name. Pure: the traces come from outside.

/** A title (any key) and its episodes as "1x2"; a movie has none. */
export type Claim = { title: string; episodes: string[] };

export type Trace = {
  kind: "history" | "hash" | "inner";
  claim: Claim;
  /** Two with the same source are one: the one may be made from the other. */
  source: string;
  /** The present name was made from it, so agreeing with it proves nothing. */
  echo?: boolean;
  /** Enough on its own: namarr renamed a clearly named file into something else. */
  solo?: boolean;
};

export type ContentFile = {
  id: number;
  present: Claim;
  /** Parts and editions of one episode are no copies of each other. */
  variant: string;
  /** Whether it is asked about; the others only hold their episode. */
  checked: boolean;
  traces: Trace[];
  /** Whether the running time can be that of the claim. */
  fitsTime?: (claim: Claim) => boolean;
};

/** sure: two that agree, or a clear history. one: the hash alone. pattern: nothing of its own, but the others are shifted the same way. */
export type Level = "sure" | "one" | "pattern";
export type Why =
  | "agrees"
  | "silent"
  | "echo"
  | "contradiction"
  | "hint"
  | "time"
  | "twice"
  | "border"
  | "end"
  | "evidence"
  | "double"
  | "history"
  | "pattern";

export type Judgement = {
  id: number;
  verdict: "fits" | "other" | "unknown";
  why: Why;
  /** For "other"; for "unknown" what one spoke of, if anything did. */
  target?: Claim;
  level?: Level;
  /** How many episodes the files around it are off, when that is why or helped. */
  shift?: number;
  /** Files (ids) that hold the target and do not leave it: it cannot go there. */
  occupiedBy?: number[];
  /** Files (ids) that hold the target and have to move along. */
  needs: number[];
  /** Of an "other": the same number for all that only work together, or are blocked together. */
  group?: number;
  /** Ticked in advance: all of its group, or none. */
  ticked: boolean;
};

/** A shift needs this many files with evidence of their own: one alone proves no pattern. */
export const PATTERN_ANCHORS = 2;

const same = (a: Claim, b: Claim) =>
  a.title === b.title && a.episodes.length === b.episodes.length && a.episodes.every((e) => b.episodes.includes(e));

/** The hash knows one episode, also of a file that holds two. */
const covers = (whole: Claim, t: Trace) =>
  same(whole, t.claim) || (t.kind === "hash" && whole.title === t.claim.title && t.claim.episodes.every((e) => whole.episodes.includes(e)));

/** The verdict by the file's own traces. */
function ownVerdict(file: ContentFile): Judgement {
  const { id, present, traces } = file;
  const base = { id, needs: [], ticked: false };
  const unknown = (why: Why, target?: Claim): Judgement => ({ ...base, verdict: "unknown", why, target });
  if (!traces.length) return unknown("silent");
  const echoes = new Set(traces.filter((t) => t.echo).map((t) => t.source));
  // The largest claim first: a double episode takes in what the hash says of one of them
  const claims: Claim[] = [];
  for (const t of [...traces].sort((a, b) => b.claim.episodes.length - a.claim.episodes.length))
    if (!claims.some((c) => covers(c, t))) claims.push(t.claim);
  if (claims.length > 1) return unknown("contradiction");
  const claim = claims[0]!;
  // Two episodes under one name, one of them spoken of: without the running time that cannot be told apart
  if (
    claim.title === present.title &&
    claim.episodes.length < present.episodes.length &&
    !traces.every((t) => covers(present, t)) &&
    !file.fitsTime
  )
    return unknown("double", claim);
  const fitsTime = file.fitsTime?.(claim) ?? true;
  if (traces.every((t) => covers(present, t))) {
    if (traces.every((t) => echoes.has(t.source))) return unknown("echo");
    return fitsTime ? { ...base, verdict: "fits", why: "agrees" } : unknown("time");
  }
  if (!fitsTime) return unknown("time", claim);
  const sources = new Set(traces.map((t) => t.source)).size;
  const solo = traces.some((t) => t.solo);
  if (sources > 1 || solo) return { ...base, verdict: "other", why: sources > 1 ? "evidence" : "history", target: claim, level: "sure" };
  if (traces.some((t) => t.kind === "hash")) return { ...base, verdict: "other", why: "evidence", target: claim, level: "one" };
  return unknown("hint", claim);
}

/**
 * Files without evidence of their own between and after those that are all off by the same number of episodes.
 * `order`: every episode of the title as its source counts them, across the seasons.
 */
function followPattern(files: ContentFile[], results: Map<number, Judgement>, title: string, order: string[]): void {
  const at = new Map(order.map((e, i) => [e, i]));
  const seasonAt = (i: number) => Number.parseInt(order[i] ?? "0", 10);
  const indexOf = (c: Claim | undefined) => (c?.title === title && c.episodes.length === 1 ? at.get(c.episodes[0]!) : undefined);
  type Entry = { file: ContentFile; result: Judgement; from: number; off: number | undefined };
  const line: Entry[] = files
    .filter((f) => f.checked && indexOf(f.present) !== undefined)
    .map((file) => {
      const result = results.get(file.id)!;
      const from = indexOf(file.present)!;
      const to = result.verdict === "fits" ? from : indexOf(result.target);
      return { file, result, from, off: to === undefined ? undefined : to - from };
    })
    .sort((a, b) => a.from - b.from);
  const isAnchor = (e: Entry) => e.off !== undefined && (e.result.verdict !== "unknown" || e.result.why === "twice");
  /** Speaks of something: it is not to be guessed over. */
  const isSpoken = (e: Entry) => isAnchor(e) || e.result.target !== undefined || e.result.why === "contradiction";

  let reached = 0;
  for (let start = 0; start < line.length; ) {
    const first = line[start]!;
    if (!isAnchor(first)) {
      start++;
      continue;
    }
    const shift = first.off!;
    let end = start;
    for (let i = start + 1; i < line.length; i++) {
      const e = line[i]!;
      if (!isSpoken(e)) continue;
      if (e.off !== shift) break;
      if (isAnchor(e)) end = i;
    }
    const anchors = line.slice(start, end + 1).filter(isAnchor);
    const count = new Set(anchors.map((e) => e.from)).size;
    if (shift !== 0 && count >= PATTERN_ANCHORS) {
      // Before the first one it is not known either
      for (const { result } of line.slice(reached, start))
        if (result.verdict === "unknown" && ["silent", "echo"].includes(result.why)) result.why = "border";
      // Behind the last one only when nothing further on says otherwise: where it ends is not known
      const open = !line.slice(end + 1).some((e) => isSpoken(e) && e.off !== shift);
      // A season may be shifted on its own: nothing is derived for one that no file with evidence is in or goes to
      const seasons = anchors.flatMap((e) => [seasonAt(e.from), seasonAt(e.from + shift)]);
      const [first, last] = [Math.min(...seasons), Math.max(...seasons)];
      const within = (i: number) => seasonAt(i) >= first && seasonAt(i) <= last;
      for (let i = start; i < line.length; i++) {
        const e = line[i]!;
        const { result, file } = e;
        const inside = (i <= end || open) && within(e.from);
        const free =
          result.verdict === "unknown" && ["silent", "echo", "hint", "border"].includes(result.why) && (!result.target || e.off === shift);
        if (result.verdict === "other" && e.off === shift && i <= end) {
          result.shift = shift;
          continue;
        }
        if (!free) continue;
        const episode = order[e.from + shift];
        if (!inside || (episode && !within(e.from + shift))) {
          if (!result.target) result.why = "border";
          continue;
        }
        if (!episode) {
          Object.assign(result, { why: "end", shift });
          continue;
        }
        const target = { title, episodes: [episode] };
        if (!(file.fitsTime?.(target) ?? true)) continue;
        Object.assign(result, { verdict: "other", why: "pattern", target, shift, level: "pattern" });
      }
    }
    reached = start = end + 1;
  }
}

/** Whether two files would be the same episode, or the same movie. */
const clash = (a: Claim, av: string, b: Claim, bv: string) =>
  a.title === b.title && av === bv && (a.episodes.length ? a.episodes.some((e) => b.episodes.includes(e)) : !b.episodes.length);

/** No two files for one episode, and nothing goes where a file stays. */
function withoutContradictions(files: ContentFile[], results: Map<number, Judgement>): void {
  const variant = new Map(files.map((f) => [f.id, f.variant]));
  const movers = () => [...results.values()].filter((r) => r.verdict === "other" && !r.occupiedBy);
  const meet = (a: Judgement, b: Judgement) => a !== b && clash(a.target!, variant.get(a.id)!, b.target!, variant.get(b.id)!);
  const claimed = movers();
  // A guess from the pattern gives way to a file that says so itself
  const guessed = claimed.filter((r) => r.level === "pattern" && claimed.some((o) => o.level !== "pattern" && meet(r, o)));
  const twice = claimed.filter((r) => !guessed.includes(r) && claimed.some((o) => !guessed.includes(o) && meet(r, o)));
  for (const r of [...guessed, ...twice]) Object.assign(r, { verdict: "unknown", why: "twice", level: undefined });
  const holders = (r: Judgement) =>
    files.filter((f) => f.id !== r.id && clash(r.target!, variant.get(r.id)!, f.present, f.variant)).map((f) => f.id);
  for (let blocked = true; blocked; ) {
    blocked = false;
    const leaving = new Set(movers().map((r) => r.id));
    for (const r of movers()) {
      const staying = holders(r).filter((id) => !leaving.has(id));
      if (!staying.length) continue;
      r.occupiedBy = staying;
      blocked = true;
    }
  }
  for (const r of movers()) r.needs = holders(r);
  grouped(results);
}

/** What only works together, or is blocked together, is one group; it is ticked when every one of it is sure. */
function grouped(results: Map<number, Judgement>): void {
  const others = [...results.values()].filter((r) => r.verdict === "other");
  const head = new Map(others.map((r) => [r.id, r.id]));
  const find = (id: number): number => {
    const up = head.get(id)!;
    if (up === id) return id;
    const top = find(up);
    head.set(id, top);
    return top;
  };
  for (const r of others) for (const id of [...r.needs, ...(r.occupiedBy ?? [])]) if (head.has(id)) head.set(find(id), find(r.id));
  const groups = new Map<number, Judgement[]>();
  for (const r of others) groups.set(find(r.id), [...(groups.get(find(r.id)) ?? []), r]);
  for (const [group, members] of groups) {
    const ticked = members.every((r) => r.level === "sure" && !r.occupiedBy);
    for (const r of members) Object.assign(r, { group, ticked });
  }
}

/** The judgements of the checked files. `title` and `order`: the series, to see a shift; none for a movie. */
export function judgeContent(files: ContentFile[], series?: { title: string; order: string[] }): Judgement[] {
  const results = new Map(files.filter((f) => f.checked).map((f) => [f.id, ownVerdict(f)]));
  if (series) followPattern(files, results, series.title, series.order);
  withoutContradictions(files, results);
  return [...results.values()];
}
