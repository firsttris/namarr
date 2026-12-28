/**
 * "Sort out": why a film or season might go, and in which order they are shown. Every reason can be said in words;
 * there is no score. What is unknown is never a reason.
 */

export const REASONS = ["rating", "critics", "givenUp", "language", "never", "long", "quality"] as const;
export type ReasonKind = (typeof REASONS)[number];

export const SORTS = ["reasons", "rating", "size"] as const;
export type Sort = (typeof SORTS)[number];

export const FILTERS = ["all", "rating", "never", "long", "givenUp", "differ"] as const;
export type Filter = (typeof FILTERS)[number];

export type SortSettings = {
  minRating: number;
  minVotes: number;
  seenYears: number;
  neverYears: number;
  off: ReasonKind[];
  /** Critics find a film weak below these: the share of positive reviews in percent, and the Metascore. */
  criticBelow: number;
  metaBelow: number;
  /** From this IMDb rating on, critics alone never list a film. */
  goodRating: number;
  /** Opinions differ when IMDb times ten and every critics' value are this far apart. */
  apart: number;
  /** Audio and subtitle languages the user understands; unset: nobody said, so language is no reason. */
  languages?: string[];
};

export const DEFAULT_SORT: SortSettings = {
  minRating: 5.5,
  minVotes: 1000,
  criticBelow: 40,
  metaBelow: 40,
  goodRating: 6.5,
  apart: 30,
  seenYears: 1,
  neverYears: 2,
  off: [],
};

const YEAR_MS = 365.25 * 24 * 3600_000;
/** What was started, watched or added within this time stays; a film given up is one started longer ago. */
const RECENT_YEARS = 0.5;
/** Films of a genre it takes to say what is usual there. */
const GENRE_FILMS = 20;
const SD = new Set(["576p", "480p", "360p"]);

/** What the media servers say about a film. */
export type Watch = {
  /** They do not say enough: nothing about watching is a reason. What they do say still protects. */
  unsure: boolean;
  favorite: boolean;
  /** A position to resume from. */
  started: boolean;
  /** Any sign that somebody played it. */
  touched: boolean;
  /** Seen, by one or all as chosen. */
  seen: boolean;
  seenByAnyone: boolean;
  /** Played at a time nobody noted. */
  undated: boolean;
  /** The most one of them played it; unset: nobody says. */
  plays?: number;
  /** Everybody who saw it played it exactly once, as far as the server says. */
  once: boolean;
  /** A server's critics' rating; it says nothing about watching, and no choice rests on it. */
  critic?: { percent: number; server: "plex" | "jellyfin" | "emby" };
  /** A file of it has no date on a server. */
  dateless: boolean;
  /** Whoever played it surely never finished it. */
  unfinished: boolean;
  /** `plays` counts starts, not viewings. */
  starts?: boolean;
  lastPlayed?: number;
  added?: number;
  /** From when on "never watched" can be told. */
  since?: number;
};

export type Reason =
  /**
   * `genre` and `usual`: whether such a rating is common for that genre among the user's films. `critics`: they find
   * it weak too.
   */
  | { kind: "rating"; rating: number; votes: number; genre?: string; usual?: boolean; critics?: boolean }
  /** Critics find it weak, the users' rating is not good: a hint. */
  | { kind: "critics" }
  | { kind: "givenUp"; date: number }
  | { kind: "language"; audio: string[] }
  /** `added`: since when the file is there; `since`: from when on it counts as never watched. */
  | { kind: "never"; since: number; added?: number }
  /** `once`: watched one single time, for sure. */
  | { kind: "long"; date: number; once?: boolean }
  | { kind: "quality"; resolution: string };

export type FilmFile = {
  quality: string | null;
  sidecars: string[] | null;
  media: {
    mtime?: number;
    resolution?: string;
    audio: { language?: string }[];
    subtitles: { language?: string; forced?: boolean }[];
  } | null;
};

/** `percent`: share of positive reviews. `metascore`: 0 to 100. */
export type Critics = { percent?: number; metascore?: number };

/** Both sides find it weak, or they are far apart. */
export type Opinion = "weak" | "differ";

