import { searchNumber } from "./search.ts";

/** The level of the space chart, as it stands in the address: a kind, or a series by the id of its title. */
export type Space = "movie" | "series" | number;
export const searchSpace = (v: unknown): Space | undefined => (v === "movie" || v === "series" ? v : searchNumber(v));

export type SpaceNode = {
  /** Path from the root, so that a node knows what is in it by its key. */
  key: string;
  kind: "root" | "movie" | "series";
  name: string;
  /** `S5` for a season, where its name does not fit. */
  short?: string;
  bytes: number;
  files: number;
  /** The level it opens; a film or a season has none, but a title page (`leaf`). */
  space?: Space;
  leaf?: { titleId: number; season: number | null };
  /** Largest first. */
  children: SpaceNode[];
};

type Title = {
  id: number;
  title: string;
  kind: "movie" | "series";
  fileCount: number;
  health: { bytes: number; seasons: { season: number | null; files: number; bytes: number }[] };
};

export type SpaceNames = { root: string; movie: string; series: string; season: (n: number | null) => string };

type About = Omit<SpaceNode, "bytes" | "files" | "children">;

const sum = (about: About, children: SpaceNode[]): SpaceNode => ({
  ...about,
  bytes: children.reduce((n, c) => n + c.bytes, 0),
  files: children.reduce((n, c) => n + c.files, 0),
  children: [...children].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
});

/** Films and series, their titles, and the seasons of a series: all that takes space, ignored or there twice. */
export function spaceTree(titles: Title[], names: SpaceNames): SpaceNode {
  const kinds = (["movie", "series"] as const).map((kind) => {
    const key = `/${kind}`;
    const own = titles.filter((t) => t.kind === kind && t.fileCount > 0);
    const children = own.map((t): SpaceNode => {
      const about = { key: `${key}/${t.id}`, kind, name: t.title };
      if (kind === "movie")
        return { ...about, bytes: t.health.bytes, files: t.fileCount, leaf: { titleId: t.id, season: null }, children: [] };
      const seasons = t.health.seasons.map(
        (s): SpaceNode => ({
          key: `${about.key}/${s.season}`,
          kind,
          name: names.season(s.season),
          short: s.season === null ? undefined : `S${s.season}`,
          bytes: s.bytes,
          files: s.files,
          leaf: { titleId: t.id, season: s.season },
          children: [],
        }),
      );
      return sum({ ...about, space: t.id }, seasons);
    });
    return sum({ key, kind, name: names[kind], space: kind }, children);
  });
  return sum(
    { key: "", kind: "root", name: names.root },
    kinds.filter((k) => k.files > 0),
  );
}

/** From the root to the level of the address; just the root when there is no such level any more. */
export function spacePath(root: SpaceNode, space: Space | undefined): SpaceNode[] {
  for (const kind of root.children) {
    if (space === kind.space) return [root, kind];
    const title = kind.children.find((c) => c.space === space && space !== undefined);
    if (title) return [root, kind, title];
  }
  return [root];
}

/** A range of sizes in GB, as `formatBytes` counts them: from `from` on, below `to`. */
export type SizeRange = { from: number; to?: number };

/** The small ones of a node in one slice: all of them, or those of one range of sizes. */
export type Others = { parent: SpaceNode; nodes: SpaceNode[]; bytes: number; range?: SizeRange };

/** A slice of a ring: a node, or small ones of a node together. Angles in turns, clockwise from the top. */
export type Arc = {
  key: string;
  kind: SpaceNode["kind"];
  depth: number;
  from: number;
  to: number;
} & ({ node: SpaceNode; other?: undefined } | { node?: undefined; other: Others });

/** Below about 4°, a slice can neither be told apart nor be hit. */
export const MIN_TURN = 1 / 90;
const RINGS = 3;

/*
 * Many small films or series that are a large part of their ring say nothing in one slice: they are divided by size. A group is
 * wide enough to carry its label.
 */
