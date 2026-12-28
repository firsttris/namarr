import { type Db, deletedOnPurpose, listCollections, listLibraryFiles, listLibraryTitles, listUpcomingEpisodes } from "@namarr/db";
import { addDays, type CalendarEpisode, type CalendarFilm } from "~/lib/calendar";
import { deletedEpisode, episodesOf } from "~/lib/library-copies";
import { filmSeries } from "./library-health.server.ts";

export type Calendar = {
  episodes: CalendarEpisode[];
  films: CalendarFilm[];
  /** The first day after the range on which something comes; null: nothing is known. */
  next: string | null;
};

/** Films of the film series shown in the library (the only release dates known) up to `until`, with their day. */
function datedFilms(db: Db, until: string): CalendarFilm[] {
  const collections = listCollections(db);
  const titles = listLibraryTitles(db);
  const dates = new Map(collections.flatMap((c) => c.parts.map((p) => [p.id, p.releaseDate!])));
  const ignored = new Set(titles.filter((t) => t.ignored).map((t) => t.id));
  return filmSeries(collections, titles, until, deletedOnPurpose(db).films)
    .filter((c) => !c.ignored)
    .flatMap((c) => c.films)
    .filter((f) => !f.titleId || !ignored.has(f.titleId))
    .map((f) => ({
      date: dates.get(f.id)!,
      filmId: f.id,
      title: f.title,
      poster: f.poster ?? null,
      titleId: f.titleId ?? null,
      have: Boolean(f.titleId),
    }));
}

/** What airs from `from` to `to` (both included), past days with what is there. It only reads. */
export function libraryCalendar(db: Db, from: string, to: string): Calendar {
  const covered = new Map<number, Set<string>>();
  const have = (titleId: number) => {
    let keys = covered.get(titleId);
    if (!keys) {
      keys = new Set(listLibraryFiles(db, titleId).flatMap(episodesOf));
      covered.set(titleId, keys);
    }
    return keys;
  };
  const gone = deletedOnPurpose(db).seasons;
  const titles = new Map(listLibraryTitles(db).map((t) => [t.id, t]));
  /** What was deleted on purpose is not shown as missing. */
  const deleted = (e: { titleId: number; season: number; episode: number; airDate: string }) =>
    !have(e.titleId).has(`${e.season}x${e.episode}`) && deletedEpisode(gone, titles.get(e.titleId)!, e);
  const listed = listUpcomingEpisodes(db, addDays(from, -1), Number.POSITIVE_INFINITY, to).filter((e) => !deleted(e));
  const episodes = listed.map((e) => ({
    date: e.airDate,
    titleId: e.titleId,
    title: e.seriesTitle,
    poster: e.poster,
    season: e.season,
    episode: e.episode,
    episodeTitle: e.episodeTitle,
    have: have(e.titleId).has(`${e.season}x${e.episode}`),
  }));
  const films = datedFilms(db, "9999-12-31");
  const later = [listUpcomingEpisodes(db, to, 1)[0]?.airDate, ...films.map((f) => f.date).filter((d) => d > to)];
  return {
    episodes,
    films: films.filter((f) => f.date >= from && f.date <= to),
    next: later.filter((d) => d !== undefined).sort()[0] ?? null,
  };
}
