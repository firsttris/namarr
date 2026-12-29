/**
 * "Clean up": the films of the library as one table. Sorting, filtering and ticking happen in the page, over what
 * the server sent; nothing here touches a file.
 */

export type CleanupVersion = {
  /** The first of its files stands for the version. */
  id: number;
  /** More than one where the film is split into parts. */
  files: number[];
  /** Lines of the picture, and as it is called. */
  lines?: number;
  quality?: string;
  codec?: string;
  /** What "worst quality first" goes by; unset: nobody knows. */
  rank?: number;
  /** Known to be neither H.265 nor AV1. */
  old: boolean;
  size: number;
  /** Languages of the sound, `und` where a track names none. */
  audio: string[];
  edition?: string;
  /** What converting is estimated to save; unset: not worth it. */
  savings?: number;
  /** Cut off, unreadable or far too short: it stands in for nothing. */
  damaged?: boolean;
  /** A part of a split film is missing: it stands in for nothing either. */
  incomplete?: boolean;
  /** Waits to be converted, or is being converted. */
  queued?: boolean;
};

export type CleanupFilm = {
  id: number;
  title: string;
  year: number | null;
  genres: string[];
  runtime?: number;
  poster: string | null;
  rating?: number;
  meta?: number;
  /** Where there is no Metascore: the percentage the media server has stored. */
  critic?: { percent: number; server: "plex" | "jellyfin" | "emby" };
  /** "Could be better" has a download on its way for it. */
  coming?: boolean;
  /** Added lately. */
  fresh?: boolean;
  /** Watched or started at a time nobody noted. */
  undated?: boolean;
  /** A rating with too few votes to say anything: shown, but it counts for nothing. */
  few?: { rating: number; votes: number };
  /** Which part of its series of films it is, where that is known. */
  part?: { index: number; total: number };
  /** The genre it is among the worst tenth of. */
  weakFor?: string;
  favorite?: boolean;
  /** Watched or started lately. */
  recent?: boolean;
  /** A media server is set up and says nothing sure about it. */
  unsure?: boolean;
  /** Only where the media server says so for sure. */
  watch?: "never" | "long";
  lastYear?: number;
  /** No sound and no subtitle in a language understood: the languages it has. */
  foreign?: string[];
  duplicate?: boolean;
  kept?: boolean;
  /** The files and what is known about watching, as shown: deleting refuses when it changed since. */
  mark: string;
  /** Best first. */
  versions: CleanupVersion[];
};

export const filmSize = (f: Pick<CleanupFilm, "versions">) => f.versions.reduce((n, v) => n + v.size, 0);

export const COLUMNS = ["name", "rating", "meta", "quality", "size"] as const;
export type Column = (typeof COLUMNS)[number];
export type Direction = "asc" | "desc";
export type Sorting = Partial<Record<Column, Direction>>;

const FIRST: Record<Column, Direction> = { name: "asc", rating: "asc", meta: "asc", quality: "asc", size: "desc" };
export const DEFAULT_SORT: Sorting = { rating: "asc", size: "desc" };

/** On, turned around, off. The name does not combine: it switches the others off, and the other way round. */
export function nextSort({ name, ...rest }: Sorting, column: Column): Sorting {
  const now = column === "name" ? name : rest[column];
  const next: Sorting = column === "name" ? {} : rest;
  delete next[column];
  if (!now) next[column] = FIRST[column];
  else if (now === FIRST[column]) next[column] = now === "asc" ? "desc" : "asc";
  return next;
}

const VALUES: Record<Exclude<Column, "name">, (f: CleanupFilm) => number | undefined> = {
  rating: (f) => f.rating,
  meta: (f) => f.meta ?? f.critic?.percent,
  quality: (f) => f.versions[0]?.rank,
  size: filmSize,
};

/**
 * Every column switched on counts at the same time and equally: it gives each film its place from 0 to 1, the share
 * of films it is ahead of or equal to, and the product of the places orders the list. A film without a value in one of
 * them goes to the end. Ties by size.
 */
export function sortFilms(films: CleanupFilm[], sorting: Sorting, locale: string): CleanupFilm[] {
  if (sorting.name) {
    const turn = sorting.name === "asc" ? 1 : -1;
    const names = new Intl.Collator(locale);
    return [...films].sort((a, b) => turn * names.compare(a.title, b.title));
  }
  const score = new Map(films.map((f) => [f, 1]));
  for (const [column, direction] of Object.entries(sorting) as [Exclude<Column, "name">, Direction][]) {
    const values = films.map(VALUES[column]);
    const have = values.filter((v): v is number => v !== undefined);
    // The one furthest ahead comes last: it is ahead of or equal to all of them
    have.sort((a, b) => (direction === "asc" ? b - a : a - b));
    const place = new Map(have.map((v, i) => [v, (i + 1) / have.length]));
    films.forEach((f, i) => {
      score.set(f, score.get(f)! * (values[i] === undefined ? 0 : place.get(values[i])!));
    });
  }
  const sizes = new Map(films.map((f) => [f, filmSize(f)]));
  return [...films].sort((a, b) => score.get(b)! - score.get(a)! || sizes.get(b)! - sizes.get(a)!);
}

