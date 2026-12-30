/**
 * Genres, plot, trailer, background picture and a missing IMDb ID of the films and series, asked from the source of
 * each, one after the other. Series also get their episode list again where it lacks what is taken from it now.
 */
import type { MediaCandidate, MetadataProvider } from "@namarr/core";
import {
  type Db,
  EPISODES_VERSION,
  getLibraryTitle,
  getSettings,
  INFO_VERSION,
  type LibraryTitleRow,
  listLibraryTitles,
  type SeriesProvider,
  setEpisodesVersion,
  setFilmInfo,
} from "@namarr/db";

const AGAIN_MS = 180 * 24 * 3600_000;
/** TMDB's rating as TMDB answered; without a vote there is none. */
export const tmdbRating = ({ rating, votes }: MediaCandidate) => (rating && votes ? { rating, votes } : null);
/** After this many failures in a row the source is left alone until the next time. */
export const GIVE_UP = 3;

type Deps = {
  db: Db;
  provider: (source: SeriesProvider, kind: "movie" | "series") => MetadataProvider | undefined;
  log: { warn: (o: object, m?: string) => void };
  now?: () => number;
  /** Reads a series' episode list and stores it. */
  episodes?: (titleId: number, failed: Map<SeriesProvider, number>) => Promise<unknown>;
  /** Between two series: they are many, and nobody waits for them. */
  pause?: () => Promise<void>;
  /** Something new is known. */
  learned?: () => void;
};

const SERIES_PAUSE_MS = 250;

export class FilmInfo {
  private running?: Promise<void>;
  private series?: Promise<void>;
  /** Asked again during a run: there may be titles that came meanwhile. */
  private readonly again = new Set<"movie" | "series">();
  readonly state = { done: 0, total: 0 };

  constructor(private readonly deps: Deps) {}

  get busy() {
    return Boolean(this.running);
  }

  /** The films; what sorting out waits for. */
  fill(): Promise<void> {
    if (this.running) this.again.add("movie");
    this.running ??= this.run("movie")
      .catch((err) => this.deps.log.warn({ err }, "Details of the films could not be read"))
      .finally(() => {
        this.running = undefined;
        // Asked after the run had looked for the last time
        if (this.again.has("movie")) return this.fill();
      });
    return this.running;
  }

  fillSeries(): Promise<void> {
    if (this.series) this.again.add("series");
    this.series ??= this.run("series")
      .catch((err) => this.deps.log.warn({ err }, "Details of the series could not be read"))
      .finally(() => {
        this.series = undefined;
        // Asked after the run had looked for the last time
        if (this.again.has("series")) return this.fillSeries();
      });
    return this.series;
  }

  /** Films first, then series. */
  async fillAll(): Promise<void> {
    await this.fill();
    await this.fillSeries();
  }

  private async run(kind: "movie" | "series"): Promise<void> {
    // Each title once a run, and a source that keeps failing is left alone; the others are not
    const asked = new Set<number>();
    const failed = new Map<SeriesProvider, number>();
    // The progress shown while sorting out is about films
    const state = kind === "movie" ? this.state : { done: 0, total: 0 };
    Object.assign(state, { done: 0, total: 0 });
    let learned = false;
    do {
      this.again.delete(kind);
      learned = (await this.pass(kind, asked, failed, state)) || learned;
    } while (this.again.has(kind));
    if (learned) this.deps.learned?.();
  }

