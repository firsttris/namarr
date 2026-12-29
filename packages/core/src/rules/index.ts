import { sanitizeSegment } from "../formatter/sanitize.ts";
import { FILTERS } from "../formatter/template.ts";
import { msg } from "../i18n.ts";
import type { FileMeta } from "../metadata/index.ts";

/** Which part of the path a rule rewrites. */
export type RuleTarget = "name" | "extension" | "full";

type Base = { id?: string; enabled?: boolean; target?: RuleTarget };

export type Rule = Base &
  (
    | { type: "replace"; find: string; replace: string; regex?: boolean; caseSensitive?: boolean; all?: boolean }
    | { type: "insert"; text: string; position: "start" | "end" | number }
    | { type: "remove"; from: number; count?: number; fromEnd?: boolean }
    | { type: "case"; mode: "title" | "lower" | "upper" | "sentence" }
    | { type: "separators"; separator: string }
    | {
        type: "numbering";
        start?: number;
        step?: number;
        padding?: number;
        position?: "start" | "end";
        separator?: string;
        /** `name`: number in natural name order instead of list order. */
        sort?: "list" | "name";
      }
    | { type: "date"; source?: "mtime" | "birthtime"; format?: string; position?: "start" | "end"; separator?: string }
    | { type: "extension"; to?: string; case?: "lower" | "upper" }
    | { type: "transliterate"; stripDiacritics?: boolean }
    | { type: "cutAfter"; pattern: string; regex?: boolean; keepMatch?: boolean }
    /** Numbers in the name to at least `digits` digits: "Folge 5" → "Folge 05". */
    | { type: "pad"; digits: number }
    /** Bracketed parts away, dots and underscores to spaces, spaces tidied. */
    | { type: "cleanup"; brackets?: boolean; separators?: boolean; spaces?: boolean }
    /** Removes kinds of characters: digits, symbols (neither letter, digit nor space), a custom set. */
    | { type: "strip"; digits?: boolean; symbols?: boolean; chars?: string }
    /** Splits at `delimiter` and joins the parts by `pattern`: "$2 - $1". */
    | { type: "rearrange"; delimiter: string; pattern: string }
    /** New names from a list, one per file in list or name order; files past the list stay. */
    | { type: "list"; names: string[]; sort?: "list" | "name" }
    /**
     * Name from inside the file: `{date:YYYY-MM-DD}` (EXIF capture date, video creation time),
     * `{artist}`, `{title}`, `{album}`, `{track}`, … Files lacking a used value stay unchanged.
     */
    | { type: "metadata"; template: string; position?: "replace" | "start" | "end"; separator?: string }
  );

export type RuleEntry = {
  path: string;
  mtime?: Date;
  birthtime?: Date;
  /** Read only for stacks with a metadata rule (see `needsMetadata`). */
  meta?: FileMeta;
};

/** Whether the stack reads data from inside the files, which costs a file read per entry. */
export const needsMetadata = (rules: Rule[]) => rules.some((r) => r.type === "metadata" && r.enabled !== false);

export class RuleError extends Error {
  constructor(
    message: string,
    readonly ruleIndex: number,
  ) {
    super(message);
    this.name = "RuleError";
  }
}

type Parts = { dir: string; stem: string; ext: string };

/**
 * Only the last dot starts the extension, on purpose: rules work like ReNamer, so in
 * "Movie.de.srt" the stem is "Movie.de" and a rule may change the language tag. Media mode uses
 * the parser's splitExtension instead, which keeps ".de.srt" together.
 */
function split(path: string): Parts {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const base = path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return { dir, stem: base, ext: "" };
  return { dir, stem: base.slice(0, dot), ext: base.slice(dot + 1) };
}

const join = ({ dir, stem, ext }: Parts) => `${dir}${stem}${ext ? `.${ext}` : ""}`;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type Alternative = { atoms: ("fixed" | "optional" | "repeated")[]; text: string };

/**
 * Whether matching this pattern can take forever: a repeated group whose content is nothing but repetitions
 * ("(a+)+", "(\\w+\\s?)+") or offers the same twice ("(a|a)*"). Such a pattern tries every way of splitting a
 * name, and nothing can stop a match that runs, so it is refused before the first one.
 */
