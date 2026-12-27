/**
 * Calendar arithmetic on plain days (`YYYY-MM-DD`, months `YYYY-MM`). Days are only ever counted in UTC, so neither a
 * time zone nor daylight saving can shift one.
 */
import type { Lang } from "@namarr/core/i18n";

export type CalendarEpisode = {
  date: string;
  titleId: number;
  title: string;
  poster: string | null;
  season: number;
  episode: number;
  episodeTitle: string | null;
  /** There is a file for it. */
  have: boolean;
};

export type CalendarFilm = {
  date: string;
  filmId: string;
  title: string;
  poster: string | null;
  /** Set where the film is in the library. */
  titleId: number | null;
  have: boolean;
};

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const two = (n: number) => String(n).padStart(2, "0");

export const addDays = (day: string, n: number) => iso(new Date(utc(day).getTime() + n * 86_400_000));

export function addMonths(month: string, n: number): string {
  const d = utc(`${month}-01`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return iso(d).slice(0, 7);
}

/** A month from the address; anything else is dropped. */
export const parseMonth = (v: unknown): string | undefined =>
  typeof v === "string" && /^(19|2\d)\d\d-(0[1-9]|1[0-2])$/.test(v) ? v : undefined;

/** Whether there is a month `n` further on that the address can name. */
export const canStep = (month: string, n: number) => parseMonth(addMonths(month, n)) !== undefined;

/**
 * The next day with something on it, after the month: the last week of the grid already belongs to
 * the next one. `later`: the first such day after the grid.
 */
export const nextAfterMonth = (busy: string[], month: string, later: string | null | undefined) =>
  busy.find((d) => d > `${month}-31`) ?? later ?? null;

/** A film that is not in the library leads to its film series, which lists it only once it is out. */
export const hasPage = (entry: { titleId: number | null }, out: boolean) => entry.titleId !== null || out;

const views = ["list", "calendar"] as const;
export type UpcomingView = (typeof views)[number];
export type UpcomingSearch = { view?: UpcomingView; month?: string; day?: string };

export const parseView = (v: unknown): UpcomingView | undefined => views.find((x) => x === v);

const parseDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && parseMonth(v.slice(0, 7)) ? v : undefined);

/** The part of the library's address that belongs to "Upcoming". */
export const upcomingSearch = (s: Record<string, unknown>): UpcomingSearch => ({
  view: parseView(s.view),
  month: parseMonth(s.month),
  day: parseDay(s.day),
});

/** 0: Sunday, 1: Monday. `Intl.Locale.getWeekInfo` is not there in every browser, and there are two languages. */
export const weekStart = (lang: Lang) => (lang === "de" ? 1 : 0);

/** The weeks that show a month, with the days of the months around it that fill the first and last one. */
export function monthGrid(month: string, start: number): string[][] {
  const first = `${month}-01`;
  const end = addDays(`${addMonths(month, 1)}-01`, -1);
  const weeks: string[][] = [];
  for (let day = addDays(first, -((utc(first).getUTCDay() - start + 7) % 7)); day <= end; day = addDays(day, 7))
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)));
  return weeks;
}

/** The day on the viewer's clock. */
export const localToday = (now = new Date()) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;

export const formatDay = (day: string, locale: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(utc(day));

/** "S02E01–08"; gaps are named one by one ("S01E01–03, E05"), seasons apart. */
export function episodeCodes(episodes: Pick<CalendarEpisode, "season" | "episode">[]): string {
  const seasons = new Map<number, number[]>();
  for (const e of [...episodes].sort((a, b) => a.season - b.season || a.episode - b.episode))
    seasons.set(e.season, [...(seasons.get(e.season) ?? []), e.episode]);
  return [...seasons]
    .map(([season, numbers]) => {
      const runs: [number, number][] = [];
      for (const n of numbers) {
        const run = runs.at(-1);
        if (run && n === run[1] + 1) run[1] = n;
        else runs.push([n, n]);
      }
      return `S${two(season)}${runs.map(([a, b]) => (a === b ? `E${two(a)}` : `E${two(a)}–${two(b)}`)).join(", ")}`;
    })
    .join(" · ");
}

export type DayEntry = {
  key: string;
  kind: "series" | "film";
  title: string;
  poster: string | null;
  titleId: number | null;
  /** Of a series: its episodes of this day. */
  episodes: CalendarEpisode[];
  /** How many of them (a film: one) have no file. */
  missing: number;
};

/** What a day shows: one entry per series, then the films. */
export function dayEntries(episodes: CalendarEpisode[], films: CalendarFilm[]): DayEntry[] {
  const series = new Map<number, CalendarEpisode[]>();
  for (const e of episodes) series.set(e.titleId, [...(series.get(e.titleId) ?? []), e]);
  return [
    ...[...series.values()].map((eps): DayEntry => {
      const { titleId, title, poster } = eps[0]!;
      return { key: `s${titleId}`, kind: "series", title, poster, titleId, episodes: eps, missing: eps.filter((e) => !e.have).length };
    }),
    ...films.map(
      (f): DayEntry => ({
        key: `f${f.filmId}`,
        kind: "film",
        title: f.title,
        poster: f.poster,
        titleId: f.titleId,
        episodes: [],
        missing: f.have ? 0 : 1,
      }),
    ),
  ];
}