export type Film = {
  rating?: { rating: number; votes: number };
  genres: string[];
  files: FilmFile[];
  watch?: Watch;
  /** Critics' ratings, only when they are turned on. */
  critics?: Critics;
  /** When namarr put it into the library, from its history. */
  placed?: number;
};

/** The lower quarter of the ratings of a genre begins here. */
export function genreBars(films: Pick<Film, "rating" | "genres">[], minVotes: number): Map<string, number> {
  const ratings = new Map<string, number[]>();
  for (const f of films) {
    if (!f.rating || f.rating.votes < minVotes) continue;
    for (const g of new Set(f.genres)) ratings.set(g, [...(ratings.get(g) ?? []), f.rating.rating]);
  }
  return new Map(
    [...ratings]
      .filter(([, list]) => list.length >= GENRE_FILMS)
      .map(([g, list]) => [g, list.sort((a, b) => a - b)[Math.floor((list.length - 1) / 4)]!]),
  );
}

/** The newest date the files have, as far as anybody says. */
export const addedOf = (film: Film) => {
  const dates = [film.watch?.added, film.placed, ...film.files.map((f) => f.media?.mtime)].filter((d): d is number => d !== undefined);
  return dates.length ? Math.max(...dates) : undefined;
};

/** Favourites, and what was started, watched or added lately. Never suggested and never deleted here. */
export function isProtected(film: Film, now: number): boolean {
  const recent = now - RECENT_YEARS * YEAR_MS;
  const { watch } = film;
  const added = addedOf(film);
  if (added !== undefined && added >= recent) return true;
  if (!watch) return false;
  if (watch.favorite) return true;
  if (watch.started && watch.undated) return true;
  return watch.touched && watch.lastPlayed !== undefined && watch.lastPlayed >= recent;
}

const usersRating = (film: Film, settings: SortSettings) =>
  film.rating && film.rating.votes >= settings.minVotes ? film.rating.rating : undefined;

/** Every critics' value there is lies below its threshold. */
function criticsWeak({ critics }: Film, settings: SortSettings): boolean {
  const { percent, metascore } = critics ?? {};
  if (percent === undefined && metascore === undefined) return false;
  return (percent ?? 0) < settings.criticBelow && (metascore ?? 0) < settings.metaBelow;
}

export function opinionOf(film: Film, settings: SortSettings): Opinion | undefined {
  const users = usersRating(film, settings);
  const values = [film.critics?.percent, film.critics?.metascore].filter((v): v is number => v !== undefined);
  if (users === undefined || !values.length) return undefined;
  if (users < settings.minRating && criticsWeak(film, settings)) return "weak";
  const gaps = values.map((v) => Math.round(users * 10) - v);
  return gaps.every((g) => g >= settings.apart) || gaps.every((g) => g <= -settings.apart) ? "differ" : undefined;
}

/** Only with a users' rating that is known and not good, and not beside "badly rated". */
function criticsReason(film: Film, settings: SortSettings): Reason | undefined {
  const users = usersRating(film, settings);
  if (users === undefined || users >= settings.goodRating || !criticsWeak(film, settings)) return undefined;
  if (users < settings.minRating && !settings.off.includes("rating")) return undefined;
  return { kind: "critics" };
}

function ratingReason(film: Film, settings: SortSettings, bars: Map<string, number>): Reason | undefined {
  const r = film.rating;
  if (!r || r.votes < settings.minVotes || r.rating >= settings.minRating) return undefined;
  // The most forgiving of its genres counts
  const [genre] = film.genres.filter((g) => bars.has(g)).sort((a, b) => bars.get(a)! - bars.get(b)!);
  return {
    kind: "rating",
    rating: r.rating,
    votes: r.votes,
    ...(genre ? { genre, usual: r.rating >= bars.get(genre)! } : {}),
    ...(criticsWeak(film, settings) && !settings.off.includes("critics") ? { critics: true } : {}),
  };
}

/** No track and no subtitle in a language the user understands, and every one of them says its language. */
function languageReason(film: Film, languages: string[]): Reason | undefined {
  const audio = new Set<string>();
  for (const file of film.files) {
    if (!file.media?.audio.length) return undefined;
    const all = [
      ...file.media.audio.map((a) => a.language ?? "und"),
      ...file.media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"),
      ...(file.sidecars ?? []),
    ];
    if (all.some((l) => l === "und" || languages.includes(l))) return undefined;
    for (const a of file.media.audio) audio.add(a.language!);
  }
  return audio.size ? { kind: "language", audio: [...audio].sort() } : undefined;
}