export function isRunawayPattern(source: string): boolean {
  const fresh = (): Alternative => ({ atoms: [], text: "" });
  const stack: Alternative[][] = [[fresh()]];
  const tokens = source.match(/\\.|\[(?:\\.|[^\]\\])*\]|\(\?(?::|=|!|<=|<!|<[^>]*>)|(?:[*+?]|\{\d+(?:,\d*)?\})\??|[\s\S]/g) ?? [];
  /** The group that was just closed, waiting to learn whether it is repeated. */
  let closed: Alternative[] | undefined;
  const flexible = (a: Alternative) => a.atoms.every((x) => x !== "fixed");
  for (const token of tokens) {
    const top = stack.at(-1)!;
    const current = top.at(-1)!;
    const quantifier = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??$/.test(token);
    if (quantifier) {
      const unbounded = /^[*+]|,\}/.test(token);
      if (closed && unbounded) {
        const repeats = closed.some((a) => flexible(a) && a.atoms.includes("repeated"));
        const twice = new Set(closed.map((a) => a.text)).size < closed.length;
        if (repeats || twice) return true;
      }
      const last = current.atoms.length - 1;
      if (last >= 0) current.atoms[last] = unbounded ? "repeated" : /^\?|^\{0/.test(token) ? "optional" : current.atoms[last]!;
      current.text += token;
      closed = undefined;
      continue;
    }
    closed = undefined;
    if (token.startsWith("(")) stack.push([fresh()]);
    else if (token === ")" && stack.length > 1) {
      closed = stack.pop()!;
      const parent = stack.at(-1)!.at(-1)!;
      // A group of nothing but repetitions is one itself
      const kind = closed.some((a) => flexible(a) && a.atoms.includes("repeated")) ? "repeated" : "fixed";
      parent.atoms.push(kind);
      parent.text += `(${closed.map((a) => a.text).join("|")})`;
    } else if (token === "|") top.push(fresh());
    else if (token !== "^" && token !== "$" && token !== "\\b" && token !== "\\B") {
      current.atoms.push("fixed");
      current.text += token;
    }
  }
  return false;
}

/** Matching that is slow without running away (many repetitions in a row) stops after this long. */
const TIME_LIMIT_MS = 5000;

function pattern(find: string, regex: boolean | undefined, flags: string, index: number): RegExp {
  if (regex && isRunawayPattern(find)) throw new RuleError(msg("rules_error_slowRegex"), index);
  try {
    return new RegExp(regex ? find : escapeRegex(find), flags);
  } catch (e) {
    throw new RuleError(msg("rules_error_invalidRegex", { error: (e as Error).message }), index);
  }
}

function formatDate(date: Date, format: string): string {
  const parts: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    MM: String(date.getMonth() + 1).padStart(2, "0"),
    DD: String(date.getDate()).padStart(2, "0"),
    HH: String(date.getHours()).padStart(2, "0"),
    mm: String(date.getMinutes()).padStart(2, "0"),
    ss: String(date.getSeconds()).padStart(2, "0"),
  };
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (t) => parts[t]!);
}

/** `{date:FORMAT}` and tag tokens filled from the file; undefined when a used value is missing. */
function fillMetadata(template: string, meta: FileMeta | undefined): string | undefined {
  let missing = false;
  const out = template.replace(/\{([a-z_.]+)(?::([^}]*))?\}/gi, (_, name: string, arg: string | undefined) => {
    const key = name.toLowerCase();
    let value: string | undefined;
    if (key === "date") value = meta?.taken ? formatDate(meta.taken, arg || "YYYY-MM-DD") : undefined;
    else if (key === "year") value = (meta?.tags.date ?? meta?.tags.year)?.slice(0, 4);
    else if (key === "track" || key === "disc") {
      // "3/12" → 03; the argument sets the digits (default 2 for tracks)
      const n = /\d+/.exec(meta?.tags[key] ?? "")?.[0];
      value = n === undefined ? undefined : n.padStart(Number(arg ?? (key === "track" ? 2 : 1)), "0");
    } else if (key === "albumartist") value = meta?.tags.album_artist ?? meta?.tags.albumartist;
    else value = meta?.tags[key];
    if (!value) missing = true;
    // Only slashes of the template make folders; one in a tag ("AC/DC") does not.
    return (value ?? "").replace(/[\\/]/g, "-");
  });
  return missing ? undefined : out;
}

function place(value: string, addition: string, position: "start" | "end", separator: string): string {
  return position === "start" ? `${addition}${separator}${value}` : `${value}${separator}${addition}`;
}

