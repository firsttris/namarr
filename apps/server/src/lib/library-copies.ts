import { type Health, lacks } from "~/lib/library-health";

/** Trailers and other extras next to a movie, as Plex and Jellyfin name them. */
const EXTRA = /-(?:trailer|sample|scene|clip|interview|behindthescenes|deleted|deletedscene|featurette|short)\.[^.]+$/i;
const EXTRA_DIR =
  /(?:^|\/)(?:trailers|samples|scenes|clips|interviews|behind the scenes|deleted scenes|featurettes|shorts|extras)\/[^/]+$/i;
export const isExtra = (file: string) => EXTRA.test(file) || EXTRA_DIR.test(file);

type Copy = {
  id: number;
  path: string;
  season: number | null;
  episode: number | null;
  episodeEnd: number | null;
  episodes: string[] | null;
  part: number | null;
  edition: string | null;
  media: { problem?: string } | null;
  /** What the file check says, where it was read. */
  check?: { state: string | null } | null;
};

export const episodeKey = (season: number | null, episode: number | null) => `${season ?? ""}x${episode ?? ""}`;

/** `S01E01E02` → 1x1, 1x2; a movie is its own only one. */
export function episodesOf(f: Pick<Copy, "season" | "episode" | "episodeEnd" | "episodes">): string[] {
  if (f.episodes) return f.episodes;
  const first = f.episode;
  if (first === null) return [episodeKey(f.season, null)];
  return Array.from({ length: Math.max(1, (f.episodeEnd ?? first) - first + 1) }, (_, i) => episodeKey(f.season, first + i));
}

/** Those that are in it for sure: of a file stored without its list, what is between the first and the last may be missing. */
const sureOf = (f: Copy) =>
  f.episodes ?? [episodeKey(f.season, f.episode), ...(f.episodeEnd === null ? [] : [episodeKey(f.season, f.episodeEnd)])];

/** Parts and editions are no copies of each other, and a trailer is none of the movie. */
const isSame = (a: Copy, b: Copy) =>
  a.id !== b.id &&
  (a.episode === null) === (b.episode === null) &&
  (a.part ?? null) === (b.part ?? null) &&
  (a.edition ?? null) === (b.edition ?? null) &&
  !(a.season === null && (isExtra(a.path) || isExtra(b.path)));

/** Whether everything in it is in other files too. */
const isCovered = (f: Copy, others: Copy[]) => {
  const there = others.filter((o) => isSame(f, o)).flatMap(sureOf);
  return episodesOf(f).every((e) => there.includes(e));
};

/** Damaged or unreadable for sure by the file check; a shaky read is not. */
export const isBroken = (f: { check?: { state: string | null } | null }) => f.check?.state === "damaged" || f.check?.state === "unreadable";

/**
 * Whether it can go: a damaged file does not stand in for a whole one. `long`: files that run a multiple of their
 * episode's time and may hold something else; nothing goes because of such a doubt, so they and the others never stand
 * in for each other.
 */
export const isSpare = (f: Copy, files: Copy[], long: number[] = []): boolean => {
  const bad = (o: Copy) => Boolean(o.media?.problem) || isBroken(o);
  return isCovered(
    f,
    files.filter((o) => (!bad(o) || bad(f)) && long.includes(o.id) === long.includes(f.id)),
  );
};

export const hasCopies = (files: Copy[]) => files.some((f) => isSpare(f, files));

type Rated = Copy & Health & { size: number };
const audioOf = (f: Rated) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))].sort();
const lines = (f: Rated) => Number.parseInt(f.media?.resolution ?? f.quality ?? "0", 10) || 0;

/** Of several files for the same thing the one to keep first: whole, in the language, the most lines, the largest. */
export function bestFirst<F extends Rated>(
  files: F[],
  language: string,
  tooShort: Record<number, number>,
  /** Files that run a multiple of their episode's time: they may hold something else. */
  long: number[] = [],
) {
  const isWhole = (f: F) => !f.media?.problem && !tooShort[f.id] && !isBroken(f);
  const rank = (f: F) => [
    f.season === null && isExtra(f.path) ? 0 : 1,
    isWhole(f) ? 1 : 0,
    long.includes(f.id) ? 0 : 1,
    audioOf(f).length && lacks(audioOf(f), language) ? 0 : 1,
    lines(f),
  ];
  const compare = (a: F, b: F) => {
    const [x, y] = [rank(a), rank(b)];
    return x.map((n, i) => y[i]! - n).find((n) => n !== 0) ?? 0;
  };
  /** The one to keep for sure: any of its copies could go, all were looked into, and more than the size speaks for it. */
  const isBest = (f: F) => {
    const copies = files.filter((o) => isSame(f, o) && episodesOf(o).some((e) => episodesOf(f).includes(e)));
    return (
      copies.length > 0 &&
      isWhole(f) &&
      // Next to a file that may hold something else nobody says which one can go
      ![f, ...copies].some((o) => long.includes(o.id)) &&
      [f, ...copies].every((o) => o.media && isCovered(o, files) && (lines(o) > 0 || !isWhole(o))) &&
      (audioOf(f).includes(language) || copies.every((o) => audioOf(o).join() === audioOf(f).join())) &&
      copies.every((o) => compare(f, o) < 0)
    );
  };
  return { files: [...files].sort((a, b) => compare(a, b) || b.size - a.size), isBest };
}

/** Whether an episode was deleted on purpose: it was there then, or had aired by then. What airs later is missed. */
export const deletedEpisode = (
  gone: Map<string, Map<number, { until: string; episodes: Set<string> }>>,
  title: { provider: string; externalId: string },
  e: { season: number; episode: number; airDate?: string | null },
): boolean => {
  const season = gone.get(`${title.provider}:${title.externalId}`)?.get(e.season);
  if (!season) return false;
  return season.episodes.has(`${e.season}x${e.episode}`) || Boolean(e.airDate && e.airDate <= season.until);
};
