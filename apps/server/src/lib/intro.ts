import type { IntroPick, IntroRow } from "~/server/intro.server";

export type Kind = "intro" | "credits";
/** The two times as typed, and whether this is to be written. */
export type Draft = { from: string; to: string; ticked: boolean };

/** 62.4 → "1:02.4", 3600 → "1:00:00". */
export function clockText(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const s = Math.floor(tenths / 10);
  const two = (n: number) => String(n).padStart(2, "0");
  const min = Math.floor(s / 60) % 60;
  const rest = `${two(s % 60)}${tenths % 10 ? `.${tenths % 10}` : ""}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(min)}:${rest}` : `${min}:${rest}`;
}

/** "1:02.4", "1:00:00" or seconds; a comma counts as a point. Undefined: no time. */
export function parseClock(text: string): number | undefined {
  const match = /^(?:(?:(\d+):)?(\d{1,2}):(?=\d{2}(?:[.,]|$)))?(\d+(?:[.,]\d)?)$/.exec(text.trim());
  if (!match) return undefined;
  const [, h, min, s] = match;
  const seconds = Number(s!.replace(",", "."));
  if (min !== undefined && seconds >= 60) return undefined;
  return Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + seconds;
}

/** As the search left it: ticked only where it is sure. */
export function draftOf(row: IntroRow, kind: Kind): Draft {
  const found = row[kind];
  return found ? { from: clockText(found.start), to: clockText(found.end), ticked: found.sure } : { from: "", to: "", ticked: false };
}

const two = (n: number) => String(n).padStart(2, "0");

/** "S01E02", or "S01E01E02" for a file with two. */
export const episodeCode = ({ season, episode, episodeEnd }: IntroRow) =>
  `S${two(season)}E${two(episode)}${episodeEnd && episodeEnd > episode ? `E${two(episodeEnd)}` : ""}`;

/** The opening as typed reaches into the end credits that are to be written: only one of the two can be. */
export function overlapsCredits(row: IntroRow, draft: (kind: Kind) => Draft): boolean {
  const [intro, credits] = [draft("intro"), draft("credits")];
  const [end, from] = [parseClock(intro.to), parseClock(credits.from)];
  return credits.ticked && !row.scan?.keptCredits && end !== undefined && from !== undefined && end > from;
}

/** What of this row is to be written; undefined: nothing. */
export function pickOf(row: IntroRow, draft: (kind: Kind) => Draft): IntroPick | undefined {
  if (!row.scan || row.refused) return undefined;
  const stretch = (kind: Kind) => {
    if (kind === "intro" ? row.scan!.keptIntro : row.scan!.keptCredits) return undefined;
    const { from, to, ticked } = draft(kind);
    const [start, end] = [parseClock(from), parseClock(to)];
    if (!ticked || start === undefined || end === undefined || end - start < 1 || end > (row.duration ?? 0) + 0.5) return undefined;
    // What was not touched is the finding itself, to the tenth; an end typed past the last frame is the last frame
    return { start, end: Math.min(end, row.duration ?? end) };
  };
  const intro = overlapsCredits(row, draft) ? undefined : stretch("intro");
  const credits = stretch("credits");
  if (!intro && !credits) return undefined;
  return { fileId: row.fileId, ...(intro ? { intro } : {}), ...(credits ? { credits } : {}) };
}

/** A chapter of the file begins inside this stretch: a player may skip only up to it. */
export const isSplit = (starts: number[], start: number, end: number) => starts.some((s) => s > start + 1 && s < end - 1);
