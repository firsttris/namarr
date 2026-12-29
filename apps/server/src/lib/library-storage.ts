import { FORMATS, type Format } from "@namarr/core/convert/options";
import type { LeftOut } from "~/lib/library-savings";
import type { SpaceNode } from "~/lib/library-space";
import type { LibraryHealth, Saving, TrackSaving } from "~/server/library-health.server";

type Title = { id: number; title: string; kind: "movie" | "series"; health: LibraryHealth };
type Held = { files: number; bytes: number };

/** What the storage page knows about one film or one season. */
export type Part = Held & {
  title: Title;
  season: number | null;
  duplicateBytes: number;
  counted: number;
  formats: LibraryHealth["formats"];
  resolutions: LibraryHealth["resolutions"];
  left: LibraryHealth["left"];
  savings: Partial<Record<Format, Saving>>;
  sound?: TrackSaving;
};

/** By the key of the leaf in the chart that stands for it. */
export function partsOf(titles: Title[]): Map<string, Part> {
  const parts = new Map<string, Part>();
  for (const title of titles) {
    const { health } = title;
    const savings = FORMATS.map((format) => [format, new Map(health.savings[format].map((s) => [s.season, s]))] as const);
    const sounds = new Map(health.tracks.map((s) => [s.season, s]));
    const add = (key: string, season: number | null, about: Omit<Part, "title" | "season" | "savings" | "sound">) => {
      const own = Object.fromEntries(savings.map(([format, bySeason]) => [format, bySeason.get(season)]));
      parts.set(key, { ...about, title, season, savings: own, sound: sounds.get(season) });
    };
    if (title.kind === "movie") {
      const files = health.formats.reduce((n, f) => n + f.files, 0);
      add(`/movie/${title.id}`, null, { ...health, files });
    } else for (const season of health.seasons) add(`/series/${title.id}/${season.season}`, season.season, season);
  }
  return parts;
}

/** Everything that lies in a node of the chart. */
export function selection(node: SpaceNode, parts: Map<string, Part>): Part[] {
  const found: Part[] = [];
  const walk = (n: SpaceNode) => {
    const part = n.leaf && parts.get(n.key);
    if (part) found.push(part);
    for (const child of n.children) walk(child);
  };
  walk(node);
  return found;
}

export type Share = Held & { key: string };
export type Kept = Held & { reason: LeftOut; parts: Part[] };

function addTo(shares: Map<string, Share>, key: string, more: Held) {
  const share = shares.get(key);
  if (share) {
    share.files += more.files;
    share.bytes += more.bytes;
  } else shares.set(key, { key, files: more.files, bytes: more.bytes });
}

const bySize = <T extends Held>(list: Iterable<T>) => [...list].sort((a, b) => b.bytes - a.bytes);

/** The sums of a selection, for converting to `format`. */
export function tally(parts: Part[], format: Format) {
  const formats = new Map<string, Share>();
  const resolutions = new Map<string, Share>();
  const left = new Map<LeftOut, Kept>();
  const sums = { files: 0, counted: 0, bytes: 0, duplicates: 0, saved: 0, overlap: 0, sound: 0, soundUnknown: 0 };
  for (const part of parts) {
    sums.files += part.files;
    sums.counted += part.counted;
    sums.bytes += part.bytes;
    sums.duplicates += part.duplicateBytes;
    const saving = part.savings[format];
    if (saving) {
      sums.saved += saving.bytes - saving.estimate;
      sums.overlap += saving.overlap;
    }
    sums.sound += part.sound?.bytes ?? 0;
    sums.soundUnknown += part.sound?.unknown ?? 0;
    for (const f of part.formats) addTo(formats, f.codec, f);
    for (const r of part.resolutions) addTo(resolutions, r.resolution, r);
    for (const l of part.left) {
      const sum = left.get(l.reason) ?? { reason: l.reason, files: 0, bytes: 0, parts: [] };
      sum.files += l.files;
      sum.bytes += l.bytes;
      sum.parts.push(part);
      left.set(l.reason, sum);
    }
  }
  for (const kept of left.values()) kept.parts.sort((a, b) => b.bytes - a.bytes);
  return { ...sums, formats: bySize(formats.values()), resolutions: bySize(resolutions.values()), left: bySize(left.values()) };
}

export type Tally = ReturnType<typeof tally>;

const filesLeft = (left: Tally["left"], ...reasons: LeftOut[]) => left.reduce((n, l) => n + (reasons.includes(l.reason) ? l.files : 0), 0);

/** Before a single file was looked into, "0 B" would claim that there is nothing to gain. */
export const isKnown = ({ counted, left }: Pick<Tally, "counted" | "left">) => counted > filesLeft(left, "unread");

/**
 * What converting and removing sound tracks free each, as the chart and the lists say. What both of them would free is
 * taken off the total only.
 */
export function savable({ saved, sound, overlap, duplicates }: Pick<Tally, "saved" | "sound" | "overlap" | "duplicates">) {
  return { convert: saved, sound, total: duplicates + saved + sound - overlap };
}

/** The formats whose extra picture data converting would lose. */
export type Protected = Extract<LeftOut, "dv" | "hdr10plus">;

export type Verdict =
  | { kind: "saves"; bytes: number }
  | { kind: "protected"; reasons: Protected[] }
  | { kind: "unread" | "unestimated" | "fine" };

/** What converting a selection would do, in one word. */
export function verdict({ counted, saved, left }: Tally): Verdict {
  if (saved > 0) return { kind: "saves", bytes: saved };
  if (left.some((l) => l.reason === "unread")) return { kind: "unread" };
  const reasons = (["dv", "hdr10plus"] as const).filter((r) => left.some((l) => l.reason === r));
  if (reasons.length) return { kind: "protected", reasons };
  return { kind: counted && filesLeft(left, "damaged", "unknown") >= counted ? "unestimated" : "fine" };
}

/** Films or seasons that are worth converting, the largest saving first. */
export function worth(parts: Part[], kind: "movie" | "series", format: Format) {
  return parts
    .flatMap((part) => {
      const saving = part.title.kind === kind ? part.savings[format] : undefined;
      return saving ? [{ part, saving, saved: saving.bytes - saving.estimate }] : [];
    })
    .sort((a, b) => b.saved - a.saved);
}
