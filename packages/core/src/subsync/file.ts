/**
 * Subtitle files (SRT, WebVTT, ASS/SSA) read and written so that only the times change. The bytes are never decoded
 * and encoded again: a time is pure ASCII, so everything else (encoding, line ends, styles, broken blocks) stays.
 */

export const RETIMABLE_EXTENSIONS = ["srt", "vtt", "ass", "ssa"] as const;

/** More than any real subtitle; a bigger file is something else. */
export const MAX_SUBTITLE_BYTES = 10 * 1024 * 1024;

/** `new = old * scale + offsetMs`. */
export type Shift = { offsetMs: number; scale: number };

/** `sign`: an ASS line that is a picture or a flash on screen, not something said. */
export type Cue = { start: number; end: number; text: string; sign?: boolean };

type Kind = "srt" | "vtt" | "ass";

/** A time in the file: where it stands and how it is written. */
type Stamp = {
  at: number;
  length: number;
  ms: number;
  hourWidth: number;
  minuteWidth: number;
  secondWidth: number;
  separator: string;
  digits: number;
};

type Parsed = {
  /** One character per byte, or per code unit of UTF-16: `at` of a stamp is an index into this. */
  text: string;
  utf16?: "le" | "be";
  stamps: Stamp[];
  /** Cues with a start and an end stamp; `raw` is the text as it lies in the file. */
  cues: { start: number; end: number; raw: string }[];
};

export const kindOf = (name: string): Kind | undefined => {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "srt" ? "srt" : ext === "vtt" ? "vtt" : ext === "ass" || ext === "ssa" ? "ass" : undefined;
};

function units(data: Uint8Array): { text: string; utf16?: "le" | "be"; start: number } {
  const le = data[0] === 0xff && data[1] === 0xfe;
  const be = data[0] === 0xfe && data[1] === 0xff;
  if (le || be) {
    let text = "";
    // By hand: a lone surrogate must survive
    const codes: number[] = [];
    for (let i = 2; i + 1 < data.length; i += 2) {
      codes.push(le ? data[i]! | (data[i + 1]! << 8) : (data[i]! << 8) | data[i + 1]!);
      if (codes.length === 8192) text += String.fromCharCode(...codes.splice(0));
    }
    return { text: text + String.fromCharCode(...codes), utf16: le ? "le" : "be", start: 0 };
  }
  const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");
  return { text, start: text.startsWith("\xef\xbb\xbf") ? 3 : 0 };
}

