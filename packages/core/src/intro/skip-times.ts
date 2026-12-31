/**
 * When the intro, the recap and the end credits of one film or episode run, from what is known about its file: chapters
 * in it, what the sound comparison heard, and IntroDB, in this order.
 */

export type SegmentKind = "intro" | "recap" | "credits";

/** Seconds from the start of the file. */
type Stretch = { start: number; end: number };

/** A chapter of the file whose name says what it is; `post-credits`: a scene during or after the end credits. */
export type SegmentChapter = Stretch & { kind: SegmentKind | "post-credits" };

export type HeardSegment = Stretch & { sure: boolean };

/** What IntroDB says about the film or episode: `intro`, `recap`, `outro` or `post-credits`, in seconds. */
export type IntroDbRow = { segment: string; start: number; end: number | null };

export type SkipSegment = Stretch & { source: "chapters" | "sound" | "introdb"; sure: boolean };

export type SkipTimes = {
  intro: SkipSegment | null;
  recap: SkipSegment | null;
  credits: SkipSegment | null;
  /** Something follows the end credits. */
  afterCredits: boolean;
};

export type SkipInput = {
  /** Of the file; unset: not read yet. */
  duration?: number;
  marks?: SegmentChapter[];
  heard?: { intro?: HeardSegment | null; credits?: HeardSegment | null };
  introdb?: IntroDbRow[];
};

export const NO_SKIP_TIMES: SkipTimes = { intro: null, recap: null, credits: null, afterCredits: false };

/** Intros and recaps outside of this are a mistake. */
const SHORTEST = 5;
const LONGEST = 300;
/** IntroDB's end of the credits this close to the end of the file: the same cut, so all its times fit. */
const SAME_CUT_BEFORE = 8;
const SAME_CUT_AFTER = 20;
/** More than this after the credits of a file is something of its own. */
const TRAILING = 5;

type Found = Omit<SkipSegment, "end"> & { end: number | null };

/** The stretch as it can be given out; null: it makes no sense for this file. */
function usable(kind: SegmentKind, { start, end, source, sure }: Found, duration?: number): SkipSegment | null {
  if (kind === "credits") {
    // Without the length nobody can tell where the second half begins
    if (!duration || start < duration / 2 || start >= duration) return null;
  } else {
    if (end === null || end - start < SHORTEST || end - start > LONGEST) return null;
    if (duration && start > duration / 2) return null;
  }
  const to = Math.min(end ?? duration!, duration ?? Number.POSITIVE_INFINITY);
  return to > start ? { start, end: to, source, sure } : null;
}

export function skipTimes({ duration, marks = [], heard, introdb = [] }: SkipInput): SkipTimes {
  const outro = introdb.find((r) => r.segment === "outro")?.end;
  const sameCut = Boolean(duration && outro && outro - duration >= -SAME_CUT_BEFORE && outro - duration <= SAME_CUT_AFTER);
  const first = (kind: SegmentKind): SkipSegment | null => {
    const sound = kind === "recap" ? undefined : heard?.[kind];
    const found: Found[] = [
      ...marks.filter((m) => m.kind === kind).map((m) => ({ start: m.start, end: m.end, source: "chapters" as const, sure: true })),
      ...(sound ? [{ ...sound, source: "sound" as const }] : []),
      ...introdb
        .filter((r) => r.segment === (kind === "credits" ? "outro" : kind))
        .map((r) => ({ start: r.start, end: r.end, source: "introdb" as const, sure: sameCut })),
    ];
    for (const one of found) {
      const segment = usable(kind, one, duration);
      if (segment) return segment;
    }
    return null;
  };
  const credits = first("credits");
  const trailing = Boolean(credits && credits.source !== "introdb" && duration! - credits.end > TRAILING);
  return {
    intro: first("intro"),
    recap: first("recap"),
    credits,
    afterCredits: trailing || marks.some((m) => m.kind === "post-credits") || introdb.some((r) => r.segment === "post-credits"),
  };
}
