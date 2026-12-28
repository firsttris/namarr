/** Genres, plot and a missing IMDb ID of the films, asked from the source of each, one after the other. */
import type { MetadataProvider } from "@namarr/core";
import { type Db, getSettings, listLibraryTitles, type SeriesProvider, setFilmInfo } from "@namarr/db";

const AGAIN_MS = 180 * 24 * 3600_000;
/** After this many failures in a row the source is left alone until the next time. */
const GIVE_UP = 3;

type Deps = {
  db: Db;
  provider: (movies: SeriesProvider) => MetadataProvider | undefined;
  log: { warn: (o: object, m?: string) => void };
  now?: () => number;
};

export class FilmInfo {
  private running?: Promise<void>;
  readonly state = { done: 0, total: 0 };

  constructor(private readonly deps: Deps) {}

  get busy() {
    return Boolean(this.running);
  }

  fill(): Promise<void> {
    this.running ??= this.run()
      .catch((err) => this.deps.log.warn({ err }, "Details of the films could not be read"))
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async run(): Promise<void> {
    const { db, log } = this.deps;
    const now = this.deps.now ?? Date.now;
    const { language } = getSettings(db);
    // Also after another language was chosen: genres of two languages do not filter together
    const due = listLibraryTitles(db).filter(
      (t) => t.kind === "movie" && (!t.infoAt || now() - t.infoAt.getTime() > AGAIN_MS || t.infoLanguage !== language),
    );
    Object.assign(this.state, { done: 0, total: due.length });
    let failed = 0;
    for (const title of due) {
      const provider = this.deps.provider(title.provider);
      if (!provider) continue;
      try {
        const found = await provider.details("movie", title.externalId, { language, full: true });
        const { genres, overview } = found.details ?? {};
        setFilmInfo(db, title, { genres, overview, imdbId: found.ids?.imdb, language });
        failed = 0;
      } catch (err) {
        // The source is there, it only does not have this one
        if ((err as { status?: number }).status === 404) setFilmInfo(db, title, { language });
        else if (++failed === GIVE_UP) {
          log.warn({ err }, "The metadata source does not answer, details of films wait");
          return;
        }
      }
      this.state.done++;
    }
  }
}
