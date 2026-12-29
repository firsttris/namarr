import { msg } from "../i18n.ts";

/**
 * Template language, close to FileBot:
 *   {n} ({y})/{n} - {s00e00} - {t}
 *   {t|lower}  {n|replace:':':' -'}  {vf|default:'SD'}
 *   {?edition} [{edition}]{/}   {!t}Episode {e}{/}
 *   \{ and \} for literal braces (Plex: \{edition-{edition}\})
 */

export type Filter = { name: string; args: string[] };
export type Node =
  | { type: "text"; value: string; start: number }
  | { type: "token"; name: string; filters: Filter[]; start: number; end: number }
  | { type: "if"; name: string; negate: boolean; children: Node[]; start: number; end: number };

/** One stretch of a template as written; `body`: what stands between the braces. */
export type TemplateSegment = {
  type: "text" | "escape" | "token" | "if" | "end" | "bad";
  start: number;
  end: number;
  name?: string;
  negate?: boolean;
  filters?: Filter[];
};

export type ProblemCode =
  | "missingClose"
  | "unexpectedClose"
  | "endWithoutBlock"
  | "invalidCondition"
  | "unclosedBlock"
  | "invalidToken"
  | "unknownFilter"
  /** A token namarr does not know: it writes nothing. A warning, formats that have one keep working. */
  | "unknownToken";

export type Problem = {
  code: ProblemCode;
  start: number;
  end: number;
  /** The condition's name, the unknown token or filter, the body that cannot be read. */
  value?: string;
  /** For an unknown token: the one that was probably meant. */
  suggestion?: string;
};

export class TemplateError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(`${message} (Position ${position + 1})`);
    this.name = "TemplateError";
  }
}

export type Values = Record<string, string | number | undefined>;

type FilterFn = (value: string, args: string[]) => string;

const TRANSLIT: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };

export const FILTERS: Record<string, FilterFn> = {
  lower: (v) => v.toLowerCase(),
  upper: (v) => v.toUpperCase(),
  title: (v) => v.replace(/(^|[\s\-(])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase()),
  trim: (v) => v.trim(),
  replace: (v, [from = "", to = ""]) => (from ? v.split(from).join(to) : v),
  default: (v, [fallback = ""]) => (v === "" ? fallback : v),
  pad: (v, [width = "2"]) => (/^\d+$/.test(v) ? v.padStart(Number(width), "0") : v),
  truncate: (v, [max = "0"]) => (Number(max) > 0 ? [...v].slice(0, Number(max)).join("").trimEnd() : v),
  ascii: (v) =>
    v
      // macOS writes "ü" as u and a dot sign of its own.
      .normalize("NFC")
      .replace(/[äöüÄÖÜß]/g, (c) => TRANSLIT[c]!)
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, ""),
  space: (v, [sep = "."]) => v.replace(/\s+/g, sep),
  first: (v, [sep = " & "]) => v.split(sep)[0] ?? "",
};

export const TOKEN_NAMES = [
  "n",
  "y",
  "s",
  "e",
  "s00",
  "e00",
  "s00e00",
  "sxe",
  "t",
  "absolute",
  "abs",
  "d",
  "vf",
  "vc",
  "ac",
  "af",
  "hdr",
  "source",
  "group",
  "lang",
  "edition",
  "ext",
  "part",
  "id",
  "imdb",
  "tmdb",
  "tvdb",
  "rating",
  "collection",
  "genre",
  "genres",
  "director",
  "certification",
  "network",
  "provider",
  "orig",
  "kind",
  "artist",
  "albumartist",
  "album",
  "track",
  "disc",
  "discs",
  "title",
  "mbid",
] as const;