export const NOTES = ["weak", "duplicate", "foreign", "old", "never", "long", "kept"] as const;
export type Note = (typeof NOTES)[number];
/** The first and the last release year. */
export type Years = [number, number];
export type Filters = { genre?: string; years?: Years; note?: Note };

const HAS: Record<Note, (f: CleanupFilm) => boolean> = {
  weak: (f) => Boolean(f.weakFor),
  duplicate: (f) => Boolean(f.duplicate),
  foreign: (f) => Boolean(f.foreign),
  old: (f) => Boolean(f.versions[0]?.old),
  never: (f) => f.watch === "never",
  long: (f) => f.watch === "long",
  kept: (f) => Boolean(f.kept),
};

/** What is kept is only shown when asked for. */
export const filterFilms = (films: CleanupFilm[], { genre, years, note }: Filters) =>
  films.filter(
    (f) =>
      Boolean(f.kept) === (note === "kept") &&
      (!genre || f.genres.includes(genre)) &&
      (!years || (f.year !== null && f.year >= years[0] && f.year <= years[1])) &&
      (!note || HAS[note](f)),
  );

/** A film rated this high is not weak, whatever its genre. */
const NEVER_WEAK = 6.5;
/** Films of a genre it takes to say what is weak there. */
const GENRE_FILMS = 20;

type Rated = { genres: string[]; rating?: number };

/** Per genre the rating the worst tenth of its films lies below. */
export function weakLines(films: Rated[]): Map<string, number> {
  const ratings = new Map<string, number[]>();
  for (const f of films) {
    if (f.rating === undefined) continue;
    for (const g of new Set(f.genres)) {
      const list = ratings.get(g);
      if (list) list.push(f.rating);
      else ratings.set(g, [f.rating]);
    }
  }
  return new Map(
    [...ratings]
      .filter(([, list]) => list.length >= GENRE_FILMS)
      .map(([g, list]) => [g, list.sort((a, b) => a - b)[Math.floor(list.length / 10)]!]),
  );
}

/** The most forgiving of a film's genres counts. */
export function weakGenre(film: Rated, lines: Map<string, number>): string | undefined {
  const [genre] = film.genres.filter((g) => lines.has(g)).sort((a, b) => lines.get(a)! - lines.get(b)!);
  const weak = genre !== undefined && film.rating !== undefined && film.rating < Math.min(lines.get(genre)!, NEVER_WEAK);
  return weak ? genre : undefined;
}

type VersionFile = { path: string; part: number | null; edition: string | null; quality: string | null; codec?: string };

/**
 * Which files make up one copy of the film: each its own, but the parts of a split film (CD1, CD2) together. Parts are
 * no copies of each other whatever they look like; those of the same kind and folder go together first.
 */
export function versionGroups<F extends VersionFile>(files: F[]): F[][] {
  const folder = (f: F) => f.path.slice(0, f.path.lastIndexOf("/"));
  const kind = (f: F) => JSON.stringify([f.quality, f.codec ?? null]);
  const single = files.filter((f) => f.part === null).map((f) => [f]);
  const groups: F[][] = [];
  const near = (a: F[], b: F[]) => folder(a[0]!) === folder(b[0]!);
  const alike = (a: F[], b: F[]) => kind(a[0]!) === kind(b[0]!);
  /** No part twice, and the same cut of the film. */
  const fit = (a: F[], b: F[]) => a[0]!.edition === b[0]!.edition && a.every((f) => b.every((o) => o.part !== f.part));
  const parts = files.filter((f) => f.part !== null).sort((a, b) => folder(a).localeCompare(folder(b)) || a.part! - b.part!);
  for (const file of parts) {
    const group = groups.find((g) => fit(g, [file]) && near(g, [file]) && alike(g, [file]));
    if (group) group.push(file);
    else groups.push([file]);
  }
  // Only then what is left over is joined: otherwise a lone part takes one half of a complete pair
  for (const close of [near, alike, () => true])
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++)
        if (fit(groups[i]!, groups[j]!) && close(groups[i]!, groups[j]!)) groups[i]!.push(...groups.splice(j--, 1)[0]!);
  return [...single, ...groups];
}

/** How many of the ticked films the list does not show right now. */
export function hiddenFrom(ticked: CleanupFilm[], listed: CleanupFilm[]): number {
  const shown = new Set(listed.map((f) => f.id));
  return ticked.filter((f) => !shown.has(f.id)).length;
}

/** What of the page stands in the address. */
export type CleanupSearch = { kind?: "series"; genre?: string; year?: string; note?: Note; sort?: string };

/** "2019", or "2012-2019" for a period. */
export function yearsOf(param: string | undefined): Years | undefined {
  const found = /^(\d{4})(?:-(\d{4}))?$/.exec(param ?? "");
  if (!found) return undefined;
  const [a, b] = [Number(found[1]), Number(found[2] ?? found[1])];
  return [Math.min(a, b), Math.max(a, b)];
}