const GROUPED_SHARE = 0.25;
const GROUPED_COUNT = 20;
export const MIN_GROUP = 1 / 14;
const BOUNDS = [20, 15, 10, 7, 5, 4, 3, 2, 1];
const GB = 1024 ** 3;

/** In the range of the number that stands next to it: 9,97 GB reads as "10,0 GB", 0,999 GB as "1.023 MB". */
const rangeOf = (bytes: number): SizeRange => {
  const shown = bytes < GB ? bytes / GB : Math.round((bytes / GB) * 10) / 10;
  const at = BOUNDS.findIndex((bound) => shown >= bound);
  return at < 0 ? { from: 0, to: BOUNDS.at(-1)! } : { from: BOUNDS[at]!, to: BOUNDS[at - 1] };
};

/** `nodes` (largest first) by ranges of size; a group narrower than `MIN_GROUP` joins its narrower neighbour. */
function bySize(parent: SpaceNode, nodes: SpaceNode[], turn: (bytes: number) => number): Others[] {
  const groups: (Others & { range: SizeRange })[] = [];
  for (const node of nodes) {
    const range = rangeOf(node.bytes);
    const last = groups.at(-1);
    if (last?.range.from === range.from) {
      last.nodes.push(node);
      last.bytes += node.bytes;
    } else groups.push({ parent, nodes: [node], bytes: node.bytes, range });
  }
  const width = (i: number) => (groups[i] ? turn(groups[i].bytes) : Number.POSITIVE_INFINITY);
  while (groups.length > 1) {
    const narrowest = groups.reduce((found, _, i) => (width(i) < width(found) ? i : found), 0);
    if (width(narrowest) >= MIN_GROUP) break;
    const first = width(narrowest - 1) < width(narrowest + 1) ? narrowest - 1 : narrowest;
    const [larger, smaller] = [groups[first]!, groups[first + 1]!];
    groups.splice(first, 2, {
      parent,
      nodes: [...larger.nodes, ...smaller.nodes],
      bytes: larger.bytes + smaller.bytes,
      range: { from: smaller.range.from, to: larger.range.to },
    });
  }
  return groups;
}

/**
 * The rings inside `level`. What is too small to see becomes one slice per node, itself wide enough to see; where that
 * would be a large part of the ring and many films or series, it is divided by size; seasons never are.
 */
export function sunburst(level: SpaceNode): Arc[] {
  const arcs: Arc[] = [];
  const ring = (parent: SpaceNode, start: number, span: number, depth: number) => {
    if (depth === RINGS || !parent.bytes) return;
    const turn = (bytes: number) => (bytes / parent.bytes) * span;
    let shown = parent.children.findIndex((c) => turn(c.bytes) < MIN_TURN);
    if (shown < 0) shown = parent.children.length;
    // Of those that can be seen the largest stays, even if that leaves only a sliver for the rest
    let rest = parent.children.slice(shown).reduce((n, c) => n + c.bytes, 0);
    while (shown > 1 && rest > 0 && turn(rest) < MIN_TURN) rest += parent.children[--shown]!.bytes;
    let from = start;
    for (const node of parent.children.slice(0, shown)) {
      const to = from + turn(node.bytes);
      arcs.push({ key: node.key, kind: node.kind, depth, from, to, node });
      ring(node, from, to - from, depth + 1);
      from = to;
    }
    if (rest <= 0) return;
    const small = parent.children.slice(shown);
    // Films and series; the seasons of a series are an order of their own, which ranges of size would take apart
    const bySizes = parent.key === "/movie" || parent.key === "/series";
    const many = bySizes && small.length > GROUPED_COUNT && rest > parent.bytes * GROUPED_SHARE;
    const groups = many ? bySize(parent, small, turn) : [];
    // One group alone would say no more than "the rest"
    for (const other of groups.length > 1 ? groups : [{ parent, nodes: small, bytes: rest }]) {
      const to = from + turn(other.bytes);
      arcs.push({ key: `${parent.key}/~${other.range?.from ?? ""}`, kind: parent.kind, depth, from, to, other });
      from = to;
    }
  };
  ring(level, 0, 1, 0);
  return arcs;
}