/** Cuts a template into its stretches and finds everything that is wrong with it, in the order it is written. */
export function scanTemplate(template: string): { segments: TemplateSegment[]; problems: Problem[] } {
  const segments: TemplateSegment[] = [];
  const problems: Problem[] = [];
  const open: TemplateSegment[] = [];
  const wrong = (segment: TemplateSegment, code: ProblemCode, value?: string, suggestion?: string) => {
    problems.push({ code, start: segment.start, end: segment.end, value, suggestion });
  };
  const add = (type: TemplateSegment["type"], start: number, end: number): TemplateSegment => {
    const segment: TemplateSegment = { type, start, end };
    segments.push(segment);
    return segment;
  };
  const unknown = (segment: TemplateSegment, name: string) => {
    if (!(TOKEN_NAMES as readonly string[]).includes(name)) wrong(segment, "unknownToken", name, closestToken(name));
  };

  let i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    if (ch === "\\" && (template[i + 1] === "{" || template[i + 1] === "}" || template[i + 1] === "\\")) {
      add("escape", i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "}") {
      wrong(add("bad", i, i + 1), "unexpectedClose");
      i++;
      continue;
    }
    if (ch !== "{") {
      const last = segments.at(-1);
      if (last?.type === "text" && last.end === i) last.end++;
      else add("text", i, i + 1);
      i++;
      continue;
    }
    const close = findClose(template, i + 1);
    if (close < 0) {
      wrong(add("bad", i, i + 1), "missingClose");
      i++;
      continue;
    }
    const body = template.slice(i + 1, close).trim();
    const segment = add("bad", i, close + 1);
    i = close + 1;
    if (body === "/") {
      segment.type = "end";
      if (!open.pop()) wrong(segment, "endWithoutBlock");
      continue;
    }
    if (body.startsWith("?") || body.startsWith("!")) {
      const name = body.slice(1).trim();
      if (!/^[a-z0-9]+$/i.test(name)) {
        wrong(segment, "invalidCondition", body);
        continue;
      }
      Object.assign(segment, { type: "if", name, negate: body[0] === "!" });
      open.push(segment);
      unknown(segment, name);
      continue;
    }
    const parts = splitOutside(body, "|");
    const name = parts.shift()!.trim();
    if (!/^[a-z0-9]+$/i.test(name)) {
      wrong(segment, "invalidToken", body);
      continue;
    }
    const filters = parts.map((raw) => {
      const [filterName = "", ...args] = splitOutside(raw.trim(), ":");
      return { name: filterName, args: args.map(unquote) };
    });
    Object.assign(segment, { type: "token", name, filters });
    for (const f of filters) if (!FILTERS[f.name]) wrong(segment, "unknownFilter", f.name);
    unknown(segment, name);
  }
  for (const segment of open) wrong(segment, "unclosedBlock", segment.name);
  return { segments, problems };
}

/** The token with the fewest letters to change, if only a few. */
function closestToken(name: string): string | undefined {
  const distance = (a: string, b: string) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let diagonal = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const above = row[j]!;
        row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
        diagonal = above;
      }
    }
    return row[b.length]!;
  };
  const lower = name.toLowerCase();
  const [best] = TOKEN_NAMES.map((t) => [distance(lower, t), t] as const).sort((a, b) => a[0] - b[0]);
  return best && best[0] <= Math.min(2, lower.length - 1) ? best[1] : undefined;
}

const PROBLEM_MESSAGES = {
  missingClose: () => msg("template_error_missingClose"),
  unexpectedClose: () => msg("template_error_unexpectedClose"),
  endWithoutBlock: () => msg("template_error_endWithoutBlock"),
  invalidCondition: (body: string) => msg("template_error_invalidCondition", { body }),
  unclosedBlock: (name: string) => msg("template_error_unclosedBlock", { name }),
  invalidToken: (body: string) => msg("template_error_invalidToken", { body }),
  unknownFilter: (filterName: string) => msg("template_error_unknownFilter", { filterName }),
};

/** The first mistake that makes a template unusable; an unknown token is none. */
export const firstError = (problems: Problem[]): Problem | undefined =>
  problems.filter((p) => p.code !== "unknownToken" && p.code !== "unclosedBlock").at(0) ??
  problems.findLast((p) => p.code === "unclosedBlock");