export const yearParam = ([from, to]: Years) => (from === to ? String(from) : `${from}-${to}`);

const isColumn = (v: string): v is Column => (COLUMNS as readonly string[]).includes(v);

/** "rating:asc,size:desc"; left out as the page starts, "none" with everything switched off. */
export function sortParam(sorting: Sorting): string | undefined {
  const text = Object.entries(sorting)
    .map(([column, direction]) => `${column}:${direction}`)
    .join(",");
  const start = Object.entries(DEFAULT_SORT)
    .map(([column, direction]) => `${column}:${direction}`)
    .join(",");
  return text === start ? undefined : text || "none";
}

export function sortingOf(param: string | undefined): Sorting {
  if (param === undefined) return DEFAULT_SORT;
  const out: Sorting = {};
  for (const part of param.split(",")) {
    const [column, direction] = part.split(":");
    if (column && isColumn(column) && (direction === "asc" || direction === "desc")) out[column] = direction;
  }
  return out;
}

export function cleanupSearch(s: Record<string, unknown>): CleanupSearch {
  // A single year comes from the address as a number
  const years = yearsOf(typeof s.year === "number" ? String(s.year) : typeof s.year === "string" ? s.year : undefined);
  return {
    kind: s.kind === "series" ? "series" : undefined,
    genre: typeof s.genre === "string" && s.genre ? s.genre : undefined,
    year: years && yearParam(years),
    note: NOTES.find((n) => n === s.note),
    sort: typeof s.sort === "string" ? s.sort : undefined,
  };
}

/** Why "select all" leaves a film out, the weightiest first. */
export const LEFT_OUT = ["favorite", "recent", "unsure", "undated", "fresh"] as const;
export type LeftOut = (typeof LEFT_OUT)[number];

const whyNot = (f: CleanupFilm) => LEFT_OUT.find((why) => f[why]);

/** Protected, unknown and new films are ticked one by one only. */
export const selectable = (films: CleanupFilm[]) => films.filter((f) => !whyNot(f));

/** How many "select all" leaves out, each film counted once. */
export function leftOut(films: CleanupFilm[]): [LeftOut, number][] {
  const why = films.map(whyNot);
  return LEFT_OUT.flatMap((reason): [LeftOut, number][] => {
    const n = why.filter((w) => w === reason).length;
    return n ? [[reason, n]] : [];
  });
}

/** What the ticks (version ids) mean for the listed films; a tick on a film that is not listed counts for nothing. */
export function selection(films: CleanupFilm[], ticks: ReadonlySet<number>) {
  const chosen = films.flatMap((film) => {
    const versions = film.versions.filter((v) => ticks.has(v.id));
    return versions.length ? [{ film, versions }] : [];
  });
  const all = chosen.flatMap((c) => c.versions);
  return {
    chosen,
    films: chosen.map((c) => c.film),
    /** Of these no version stays. */
    whole: chosen.filter((c) => c.versions.length === c.film.versions.length).map((c) => c.film),
    /** Of these the last whole copy goes, and only incomplete ones stay. */
    halves: chosen
      .filter(({ film, versions }) => {
        const stays = film.versions.filter((v) => !versions.includes(v));
        const broken = stays.some((v) => v.incomplete) && stays.every((v) => v.incomplete || v.damaged);
        return broken && versions.some((v) => !v.incomplete && !v.damaged);
      })
      .map((c) => c.film),
    versions: all.length,
    size: all.reduce((n, v) => n + v.size, 0),
    savings: all.reduce((n, v) => n + (v.savings ?? 0), 0),
  };
}

type Chosen = ReturnType<typeof selection>["chosen"];

/** As the server deletes, and the dialog for converting takes, at once. */
export const REMOVE_AT_ONCE = 100;
export const SHRINK_AT_ONCE = 1000;

/** What "remove" takes now: the first films; `more`: others have to wait for the next time. */
export function removeBatch(chosen: Chosen, limit = REMOVE_AT_ONCE) {
  const films = chosen.slice(0, limit);
  return {
    films,
    size: films.reduce((n, c) => n + c.versions.reduce((sum, v) => sum + v.size, 0), 0),
    more: chosen.length > films.length,
  };
}

/** What "shrink" takes now: whole versions up to the limit, none that already waits for it. */
export function shrinkBatch(chosen: Chosen, limit = SHRINK_AT_ONCE) {
  const fileIds: number[] = [];
  const films = new Set<number>();
  /** The first film that really goes in; a ticked one before it may already wait. */
  let name: string | undefined;
  let savings = 0;
  let more = false;
  for (const { film, versions } of chosen)
    for (const version of versions) {
      if (version.queued) continue;
      if (fileIds.length + version.files.length > limit) {
        more = true;
        continue;
      }
      fileIds.push(...version.files);
      films.add(film.id);
      name ??= film.title;
      savings += version.savings ?? 0;
    }
  return { fileIds, films: films.size, name, savings, more };
}