/** Every file below 720p; one that says nothing may be better. */
function qualityReason(film: Film): Reason | undefined {
  const lines = film.files.map((f) => f.media?.resolution ?? f.quality ?? "");
  if (!lines.length || !lines.every((l) => SD.has(l))) return undefined;
  return { kind: "quality", resolution: [...lines].sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10))[0]! };
}

function watchReason(film: Film, settings: SortSettings, now: number): Reason | undefined {
  const { watch } = film;
  if (!watch || watch.unsure) return undefined;
  const added = addedOf(film);
  const before = (years: number, ...dates: number[]) => dates.every((d) => d < now - years * YEAR_MS);
  if (!watch.touched)
    return watch.since !== undefined && added !== undefined && before(settings.neverYears, watch.since, added)
      ? { kind: "never", since: Math.max(watch.since, added), added }
      : undefined;
  if (watch.undated || watch.lastPlayed === undefined) return undefined;
  if (!watch.seenByAnyone)
    return watch.unfinished && before(RECENT_YEARS, watch.lastPlayed) ? { kind: "givenUp", date: watch.lastPlayed } : undefined;
  // What was watched several times is liked
  if ((watch.plays ?? 0) > 1) return undefined;
  // What was watched long ago and fetched again since is new
  if (watch.seen && !watch.started && !watch.dateless && added !== undefined && before(settings.seenYears, watch.lastPlayed, added))
    return { kind: "long", date: watch.lastPlayed, once: watch.once };
  return undefined;
}

/** The reasons of a film that is not protected, those switched off left out. */
export function reasonsOf(film: Film, settings: SortSettings, bars: Map<string, number>, now: number): Reason[] {
  const found = [
    ratingReason(film, settings, bars),
    criticsReason(film, settings),
    watchReason(film, settings, now),
    settings.languages?.length ? languageReason(film, settings.languages) : undefined,
    qualityReason(film),
  ].filter((r): r is Reason => r !== undefined && !settings.off.includes(r.kind));
  // Poor picture alone is no reason
  if (found.every((r) => r.kind === "quality")) return [];
  return found.sort((a, b) => REASONS.indexOf(a.kind) - REASONS.indexOf(b.kind));
}

export const isStrong = (r: Reason) => r.kind === "givenUp" || r.kind === "language" || (r.kind === "rating" && !r.usual);

/**
 * What keeps a film from being a clear case: the media server does not say anything sure about it (it could be a
 * favourite there), or it was watched at a time nobody noted (it could have been yesterday).
 */
export type Doubt = { unsure?: boolean; undated?: boolean };

const doubted = (d: Doubt | undefined) => Boolean(d?.unsure || d?.undated);

/** One weak reason is a hint, not a clear case; neither is critics with nothing but poor picture beside them. */
export const isClear = (reasons: Reason[], doubt?: Doubt) =>
  !doubted(doubt) &&
  (reasons.some(isStrong) || (reasons.length > 1 && !reasons.every((r) => r.kind === "critics" || r.kind === "quality")));

type Ordered = Doubt & { key: string; title: string; size: number; reasons: Reason[]; rating?: number };

const agreed = (o: Ordered) => Number(o.reasons.some((r) => r.kind === "rating" && r.critics));

/** `ratingCases`: only ratings are looked at, so those where users and critics agree come first. */
export function compareItems(sort: Sort, ratingCases = false) {
  const byName = (a: Ordered, b: Ordered) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const byReasons = (a: Ordered, b: Ordered) =>
    Number(doubted(a)) - Number(doubted(b)) ||
    (ratingCases ? agreed(b) - agreed(a) : 0) ||
    b.reasons.filter(isStrong).length - a.reasons.filter(isStrong).length ||
    b.reasons.length - a.reasons.length ||
    agreed(b) - agreed(a) ||
    b.size - a.size;
  return (a: Ordered, b: Ordered): number =>
    (sort === "size" ? b.size - a.size : sort === "rating" ? (a.rating ?? 11) - (b.rating ?? 11) : 0) || byReasons(a, b) || byName(a, b);
}