export function parseTemplate(template: string): Node[] {
  const { segments, problems } = scanTemplate(template);
  const error = firstError(problems);
  if (error && error.code !== "unknownToken") throw new TemplateError(PROBLEM_MESSAGES[error.code](error.value ?? ""), error.start);

  const root: Node[] = [];
  const stack: Extract<Node, { type: "if" }>[] = [];
  const current = () => stack.at(-1)?.children ?? root;
  const pushText = (value: string, at: number) => {
    const nodes = current();
    const last = nodes.at(-1);
    if (last?.type === "text") last.value += value;
    else nodes.push({ type: "text", value, start: at });
  };
  for (const segment of segments) {
    const { type, start, end } = segment;
    if (type === "text") pushText(template.slice(start, end), start);
    else if (type === "escape") pushText(template[start + 1]!, start);
    else if (type === "token") current().push({ type, name: segment.name!, filters: segment.filters!, start, end });
    else if (type === "if") {
      const node = { type, name: segment.name!, negate: segment.negate!, children: [], start, end };
      current().push(node);
      stack.push(node);
    } else if (type === "end") stack.pop()!.end = end;
  }
  return root;
}

/** Index of the matching `}`, skipping quoted filter arguments. */
function findClose(s: string, from: number): number {
  let quote: string | undefined;
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = undefined;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "}") return i;
    else if (c === "{") return -1;
  }
  return -1;
}

function splitOutside(s: string, sep: string): string[] {
  const out: string[] = [];
  let quote: string | undefined;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      cur += c;
      if (c === "\\" && i + 1 < s.length) cur += s[++i];
      else if (c === quote) quote = undefined;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function unquote(arg: string): string {
  const a = arg.trim();
  if (a.length >= 2 && (a[0] === "'" || a[0] === '"') && a.at(-1) === a[0]) {
    return a.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return a;
}

/** Path separators inside a value would create folders the template never asked for. */
function tokenValue(values: Values, name: string): string {
  const v = values[name];
  return v === undefined || v === null ? "" : String(v).replace(/[\\/]+/g, "-");
}

export type Visitor = {
  text(node: Extract<Node, { type: "text" }>): void;
  /** `value` after the filters; "" when there is nothing to write. */
  token(node: Extract<Node, { type: "token" }>, value: string): void;
  /** `used`: whether what stands in the block is written. */
  condition?(node: Extract<Node, { type: "if" }>, used: boolean): void;
};

/** The one walk through a template for one file. */
export function walk(nodes: Node[], values: Values, visit: Visitor): void {
  for (const node of nodes) {
    if (node.type === "text") visit.text(node);
    else if (node.type === "token")
      visit.token(
        node,
        node.filters.reduce((v, f) => FILTERS[f.name]!(v, f.args), tokenValue(values, node.name)),
      );
    else {
      const present = tokenValue(values, node.name) !== "";
      visit.condition?.(node, present !== node.negate);
      if (present !== node.negate) walk(node.children, values, visit);
    }
  }
}

export function renderNodes(nodes: Node[], values: Values): string {
  let out = "";
  walk(nodes, values, { text: (node) => (out += node.value), token: (_, value) => (out += value) });
  return out;
}

/** Templates read already: a job has one or two for thousands of files. */
const parsed = new Map<string, Node[]>();

export const render = (template: string, values: Values): string => renderNodes(parseOnce(template), values);

/** The tokens and conditions a template names; none for a broken one. */
export function tokensOf(template: string): Set<string> {
  const names = new Set<string>();
  const collect = (nodes: Node[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      names.add(node.name);
      if (node.type === "if") collect(node.children);
    }
  };
  try {
    collect(parseOnce(template));
  } catch {
    // Whoever renders it says what is wrong
  }
  return names;
}

export function parseOnce(template: string): Node[] {
  let nodes = parsed.get(template);
  if (!nodes) {
    nodes = parseTemplate(template);
    if (parsed.size >= 20) parsed.clear();
    parsed.set(template, nodes);
  }
  return nodes;
}