/** The characters of a slice, as the viewer reads them: UTF-8, else Windows-1252 (the usual case for old files). */
function readable(raw: string, utf16: boolean): string {
  if (utf16) return raw;
  const bytes = Buffer.from(raw, "latin1");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const LINE = /([^\r\n]*)(\r\n|\r|\n|$)/g;

function* linesOf(text: string, from: number): Generator<{ line: string; at: number; next: number }> {
  LINE.lastIndex = from;
  for (let m = LINE.exec(text); m && (m[0] || m.index < text.length); m = LINE.exec(text)) {
    const next = LINE.lastIndex;
    yield { line: m[1]!, at: m.index, next };
    if (!m[2]) break;
    LINE.lastIndex = next;
  }
}

/** `h:mm:ss,fff`; hours may be left out (WebVTT). */
const TIME = String.raw`(?:(\d{1,4}):)?(\d{1,2}):(\d{1,2})([,.])(\d{1,3})`;
const ARROW_LINE = new RegExp(`^([ \\t]*)(${TIME})([ \\t]*-->[ \\t]*)(${TIME})`, "d");
const WHOLE_TIME = new RegExp(`^${TIME}$`);
const INLINE_TIME = /<((?:\d{1,4}:)?\d{2}:\d{2}\.\d{3})>/g;

function stamp(written: string, at: number): Stamp | undefined {
  const m = WHOLE_TIME.exec(written);
  if (!m) return undefined;
  const [, h, min, s, separator, fraction] = m as unknown as [string, string | undefined, string, string, string, string];
  return {
    at,
    length: written.length,
    ms: (Number(h ?? 0) * 3600 + Number(min) * 60 + Number(s)) * 1000 + Number(fraction.padEnd(3, "0")),
    hourWidth: h?.length ?? 0,
    minuteWidth: min.length,
    secondWidth: s.length,
    separator,
    digits: fraction.length,
  };
}

function parseArrowed(found: Parsed, from: number, vtt: boolean): void {
  let cue: { start: number; end: number; lines: string[] } | undefined;
  let skipping = false;
  let blank = true;
  const close = () => {
    if (!cue) return;
    // The number of the next cue is not text of this one
    if (!vtt && /^\s*\d+\s*$/.test(cue.lines.at(-1) ?? "")) cue.lines.pop();
    found.cues.push({ start: cue.start, end: cue.end, raw: cue.lines.join("\n") });
    cue = undefined;
  };
  for (const { line, at } of linesOf(found.text, from)) {
    const empty = !line.trim();
    if (empty) {
      close();
      skipping = false;
    } else if (vtt && blank && /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(line)) skipping = true;
    else if (!skipping) {
      const m = ARROW_LINE.exec(line);
      const start = m && stamp(m[2]!, at + m.indices![2]![0]);
      const end = m && stamp(m[9]!, at + m.indices![9]![0]);
      if (start && end) {
        close();
        found.stamps.push(start, end);
        cue = { start: found.stamps.length - 2, end: found.stamps.length - 1, lines: [] };
      } else if (cue) {
        cue.lines.push(line);
        // Karaoke times inside the text move with their cue
        if (vtt)
          for (const t of line.matchAll(INLINE_TIME)) {
            const inline = stamp(t[1]!, at + t.index + 1);
            if (inline) found.stamps.push(inline);
          }
      }
    }
    blank = empty;
  }
  close();
}

function parseAss(found: Parsed, from: number): void {
  let events = false;
  let startField = 1;
  let endField = 2;
  let fields = 10;
  for (const { line, at } of linesOf(found.text, from)) {
    const section = /^\s*\[(.*)\]\s*$/.exec(line);
    if (section) events = section[1]!.toLowerCase() === "events";
    if (!events) continue;
    const head = /^(Format|Dialogue|Comment)\s*:/i.exec(line);
    if (!head) continue;
    const kind = head[1]!.toLowerCase();
    if (kind === "format") {
      const names = line.slice(head[0].length).split(",").map((n) => n.trim().toLowerCase()); // biome-ignore format: short
      if (names.includes("start") && names.includes("end")) {
        [startField, endField, fields] = [names.indexOf("start"), names.indexOf("end"), names.length];
      }
      continue;
    }
    const values: { value: string; at: number }[] = [];
    let pos = head[0].length;
    // The text is last and may hold commas
    while (values.length < fields - 1) {
      const comma = line.indexOf(",", pos);
      if (comma < 0) break;
      values.push({ value: line.slice(pos, comma), at: at + pos });
      pos = comma + 1;
    }
    const time = (field: number) => {
      const v = values[field];
      if (!v) return undefined;
      const lead = v.value.length - v.value.trimStart().length;
      return stamp(v.value.trim(), v.at + lead);
    };
    const start = time(startField);
    const end = time(endField);
    if (!start || !end) continue;
    found.stamps.push(start, end);
    if (kind === "dialogue") found.cues.push({ start: found.stamps.length - 2, end: found.stamps.length - 1, raw: line.slice(pos) });
  }
}

function parse(name: string, data: Uint8Array): Parsed | undefined {
  const kind = kindOf(name);
  if (!kind || data.length > MAX_SUBTITLE_BYTES) return undefined;
  const { text, utf16, start } = units(data);
  const found: Parsed = { text, utf16, stamps: [], cues: [] };
  if (kind === "ass") parseAss(found, start);
  else parseArrowed(found, start, kind === "vtt");
  return found;
}

const plain = (raw: string) =>
  raw
    .replace(/\{[^{}]*\}/g, "")
    .replace(/<[^<>\n]*>/g, "")
    .replace(/\\[Nnh]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Placed or drawn (`\pos`, `\p1`), or too short to be read along. */
const isSign = (raw: string, ms: number) => ms < 200 || /\\(?:pos\s*\(|p[1-9])/.test(raw);

/** The cues of a file in the order of their start; undefined for a kind namarr does not read. */
export function readCues(name: string, data: Uint8Array): Cue[] | undefined {
  const found = parse(name, data);
  const ass = kindOf(name) === "ass";
  return found?.cues
    .map((c) => {
      const [start, end] = [found.stamps[c.start]!.ms, found.stamps[c.end]!.ms];
      const cue: Cue = { start, end, text: plain(readable(c.raw, Boolean(found.utf16))) };
      return ass && isSign(c.raw, end - start) ? { ...cue, sign: true } : cue;
    })
    .sort((a, b) => a.start - b.start);
}

export const shiftTime = (ms: number, { offsetMs, scale }: Shift) => Math.max(0, Math.round(ms * scale + offsetMs));

function written(ms: number, s: Stamp): string {
  // Rounded to what the file can say, then split
  const unit = 10 ** (3 - s.digits);
  const t = Math.round(ms / unit) * unit;
  const two = (n: number, width: number) => String(n).padStart(width, "0");
  const hours = Math.floor(t / 3_600_000);
  const lead = s.hourWidth || hours ? `${two(hours, s.hourWidth || 2)}:` : "";
  const fraction = two(t % 1000, 3).slice(0, s.digits);
  return `${lead}${two(Math.floor(t / 60_000) % 60, s.minuteWidth)}:${two(Math.floor(t / 1000) % 60, s.secondWidth)}${s.separator}${fraction}`;
}

/** The same file with other times; the very same bytes when nothing changes, undefined for a file without times. */
export function retime(name: string, data: Uint8Array, shift: Shift): Uint8Array | undefined {
  const found = parse(name, data);
  if (!found?.stamps.length || !Number.isFinite(shift.offsetMs) || !(shift.scale > 0)) return undefined;
  if (shift.offsetMs === 0 && shift.scale === 1) return data;
  const parts: string[] = [];
  let from = 0;
  for (const s of [...found.stamps].sort((a, b) => a.at - b.at)) {
    parts.push(found.text.slice(from, s.at), written(shiftTime(s.ms, shift), s));
    from = s.at + s.length;
  }
  parts.push(found.text.slice(from));
  const text = parts.join("");
  if (!found.utf16) return Buffer.from(text, "latin1");
  const out = Buffer.alloc(2 + text.length * 2);
  const le = found.utf16 === "le";
  out.writeUInt8(le ? 0xff : 0xfe, 0);
  out.writeUInt8(le ? 0xfe : 0xff, 1);
  for (let i = 0; i < text.length; i++) out[le ? "writeUInt16LE" : "writeUInt16BE"](text.charCodeAt(i), 2 + i * 2);
  // A half character at the very end stays
  return data.length % 2 ? Buffer.concat([out, data.subarray(data.length - 1)]) : out;
}

const vttTime = (ms: number) => {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(ms / 3_600_000))}:${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}`;
};

/** WebVTT for the browser player; `from`: seconds at which the played stream begins. */
export function toVtt(cues: Cue[], shift: Shift, from = 0): string {
  const out = ["WEBVTT", ""];
  for (const cue of cues) {
    const start = shiftTime(cue.start, shift) - Math.round(from * 1000);
    const end = shiftTime(cue.end, shift) - Math.round(from * 1000);
    if (end <= 0 || end <= start || !cue.text) continue;
    const text = cue.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    out.push(`${vttTime(Math.max(0, start))} --> ${vttTime(end)}`, text, "");
  }
  return out.join("\n");
}
