import { concat, nfc, type Rich, replace, rich, slice, split, trimEnd, trimStart } from "./rich.ts";

export type SanitizeTarget = "windows" | "posix";

export type SanitizeOptions = {
  /** `windows` is the safe default: SMB shares and most NAS clients follow its rules. */
  target?: SanitizeTarget;
  /** Max bytes per path segment (UTF-8). Most file systems allow 255. */
  maxSegmentBytes?: number;
};

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we strip
const CONTROL = /[\u0000-\u001f\u007f]/g;

const utf8 = new TextEncoder();
const byteLength = (s: string) => utf8.encode(s).length;

/** How many characters of `s` fit into `max` UTF-8 bytes without splitting a code point. */
function fitting(s: string, max: number): number {
  if (byteLength(s) <= max) return s.length;
  let out = "";
  for (const ch of s) {
    if (byteLength(out + ch) > max) break;
    out += ch;
  }
  return out.length;
}

const cut = (r: Rich, pattern: RegExp) => replace(r, pattern, "");

/** {@link sanitizeSegment} for a text that keeps track of where it comes from. */
export function sanitizeRichSegment(segment: Rich, options: SanitizeOptions = {}): Rich {
  const target = options.target ?? "windows";
  const max = options.maxSegmentBytes ?? 255;
  let s = cut(nfc(segment), CONTROL);
  if (target === "windows") {
    s = replace(s, /\s*:\s*/g, " - ");
    s = replace(s, /"/g, "'");
    s = cut(s, /[<>|?*]/g);
    s = replace(s, /[\\/]/g, "-");
  } else {
    s = replace(s, /\//g, "-");
  }
  s = trimEnd(trimStart(replace(s, /\s+/g, " ")));
  if (target === "windows") s = cut(s, /[. ]+$/g);
  if (s.s === "." || s.s === "..") s = rich("_", s.t[0]);
  if (!s.s) s = rich("_", segment.t[0]);
  if (target === "windows" && WINDOWS_RESERVED.test(s.s)) s = concat(s, rich("_", s.t.at(-1)));

  if (byteLength(s.s) > max) {
    const dot = s.s.lastIndexOf(".");
    const ext = slice(s, dot > 0 && s.s.length - dot <= 16 ? dot : s.s.length);
    const name = slice(s, 0, s.s.length - ext.s.length);
    s = concat(trimEnd(slice(name, 0, fitting(name.s, max - byteLength(ext.s)))), ext);
    if (target === "windows") {
      const shorter = cut(s, /[. ]+$/g);
      s = shorter.s ? shorter : rich("_", s.t[0]);
    }
  }
  return s;
}

/** Makes one path segment (a folder or file name) valid. Never returns an empty string. */
export const sanitizeSegment = (segment: string, options: SanitizeOptions = {}): string => sanitizeRichSegment(rich(segment), options).s;

/** {@link sanitizePath} for a text that keeps track of where it comes from. */
export function sanitizeRichPath(path: Rich, options: SanitizeOptions = {}): Rich {
  const out: Rich[] = [];
  // Every second entry is the separator itself
  const parts = split(path, /([\\/]+)/);
  for (let i = 0; i < parts.length; i += 2) {
    if (!parts[i]!.s.trim()) continue;
    if (out.length) out.push(rich("/", parts[i - 1]!.t[0]));
    out.push(sanitizeRichSegment(parts[i]!, options));
  }
  return concat(...out);
}

/** Sanitizes each segment of a relative path. Empty segments collapse; `..` cannot escape. */
export const sanitizePath = (path: string, options: SanitizeOptions = {}): string => sanitizeRichPath(rich(path), options).s;