  private async pass(
    kind: "movie" | "series",
    asked: Set<number>,
    failed: Map<SeriesProvider, number>,
    state: { done: number; total: number },
  ): Promise<boolean> {
    const { db, log } = this.deps;
    const now = this.deps.now ?? Date.now;
    const { language } = getSettings(db);
    // Also after another language was chosen: genres of two languages do not filter together
    const infoDue = (t: LibraryTitleRow) =>
      !t.infoAt || t.infoVersion !== INFO_VERSION || now() - t.infoAt.getTime() > AGAIN_MS || t.infoLanguage !== language;
    const episodesDue = (t: LibraryTitleRow) =>
      kind === "series" &&
      Boolean(this.deps.episodes) &&
      (t.episodesVersion !== EPISODES_VERSION || (t.infoLanguage !== null && t.infoLanguage !== language));
    const due = listLibraryTitles(db).filter(
      // AniDB names no genres and bans whoever asks a lot
      (t) => t.kind === kind && t.provider !== "anidb" && !asked.has(t.id) && (infoDue(t) || episodesDue(t)),
    );
    state.total += due.length;
    let learned = false;
    for (const title of due) {
      asked.add(title.id);
      const provider = this.deps.provider(title.provider, kind);
      if (!provider || (failed.get(title.provider) ?? 0) >= GIVE_UP) continue;
      if (kind === "series") await (this.deps.pause ?? (() => new Promise<void>((r) => setTimeout(r, SERIES_PAUSE_MS).unref())))();
      const episodes = episodesDue(title);
      // Until the list was read: the details note the new language already
      if (episodes) setEpisodesVersion(db, title.id, null);
      try {
        if (infoDue(title)) learned = (await this.info(provider, title, language, failed)) || learned;
        if (episodes) await this.episodes(title.id, failed);
        failed.set(title.provider, 0);
      } catch (err) {
        const times = (failed.get(title.provider) ?? 0) + 1;
        failed.set(title.provider, times);
        if (times === GIVE_UP) log.warn({ err }, "A metadata source does not answer, details of its titles wait");
        continue;
      }
      state.done++;
    }
    return learned;
  }

  /** Asks for the details of one title and notes them; tells whether there is something new to show. */
  private async info(
    provider: MetadataProvider,
    title: LibraryTitleRow,
    language: string,
    failed: Map<SeriesProvider, number>,
  ): Promise<boolean> {
    const { db } = this.deps;
    try {
      const found = await provider.details(title.kind, title.externalId, { language, full: true });
      const { genres, overview, backdrop, trailerUrl } = found.details ?? {};
      const other =
        title.provider === "tmdb" ? { trailerUrl: null, tmdb: tmdbRating(found) } : await this.fromTmdb(title, language, failed);
      const own = trailerUrl ? { trailerUrl } : {};
      setFilmInfo(db, title, { genres, overview, backdrop, imdbId: found.ids?.imdb, language, ...other, ...own });
      return Boolean(genres?.length || backdrop || trailerUrl || other.trailerUrl);
    } catch (err) {
      // The source is there, it only does not have this one
      if ((err as { status?: number }).status !== 404) throw err;
      setFilmInfo(db, title, { language });
      return false;
    }
  }

  /**
   * TMDB's rating of a TheTVDB title, and its trailer, as TheTVDB often has none. An answer that cannot be had leaves
   * what is stored.
   */
  private async fromTmdb(
    title: LibraryTitleRow,
    language: string,
    failed: Map<SeriesProvider, number>,
  ): Promise<Pick<Parameters<typeof setFilmInfo>[2], "trailerUrl" | "tmdb" | "incomplete">> {
    // Read again: the ID may have been found since the run started
    const tmdbId = getLibraryTitle(this.deps.db, title.id)?.tmdbId;
    if (title.provider !== "tvdb" || !tmdbId) return { trailerUrl: null, tmdb: null };
    const tmdb = getSettings(this.deps.db).tmdbApiKey ? this.deps.provider("tmdb", title.kind) : undefined;
    if (!tmdb) return {};
    const times = failed.get("tmdb") ?? 0;
    if (times >= GIVE_UP) return { incomplete: true };
    try {
      const found = await tmdb.details(title.kind, tmdbId, { language, full: true });
      failed.set("tmdb", 0);
      return { trailerUrl: found.details?.trailerUrl ?? null, tmdb: tmdbRating(found) };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return { trailerUrl: null, tmdb: null };
      failed.set("tmdb", times + 1);
      if (times + 1 === GIVE_UP) this.deps.log.warn({ err }, "TMDB does not answer, trailers and ratings for TheTVDB titles wait");
      return { incomplete: true };
    }
  }

  /** A series the source does not have (any more) is done too; the list that is stored stays. */
  private async episodes(titleId: number, failed: Map<SeriesProvider, number>): Promise<void> {
    try {
      await this.deps.episodes!(titleId, failed);
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
      setEpisodesVersion(this.deps.db, titleId, EPISODES_VERSION);
    }
  }
}
