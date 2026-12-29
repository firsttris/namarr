/**
 * Why a file gets its name: the pieces of the new name with the part of the template that wrote each, and where
 * every value was taken from. The name itself comes from `formatRich`, the run that `formatPath` is.
 */
import { splitExtension, type TracedField, traceName } from "../parser/index.ts";
import type { Parsed } from "../types.ts";
import { type FormatInput, type FormatOptions, formatRich, type Origin, traceValues } from "./index.ts";
import { sanitizeSegment } from "./sanitize.ts";
import { parseOnce, type Values, walk } from "./template.ts";

export type Piece = { text: string /** Position in the template; -1: the extension. */; start: number; token?: string };

/**
 * `name` and `folder`: what the parser read there; `media`: read from inside the file (media info, tags);
 * `read`: read from the file or its folders, the place is not known; `file`: the file itself (name, extension);
 * `source`: the metadata source; `fallback`: a filter of the template put it there.
 */
export type ValueSource = {
  from: "name" | "folder" | "media" | "read" | "file" | "source" | "fallback";
  /** The words of the file or folder name that say it. */
  quote?: string;
  /** `source`: its name, as `match.provider`. */
  provider?: string;
};

export type TokenRow = {
  type: "token";
  start: number;
  end: number;
  name: string;
  filters: string[];
  /** What stands in the new name for it; "" when there is nothing. */
  value: string;
  source?: ValueSource;
  /** The words of the file name the metadata source was asked for. */
  foundBy?: string;
  /** The value had to be changed for a file name. */
  changed?: "characters" | "shortened";
};

export type ConditionRow = { type: "if"; start: number; end: number; name: string; negate: boolean; used: boolean };

/** A stretch of the file name that was understood; positions in the name. */
export type NameMark = { start: number; end: number; field: TracedField | "track" };

export type Explanation = {
  path: string;
  pieces: Piece[];
  /** The tokens and conditions that count for this file, in the order of the template. */
  rows: (TokenRow | ConditionRow)[];
  /** Stretches of the template a condition leaves out. */
  unused: { start: number; end: number }[];
  values: Values;
  fileName: string;
  marks: NameMark[];
};

const TOKEN_FIELDS: Record<string, TracedField[]> = {
  n: ["title"],
  y: ["year"],
  s: ["season"],
  s00: ["season"],
  e: ["episode"],
  e00: ["episode"],
  s00e00: ["season", "episode"],
  sxe: ["season", "episode"],
  absolute: ["absolute"],
  abs: ["absolute"],
  d: ["date"],
  vf: ["resolution"],
  vc: ["videoCodec"],
  ac: ["audioCodec"],
  af: ["audioChannels"],
  hdr: ["hdr"],
  source: ["source"],
  group: ["group"],
  lang: ["languages"],
  edition: ["edition"],
  part: ["part"],
  imdb: ["ids"],
  tmdb: ["ids"],
  tvdb: ["ids"],
  mbid: ["ids"],
};

/** What ffprobe fills in where the name says nothing. */
const FROM_MEDIA = new Set<TracedField>(["resolution", "videoCodec"]);

function fieldOf(parsed: Parsed, field: TracedField, token: string): unknown {
  if (field === "ids") return parsed.ids?.[(token === "mbid" ? "musicbrainz" : token) as "imdb"];
  if (field === "episode") return parsed.episodes.length ? parsed.episodes.join() : undefined;
  if (field === "languages") return parsed.release.languages.length ? [...parsed.release.languages].sort().join() : undefined;
  if (field in parsed.release) return parsed.release[field as "resolution"];
  return parsed[field as "title"];
}

type Read = ReturnType<typeof traceName> & { name: string };
const read = (name: string): Read => ({ ...traceName(name), name });

/** The words of a name that say these fields: one stretch where only separators lie between them. */
function quoteOf({ name, marks }: Read, fields: TracedField[]): string | undefined {
  const found = marks.filter((m) => fields.includes(m.field as TracedField)).sort((a, b) => a.start - b.start);
  if (!found.length) return undefined;
  let [{ start, end }] = found as [(typeof found)[number]];
  const stretches: string[] = [];
  for (const mark of found.slice(1)) {
    if (/^[ ._-]*$/.test(name.slice(end, mark.start))) end = Math.max(end, mark.end);
    else if (mark.start >= end) {
      stretches.push(name.slice(start, end));
      ({ start, end } = mark);
    }
  }
  stretches.push(name.slice(start, end));
  return [...new Set(stretches)].join(", ");
}

/** Where the parser's value of these fields stands: the file's name, else the nearest folder that says the same. */
function locate(parsed: Parsed, token: string, fields: TracedField[], file: Read, folders: () => Read[]): ValueSource {
  const places = fields.map((field) => {
    const value = fieldOf(parsed, field, token);
    if (value === undefined) return undefined;
    const says = (r: Read) => fieldOf(r.parsed, field, token) === value;
    if (says(file)) return { from: "name" as const, read: file, field };
    const folder = folders().find(says);
    if (folder) return { from: "folder" as const, read: folder, field };
    return { from: FROM_MEDIA.has(field) ? ("media" as const) : ("read" as const), read: undefined, field };
  });
  const found = places.filter((p) => p !== undefined);
  const first = found[0];
  // Two places: neither is the whole answer
  if (!first || found.some((p) => p.from !== first.from || p.read !== first.read)) return { from: "read" };
  return { from: first.from, quote: first.read && quoteOf(first.read, fields) };
}