const point = (r: number, turn: number) =>
  `${(r * Math.sin(2 * Math.PI * turn)).toFixed(2)} ${(-r * Math.cos(2 * Math.PI * turn)).toFixed(2)}`;

const circle = (r: number) => `M 0 ${-r} A ${r} ${r} 0 1 1 0 ${r} A ${r} ${r} 0 1 1 0 ${-r} Z`;

/** The outline of a slice around 0,0, to be filled by the even-odd rule: a full ring is two circles. */
export function arcPath(inner: number, outer: number, from: number, to: number): string {
  if (to - from > 0.9999) return `${circle(outer)} ${circle(inner)}`;
  const large = to - from > 0.5 ? 1 : 0;
  return `M ${point(outer, from)} A ${outer} ${outer} 0 ${large} 1 ${point(outer, to)} L ${point(inner, to)} A ${inner} ${inner} 0 ${large} 0 ${point(inner, from)} Z`;
}

/**
 * How much of its kind's colour a slice has, in percent, by its place among its siblings (0 is the largest): paler by
 * rank and paler outwards, with every other one a step down, so that two neighbours never look alike.
 */
export const shade = (rank: number, depth: number) => Math.round((92 - Math.min(rank, 10) * 4 - (rank % 2) * 22) * [1, 0.85, 0.72][depth]!);

/** Height of a line of a label, and the room kept to the borders of the slice. */
export const LINE = 12;
const PAD = 2;

export type ArcLabel = { lines: string[]; x: number; y: number; rotate: number };

/**
 * What to write into a slice: level if it fits, else along the ring, else along the radius, never upside down and never
 * outside its borders. Of each direction the first of `candidates` (the fullest first) that fits; nothing is ever cut.
 */
export function arcLabel(
  candidates: string[][],
  inner: number,
  outer: number,
  from: number,
  to: number,
  measure: (text: string) => number,
): ArcLabel | undefined {
  const full = to - from > 0.9999;
  // A full ring has no middle of its own: the top of it
  const mid = full ? 0 : (from + to) / 2;
  const radius = (inner + outer) / 2;
  const angle = 2 * Math.PI * mid;
  const x = radius * Math.sin(angle);
  const y = -radius * Math.cos(angle);
  const upright = (deg: number) => ((((deg + 90) % 180) + 180) % 180) - 90;
  const inside = (px: number, py: number) => {
    const r = Math.hypot(px, py);
    if (r < inner + PAD || r > outer - PAD) return false;
    if (full) return true;
    const off = Math.abs(((Math.atan2(px, -py) / (2 * Math.PI) - mid + 1.5) % 1) - 0.5);
    return 2 * Math.PI * off <= Math.PI * (to - from) - Math.asin(PAD / r);
  };
  for (const rotate of [0, upright(mid * 360), upright(mid * 360 - 90)]) {
    const [cos, sin] = [Math.cos((rotate * Math.PI) / 180), Math.sin((rotate * Math.PI) / 180)];
    for (const lines of candidates) {
      const w = Math.max(...lines.map(measure)) / 2;
      const h = (lines.length * LINE) / 2;
      // Points all round the box: a side can dip into the hole while its corners do not
      const fits = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1].every((t) =>
        [
          [t * w, -h],
          [t * w, h],
          [-w, t * h],
          [w, t * h],
        ].every(([dx, dy]) => inside(x + dx! * cos - dy! * sin, y + dx! * sin + dy! * cos)),
      );
      if (fits) return { lines, x, y, rotate };
    }
  }
}

/** The ways to write a name with its size: with the size, alone, on two lines, abbreviated. */
export function labelCandidates(name: string, size?: string, short?: string): string[][] {
  const words = name.split(" ");
  const halves = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
  const balanced = halves.sort((a, b) => Math.max(...a.map((l) => l.length)) - Math.max(...b.map((l) => l.length)))[0];
  return [...(size ? [[name, size]] : []), [name], ...(balanced ? [balanced] : []), ...(short ? [[short]] : [])];
}