/** Applies one rule to one string. `index` is the entry's position, for numbering. */
function applyText(rule: Rule, value: string, entry: RuleEntry, index: number, ruleIndex: number): string {
  switch (rule.type) {
    case "replace": {
      if (!rule.find) return value;
      const flags = `${rule.all === false ? "" : "g"}${rule.caseSensitive ? "" : "i"}u`;
      const re = pattern(rule.find, rule.regex, flags, ruleIndex);
      // Plain text replaces literally; regex supports $1 groups.
      return rule.regex ? value.replace(re, rule.replace) : value.replace(re, () => rule.replace);
    }
    case "insert": {
      if (rule.position === "start") return rule.text + value;
      if (rule.position === "end") return value + rule.text;
      const chars = [...value];
      const at = Math.max(0, Math.min(chars.length, rule.position));
      return chars.slice(0, at).join("") + rule.text + chars.slice(at).join("");
    }
    case "remove": {
      const chars = [...value];
      const count = rule.count ?? chars.length;
      const from = rule.fromEnd ? Math.max(0, chars.length - rule.from - count) : rule.from;
      chars.splice(Math.max(0, from), Math.max(0, count));
      return chars.join("");
    }
    case "case":
      switch (rule.mode) {
        case "lower":
          return value.toLowerCase();
        case "upper":
          return value.toUpperCase();
        case "title":
          return FILTERS.title!(value.toLowerCase(), []);
        case "sentence":
          return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
      }
      return value;
    case "separators":
      return value
        .replace(/[\s._-]+/g, rule.separator)
        .replace(new RegExp(`^${escapeRegex(rule.separator)}+|${escapeRegex(rule.separator)}+$`, "g"), "");
    case "numbering": {
      const n = (rule.start ?? 1) + index * (rule.step ?? 1);
      const text = String(n).padStart(rule.padding ?? 0, "0");
      return place(value, text, rule.position ?? "start", rule.separator ?? " - ");
    }
    case "date": {
      const date = (rule.source === "birthtime" ? entry.birthtime : entry.mtime) ?? entry.mtime;
      if (!date) return value;
      return place(value, formatDate(date, rule.format ?? "YYYY-MM-DD"), rule.position ?? "start", rule.separator ?? " ");
    }
    case "extension":
      return value;
    case "transliterate":
      return rule.stripDiacritics === false ? value.replace(/[äöüÄÖÜß]/g, (c) => FILTERS.ascii!(c, [])) : FILTERS.ascii!(value, []);
    case "cutAfter": {
      if (!rule.pattern) return value;
      const m = pattern(rule.pattern, rule.regex, "iu", ruleIndex).exec(value);
      if (!m) return value;
      return value.slice(0, rule.keepMatch ? m.index + m[0].length : m.index).trimEnd();
    }
    case "pad":
      return value.replace(/\d+/g, (n) => n.padStart(Math.min(Math.max(rule.digits, 1), 10), "0"));
    case "cleanup": {
      let v = value;
      if (rule.brackets !== false) v = v.replace(/\s*(\[[^\]]*\]|\([^)]*\)|\{[^}]*\})/g, "");
      if (rule.separators) v = v.replace(/[._]+/g, " ");
      if (rule.spaces !== false) v = v.replace(/\s{2,}/g, " ").replace(/^[\s._-]+|[\s._-]+$/g, "");
      return v;
    }
    case "strip": {
      let v = value;
      if (rule.digits) v = v.replace(/\p{N}/gu, "");
      if (rule.symbols) v = v.replace(/[^\p{L}\p{N}\s]/gu, "");
      if (rule.chars) v = v.replace(new RegExp(`[${escapeRegex(rule.chars).replace(/-/g, "\\-")}]`, "gu"), "");
      return v;
    }
    case "rearrange": {
      if (!rule.delimiter) return value;
      const parts = value.split(rule.delimiter).map((p) => p.trim());
      return rule.pattern.replace(/\$(\d+)/g, (_, n: string) => (n === "0" ? value : (parts[Number(n) - 1] ?? "")));
    }
    case "list": {
      const name = rule.names[index]?.trim();
      return name || value;
    }
    case "metadata": {
      const filled = fillMetadata(rule.template, entry.meta);
      if (filled === undefined) return value;
      const position = rule.position ?? "replace";
      return position === "replace" ? filled : place(value, filled, position, rule.separator ?? " ");
    }
  }
}

function applyRule(rule: Rule, path: string, entry: RuleEntry, index: number, ruleIndex: number): string {
  const parts = split(path);
  if (rule.type === "extension") {
    let ext = rule.to !== undefined ? rule.to.replace(/^\./, "") : parts.ext;
    if (rule.case === "lower") ext = ext.toLowerCase();
    if (rule.case === "upper") ext = ext.toUpperCase();
    return join({ ...parts, ext });
  }
  const target = rule.target ?? "name";
  if (target === "full") return applyText(rule, path, entry, index, ruleIndex);
  // Name and extension rules never create folders, except a metadata template that asks for
  // them ("{artist}/{album}/{track} {title}"): those land below the file's folder.
  const folders = rule.type === "metadata" && target === "name";
  const text = (v: string) => {
    const out = applyText(rule, v, entry, index, ruleIndex);
    if (!folders) return out.replace(/[\\/]/g, "-");
    // Each folder is cleaned like a file name, so ".." or "Album: Live" cannot misbehave.
    const segments = out.split("/").filter((seg) => seg.trim());
    return segments.map((seg, k) => (k < segments.length - 1 ? sanitizeSegment(seg) : seg)).join("/");
  };
  if (target === "extension") return join({ ...parts, ext: text(parts.ext) });
  // An empty name would turn the extension into a hidden file name (".mkv").
  return join({ ...parts, stem: text(parts.stem) || "_" });
}

