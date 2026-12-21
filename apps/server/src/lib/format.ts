import { localeOf } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

/** Numbers and percentages in the viewer's language: "1.234" and "90 %" in German, "1,234" and "90%" in English. */
export const num = (n: number, locale = localeOf()) => new Intl.NumberFormat(locale).format(n);
export const pct = (n: number, locale = localeOf()) =>
  new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(n);

export function ago(date: Date | string | number | null | undefined, now = Date.now()): string {
  if (!date) return m.time_never();
  const s = Math.max(0, Math.round((now - new Date(date).getTime()) / 1000));
  if (s < 60) return m.time_justNow();
  if (s < 3600) return m.time_minutes({ n: Math.round(s / 60) });
  if (s < 86400) return m.time_hours({ n: Math.round(s / 3600) });
  return m.time_days({ n: Math.round(s / 86400) });
}

export function greeting(hour = new Date().getHours()): string {
  if (hour < 11) return m.time_greetingMorning();
  if (hour < 18) return m.time_greetingDay();
  return m.time_greetingEvening();
}

/** Splits a target path into folder part and file name, for the two-tone rendering. */
export function splitTarget(target: string, roots: (string | null | undefined)[]): { dir: string; file: string } {
  // The deepest folder the target lies in (a job can have one for movies and one for series).
  const root = roots
    .filter((r): r is string => Boolean(r) && target.startsWith(r!.endsWith("/") ? r! : `${r}/`))
    .sort((a, b) => b.length - a.length)[0];
  let rel = target;
  if (root) rel = target.slice(root.length).replace(/^\/+/, "");
  const slash = rel.lastIndexOf("/");
  return slash < 0 ? { dir: "", file: rel } : { dir: rel.slice(0, slash + 1), file: rel.slice(slash + 1) };
}

const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "");

type Seg = { text: string; changed: boolean };

function pushSeg(out: Seg[], text: string, changed: boolean) {
  const last = out.at(-1);
  if (last && last.changed === changed) last.text += text;
  else out.push({ text, changed });
}

/**
 * Character-exact difference of two names (longest common subsequence): what a rule removed from
 * the old name and what it put into the new one, case and spaces included ("scan_1.PDF" →
 * "Scan 1.pdf"). For rule mode, where every character counts; media mode keeps `diffWords`.
 */
export function diffChars(oldName: string, newName: string): { old: Seg[]; new: Seg[] } {
  const a = [...oldName];
  const b = [...newName];
  // lcs[i][j]: length of the common subsequence of a[i..] and b[j..]
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out = { old: [] as Seg[], new: [] as Seg[] };
  const walk = { i: 0, j: 0 };
  while (walk.i < a.length || walk.j < b.length) {
    const { i, j } = walk;
    if (i < a.length && j < b.length && a[i] === b[j]) {
      pushSeg(out.old, a[i]!, false);
      pushSeg(out.new, b[j]!, false);
      walk.i++;
      walk.j++;
    } else if (j < b.length && (i >= a.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      pushSeg(out.new, b[j]!, true);
      walk.j++;
    } else {
      pushSeg(out.old, a[i]!, true);
      walk.i++;
    }
  }
  return out;
}

/**
 * Marks the words of the new name that do not appear in the old one: what the rename adds
 * (episode titles, years, S01E12). Returns segments for rendering.
 */
export function diffWords(oldName: string, newName: string): { text: string; added: boolean }[] {
  const known = new Set(
    oldName
      .split(/[\s._\-()[\]]+/)
      .map(norm)
      .filter(Boolean),
  );
  const parts = newName.split(/(\s+|[._\-()[\],]+)/).filter((p) => p !== "");
  const out: { text: string; added: boolean }[] = [];
  for (const p of parts) {
    const n = norm(p);
    const added = n !== "" && !known.has(n) && !/^(mkv|mp4|avi|srt|season|staffel)$/.test(n);
    const last = out.at(-1);
    if (last && (last.added === added || n === "")) last.text += p;
    else out.push({ text: p, added });
  }
  return out;
}
