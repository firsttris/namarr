import * as path from "node:path";
import { SUBTITLE_EXTENSIONS } from "../parser/index.ts";
import { LANGUAGE_NAMES } from "./index.ts";

/** The codes players and ffprobe use besides the two letters. */
export const CODES: Record<string, string> = {
  ...LANGUAGE_NAMES,
  nld: "nl", dut: "nl", por: "pt", pol: "pl", rus: "ru", tur: "tr", swe: "sv", dan: "da", fin: "fi", nor: "no", nob: "no", nb: "no", nno: "no", nn: "no",
  ces: "cs", cze: "cs", hun: "hu", kor: "ko", zho: "zh", chi: "zh", ara: "ar", ukr: "uk", ell: "el", gre: "el", ron: "ro", rum: "ro",
  heb: "he", tha: "th", vie: "vi", bul: "bg", hrv: "hr", srp: "sr", slk: "sk", slo: "sk", slv: "sl", est: "et", lav: "lv", lit: "lt",
  ind: "id", msa: "ms", may: "ms", isl: "is", ice: "is", cat: "ca", fas: "fa", per: "fa",
}; // biome-ignore format: a table

const FLAG = /^(?:forced|sdh|cc|hi|default|full)$/i;
const CODE = /^[a-z]{2}(?:-[a-z]{2})?$/;

/** `ger`, `German`, `de-DE` → `de`; a country stays only where it makes a difference (`pt-br`, `zh-tw`). */
function normal(language: string): string | undefined {
  const code = CODES[language.toLowerCase()] ?? language.toLowerCase();
  if (!CODE.test(code)) return undefined;
  return /^(?:pt|zh)-/.test(code) ? code : code.slice(0, 2);
}

/** Whoever made the file wrote it: anything else, of any length, is no language. */
const TAG = /^[a-z]{2,20}(?:-[a-z0-9]{1,8}){0,3}$/;

/** The language of a track inside a video; undefined when it names none. One without a short code stays as it is (`hin`). */
export function trackLanguage(language: string | undefined): string | undefined {
  const tag = language?.trim().toLowerCase();
  return !tag || !TAG.test(tag) || /^(?:und|unk|mis|mul|zxx|qaa)$/.test(tag) ? undefined : (normal(tag) ?? tag);
}

/** The languages of the subtitle files next to a video, `und` for one that names none; forced ones do not count. */
export function sidecarLanguages(video: string, names: string[]): string[] {
  const stem = `${fold(path.parse(video).name)}.`;
  const found = names.flatMap((n) => {
    const name = fold(n);
    if (!name.startsWith(stem)) return [];
    const tags = name.slice(stem.length).split(".");
    if (!SUBTITLE_EXTENSIONS.includes(tags.at(-1)!) || tags.includes("forced")) return [];
    return [subtitleLanguage(name.slice(stem.length - 1)) ?? "und"];
  });
  return [...new Set(found)];
}

/** The language a subtitle's suffix names (`.de.sdh.srt` → `de`); undefined without one, for a forced one and for any other file. */
export function subtitleLanguage(suffix: string): string | undefined {
  const tags = suffix.split(".").filter(Boolean);
  const ext = tags.pop()?.toLowerCase() ?? "";
  if (!SUBTITLE_EXTENSIONS.includes(ext) || tags.some((t) => /^forced$/i.test(t))) return undefined;
  const words = tags.filter((t) => !FLAG.test(t));
  return words.length === 1 ? normal(words[0]!) : undefined;
}

const covers = (has: string, wanted: string) => has === wanted || has === wanted.split("-")[0];
const fold = (s: string) => s.normalize("NFC").toLowerCase();

/**
 * Which of the wanted languages a video has no subtitle in. `names`: the files in its folder; `embedded`: the subtitles
 * inside it. Forced ones (only foreign parts) and those that name no language do not count.
 */
export function missingLanguages(
  video: string,
  names: string[],
  embedded: { language?: string; forced: boolean }[],
  wanted: string[],
): string[] {
  const stem = `${fold(path.parse(video).name)}.`;
  const there = [
    ...names.filter((n) => fold(n).startsWith(stem)).map((n) => subtitleLanguage(fold(n).slice(stem.length - 1))),
    ...embedded.map((s) => (s.forced || !s.language ? undefined : normal(s.language))),
  ];
  return wanted.filter((w) => !there.some((has) => has && covers(has, w)));
}