/**
 * Applies the rule stack to every entry and returns each intermediate step:
 * `steps[k][i]` is entry `i` after the first `k` rules, `steps[0]` the input.
 */
export function previewRules(entries: RuleEntry[], rules: Rule[]): string[][] {
  const steps: string[][] = [entries.map((e) => e.path)];
  const until = performance.now() + TIME_LIMIT_MS;
  rules.forEach((rule, ruleIndex) => {
    const prev = steps.at(-1)!;
    const order = (rule.type === "numbering" || rule.type === "list") && rule.sort === "name" ? nameOrder(prev) : undefined;
    const slow = "regex" in rule && rule.regex;
    steps.push(
      rule.enabled === false
        ? prev
        : prev.map((path, i) => {
            if (slow && performance.now() > until) throw new RuleError(msg("rules_error_slowRegex"), ruleIndex);
            return applyRule(rule, path, entries[i]!, order ? order[i]! : i, ruleIndex);
          }),
    );
  });
  return steps;
}

const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });

/** Position of each path in natural sort order (file2 before file10). */
function nameOrder(paths: string[]): number[] {
  const sorted = paths.map((p, i) => ({ p, i })).sort((a, b) => collator.compare(a.p, b.p));
  const rank: number[] = [];
  sorted.forEach(({ i }, r) => {
    rank[i] = r;
  });
  return rank;
}

export function applyRules(entries: RuleEntry[], rules: Rule[]): string[] {
  return previewRules(entries, rules).at(-1)!;
}

const CASE_LABEL = {
  title: "rules_caseTitle",
  sentence: "rules_caseSentence",
  lower: "rules_caseLower",
  upper: "rules_caseUpper",
} as const;

/** A separator as people read it: "space" for a blank, otherwise the character in quotes. */
const separatorLabel = (separator: string) => (separator === " " ? msg("rules_describe_space") : `"${separator}"`);

/** What the extension rule makes of the extension, as `applyRule` does: an empty `to` removes it. */
function extensionLabel(rule: Extract<Rule, { type: "extension" }>): string {
  if (rule.to === undefined) return rule.case ? msg(CASE_LABEL[rule.case]) : msg("rules_unchanged");
  const ext = rule.to.replace(/^\./, "");
  const cased = rule.case === "lower" ? ext.toLowerCase() : rule.case === "upper" ? ext.toUpperCase() : ext;
  return cased ? `.${cased}` : msg("rules_extensionRemoved");
}

/** Short label for the rule stack UI, in both languages (see `localize`). */
export function describeRule(rule: Rule): string {
  switch (rule.type) {
    case "replace":
      return msg("rules_describe_replace", { find: rule.find, replace: rule.replace });
    case "insert":
      return msg("rules_describe_insert", { text: rule.text });
    case "remove":
      return msg("rules_describe_delete", { from: rule.from });
    case "case":
      return msg("rules_describe_case", { mode: msg(CASE_LABEL[rule.mode]) });
    case "separators":
      return msg("rules_describe_separator", { separator: separatorLabel(rule.separator) });
    case "numbering":
      return msg("rules_describe_numbering", { start: rule.start ?? 1 });
    case "date":
      return msg("rules_describe_date", { format: rule.format ?? "YYYY-MM-DD" });
    case "extension":
      return msg("rules_describe_extension", { extension: extensionLabel(rule) });
    case "transliterate":
      return msg("rules_describe_transliterate");
    case "cutAfter":
      return msg("rules_describe_cut", { pattern: rule.pattern });
    case "pad":
      return msg("rules_describe_pad", { digits: rule.digits });
    case "cleanup":
      return msg("rules_describe_cleanup");
    case "strip":
      return msg("rules_describe_strip", {
        parts:
          [rule.digits && msg("rules_describe_digits"), rule.symbols && msg("rules_describe_symbols"), rule.chars && `"${rule.chars}"`]
            .filter(Boolean)
            .join(", ") || "–",
      });
    case "rearrange":
      return msg("rules_describe_rearrange", { delimiter: rule.delimiter, pattern: rule.pattern });
    case "list":
      return msg("rules_describe_list", { count: rule.names.length });
    case "metadata":
      return msg("rules_describe_metadata", { template: rule.template });
  }
}