/** Music: tags are read from the file, what they lack from the names. */
function locateTrack(parsed: Parsed, token: string): ValueSource {
  const tags = parsed.music?.tags;
  const key = { artist: "artist", albumartist: "albumArtist", title: "title", track: "track", disc: "disc" }[token];
  const tag = key && (tags?.[key as "title"] ?? (token === "albumartist" ? tags?.artist : undefined));
  return { from: tag !== undefined ? "media" : "read" };
}

function sourceOf(
  input: FormatInput,
  token: string,
  origin: Origin | undefined,
  file: Read,
  folders: () => Read[],
): ValueSource | undefined {
  if (!origin) return undefined;
  if (origin === "file") return { from: "file" };
  if (origin === "source") return { from: "source", provider: input.match?.provider };
  if (input.match?.kind === "album") return locateTrack(input.parsed, token);
  const fields = TOKEN_FIELDS[token];
  return fields ? locate(input.parsed, token, fields, file, folders) : { from: "read" };
}

/** Marks in the name of a music file: the title and the number in front, where they stand there as read. */
function trackMarks(parsed: Parsed, fileName: string): NameMark[] {
  const { stem } = splitExtension(fileName);
  const marks: NameMark[] = [];
  const number = /^(?:\d[-.])?(\d{1,3})(?!\d)/.exec(stem);
  if (number && Number(number[1]) === (parsed.music?.tags.track ?? parsed.music?.names.track))
    marks.push({ field: "track", start: number[0].length - number[1]!.length, end: number[0].length });
  const title = parsed.music?.names.title ?? parsed.music?.tags.title;
  const at = title ? stem.lastIndexOf(title) : -1;
  if (at >= 0) marks.push({ field: "title", start: at, end: at + title!.length });
  return marks;
}

function nameMarks(parsed: Parsed, file: Read): NameMark[] {
  return file.marks.filter((mark) => {
    // Only what counted: a word the parser read but something else overruled is not marked
    const field = mark.field as TracedField;
    if (field === "ids") return true;
    const value = fieldOf(parsed, field, "");
    return value !== undefined && fieldOf(file.parsed, field, "") === value;
  });
}

const FORBIDDEN = /[\\/:?*"<>|]/;

/** How what stands in the name differs from the value: spaces alone are not worth a word. */
function changeOf(value: string, written: string, raw: string): TokenRow["changed"] {
  if (FORBIDDEN.test(raw)) return "characters";
  if (written === value.replace(/\s+/g, " ").trim()) return undefined;
  const whole = sanitizeSegment(value, { maxSegmentBytes: Number.POSITIVE_INFINITY });
  return written.length < whole.length && whole.startsWith(written) ? "shortened" : "characters";
}

/**
 * {@link formatRich} with its reasons. `path`: the file with its folders, to find what a folder name says.
 * Throws a TemplateError like `formatPath` for a broken template.
 */
export function explainName(template: string, input: FormatInput, path?: string, options: FormatOptions = {}): Explanation {
  const { values, origins } = traceValues(input);
  const out = formatRich(template, input, values, options);
  const fileName = input.original;
  const file = read(fileName);
  let dirs: Read[] | undefined;
  const folders = () =>
    (dirs ??= (path ?? "")
      .split(/[\\/]+/)
      .filter(Boolean)
      .slice(0, -1)
      .reverse()
      .map(read));

  const names = new Map<number, string>();
  const rows: Explanation["rows"] = [];
  const unused: Explanation["unused"] = [];
  walk(parseOnce(template), values, {
    text: () => {},
    condition: (node, used) => {
      rows.push({ type: "if", start: node.start, end: node.end, name: node.name, negate: node.negate, used });
      if (!used) unused.push({ start: node.start, end: node.end });
    },
    token: (node, shown) => {
      names.set(node.start, node.name);
      const raw = String(values[node.name] ?? "");
      let written = "";
      for (let i = 0; i < out.s.length; i++) if (out.t[i] === node.start) written += out.s[i];
      // A value that fills a folder of its own, or was cut in two by a filter, is still one
      const source: ValueSource | undefined = !shown
        ? undefined
        : raw
          ? sourceOf(input, node.name, origins[node.name], file, folders)
          : { from: "fallback" };
      rows.push({
        type: "token",
        start: node.start,
        end: node.end,
        name: node.name,
        filters: node.filters.map((f) => f.name),
        value: written,
        source,
        foundBy:
          source?.from === "source" && node.name === "n" && fieldOf(input.parsed, "title", "n") === file.parsed.title
            ? quoteOf(file, ["title"])
            : undefined,
        changed: shown ? changeOf(shown, written, raw) : undefined,
      });
    },
  });

  const pieces: Piece[] = [];
  for (let i = 0; i < out.s.length; i++) {
    const start = out.t[i]!;
    const last = pieces.at(-1);
    if (last?.start === start) last.text += out.s[i];
    else pieces.push({ text: out.s[i]!, start, token: names.get(start) });
  }
  return {
    path: out.s,
    pieces,
    rows,
    unused,
    values,
    fileName,
    marks: input.match?.kind === "album" ? trackMarks(input.parsed, fileName) : nameMarks(input.parsed, file),
  };
}
