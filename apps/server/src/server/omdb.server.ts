/**
 * Critics' ratings from OMDb with the user's own key, only when turned on. Asked by IMDb ID, films and series one
 * after the other (and the one whose page is opened), no more than the day allows; answers are kept for months. The key is part of the address, so no address is ever
 * logged or noted.
 * https://www.omdbapi.com (free key: 1,000 requests a day, as far as known; OMDb's terms apply)
 */
import { msg } from "@namarr/core/i18n";
import { type Db, getSettings, listOmdbRatings, type OmdbRating, type Settings, saveOmdbRating, setSettings } from "@namarr/db";
import type { FetchLike } from "./media-state.server.ts";
import { errorCode } from "./notify.server.ts";

const URL_OMDB = "https://www.omdbapi.com/";
/** The free key allows 1,000: some are left for whatever else uses it. */
export const OMDB_PER_DAY = 900;
const DAY_MS = 24 * 3600_000;
/** After a failure, not before. */
const AGAIN_MS = 3600_000;
const TIMEOUT_MS = 30_000;
/** A film OMDb gives no usable answer for is left out this long; so many in a row, and it is not the films. */
const SKIP_MS = DAY_MS;
const MAX_UNUSABLE = 3;
/** Ratings of a new film still move; those of one older than ten years hardly do. */
const KEEP_DAYS = 90;
const KEEP_OLD_DAYS = 365;

export type CriticsFilm = { imdbId: string; year: number | null };

export type OmdbStatus = {
  hasKey: boolean;
  /** Of the films and series wanted, how many have an answer that still counts. */
  loaded: number;
  wanted: number;
  /** Today's requests are used up. */
  waiting: boolean;
  busy: boolean;
  error?: string;
};

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  fetch?: FetchLike;
  now?: () => number;
};

type Answer = {
  Response?: string;
  Error?: string;
  imdbID?: string;
  imdbRating?: string;
  imdbVotes?: string;
  Metascore?: string;
  Ratings?: { Source?: string; Value?: string }[];
};

type ImdbVotes = { value: number; votes: number } | null;
/** "off": OMDb is not set up or turned off. "failed": no answer now. */
export type OmdbLookup = { tomatoes: number | null; metascore: number | null; imdb: ImdbVotes } | "off" | "failed";

/** OMDb writes "8.7" and "2,100,000", or "N/A". */
function imdbOf({ imdbRating, imdbVotes }: Answer): ImdbVotes {
  const value = Number(imdbRating);
  const votes = Number(imdbVotes?.replaceAll(",", ""));
  return value > 0 && value <= 10 && votes > 0 ? { value, votes } : null;
}

const numberOf = (text: string | undefined, pattern: RegExp) => {
  const value = Number(pattern.exec(text ?? "")?.[1] ?? Number.NaN);
  return value >= 0 && value <= 100 ? value : null;
};

/** What one request came to. `unusable`: nothing to be made of the answer. */
type Outcome = { row: OmdbRating; imdb: ImdbVotes } | "stop" | { unusable: number };

export class OmdbRatings {
  private running?: Promise<void>;
  private abort = new AbortController();
  /** By IMDb ID: the requests that are on their way. */
  private readonly asking = new Map<string, Promise<Outcome>>();
  /** Asked by `ask` since the run began: not to be asked again by it. */
  private readonly alone = new Set<string>();
  /** By IMDb ID: until when a film is left out. */
  private readonly skipped = new Map<string, number>();

  constructor(private readonly deps: Deps) {}

  get busy() {
    return Boolean(this.running);
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  private today() {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private usedToday() {
    const critics = getSettings(this.deps.db).critics;
    return critics?.day === this.today() ? (critics.used ?? 0) : 0;
  }

  private note(values: Partial<NonNullable<Settings["critics"]>>) {
    const critics = getSettings(this.deps.db).critics;
    if (critics) setSettings(this.deps.db, { critics: { ...critics, ...values } });
  }

  /** The answers that still count, of the films asked for. */
  private fresh(films: CriticsFilm[]): Set<string> {
    const held = new Map(listOmdbRatings(this.deps.db).map((r) => [r.imdbId, r.fetchedAt]));
    const oldBefore = new Date(this.now()).getUTCFullYear() - 10;
    return new Set(
      films.flatMap(({ imdbId, year }) => {
        const at = held.get(imdbId);
        const days = year !== null && year < oldBefore ? KEEP_OLD_DAYS : KEEP_DAYS;
        return at !== undefined && this.now() - at <= days * DAY_MS ? [imdbId] : [];
      }),
    );
  }

  status(films: CriticsFilm[]): OmdbStatus {
    const { critics, omdbApiKey } = getSettings(this.deps.db);
    const loaded = this.fresh(films).size;
    // The limit of yesterday is nothing to report today
    const over = critics?.day !== this.today() && critics?.error?.includes("omdb_limit");
    return {
      hasKey: Boolean(omdbApiKey),
      loaded,
      wanted: films.length,
      waiting: Boolean(omdbApiKey) && loaded < films.length && this.usedToday() >= OMDB_PER_DAY,
      // A run that has nothing left to ask is not "loading"
      busy: this.busy && loaded < films.length,
      error: over ? undefined : critics?.error,
    };
  }

  /** A new key, or "try again": nothing that went wrong before counts. */
  forget(): void {
    // A limit OMDb named may be the old key's; asking once more says it again if not
    const limited = getSettings(this.deps.db).critics?.error?.includes("omdb_limit");
    this.note({ error: undefined, failedAt: undefined, rejected: undefined, titlesPending: undefined, ...(limited ? { used: 0 } : {}) });
    this.skipped.clear();
  }

  /** Breaks off what is being asked; what was answered stays. */
  cancel(): void {
    this.abort.abort();
    this.abort = new AbortController();
  }

  /** After a failure, not before an hour is over; a time in the future is from a clock that was set back since. */
  private resting(failedAt: number | undefined): boolean {
    const since = failedAt === undefined ? undefined : this.now() - failedAt;
    return since !== undefined && since >= 0 && since < AGAIN_MS;
  }

  /** The key to ask with, where OMDb may be asked at all. */
  private allowed(): string | undefined {
    const { critics, omdbApiKey: key } = getSettings(this.deps.db);
    if (!critics?.enabled || !key || critics.rejected || this.resting(critics.failedAt)) return;
    return key;
  }

  /** Whether there is no answer about this one yet and it could be asked for now. */
  due(film: CriticsFilm): boolean {
    return (
      this.allowed() !== undefined &&
      this.usedToday() < OMDB_PER_DAY &&
      !((this.skipped.get(film.imdbId) ?? 0) > this.now()) &&
      !this.fresh([film]).has(film.imdbId)
    );
  }

  /** Asks for one, next to a run if there is one: its page is open. Never throws. */
  async ask(film: CriticsFilm): Promise<void> {
    try {
      let request = this.asking.get(film.imdbId);
      const key = this.allowed();
      if (!request) {
        if (!key || !this.due(film)) return;
        this.alone.add(film.imdbId);
        request = this.request(film.imdbId, key, this.abort.signal);
      }
      this.keep(await request);
    } catch (err) {
      this.deps.log.error({ reason: errorCode(err) }, "Critics' ratings could not be loaded");
    }
  }

  /** The ratings of one title, asked at once, for a title that need not be in the library; nothing is stored. */
  async lookup(imdbId: string): Promise<OmdbLookup> {
    const { critics, omdbApiKey } = getSettings(this.deps.db);
    if (!critics?.enabled || !omdbApiKey) return "off";
    const key = this.allowed();
    if (!key || this.usedToday() >= OMDB_PER_DAY || (this.skipped.get(imdbId) ?? 0) > this.now()) return "failed";
    const outcome = await (this.asking.get(imdbId) ?? this.request(imdbId, key, this.abort.signal));
    if (outcome === "stop" || !("row" in outcome)) return "failed";
    return { tomatoes: outcome.row.tomatoes, metascore: outcome.row.metascore, imdb: outcome.imdb };
  }

  /** Whether there was an answer; it is stored then. */
  private keep(outcome: Outcome): boolean {
    if (outcome === "stop" || !("row" in outcome)) return false;
    saveOmdbRating(this.deps.db, outcome.row);
    return true;
  }

  /** Asks for the films without an answer, in their order. A run that is going is not joined by others; never throws. */
  load(films: CriticsFilm[]): Promise<void> {
    this.running ??= this.run(films)
      .catch((err) => this.deps.log.error({ reason: errorCode(err) }, "Critics' ratings could not be loaded"))
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async run(films: CriticsFilm[]): Promise<void> {
    const { db, log } = this.deps;
    const key = this.allowed();
    if (!key) return;
    const fresh = this.fresh(films);
    const due = films.filter((f) => !fresh.has(f.imdbId) && !((this.skipped.get(f.imdbId) ?? 0) > this.now()));
    this.alone.clear();
    const { signal } = this.abort;
    let asked = 0;
    let unusable = 0;
    for (const { imdbId } of due) {
      if (this.alone.has(imdbId)) continue;
      const settings = getSettings(db);
      if (signal.aborted || !settings.critics?.enabled || settings.omdbApiKey !== key || this.usedToday() >= OMDB_PER_DAY) break;
      const outcome = await (this.asking.get(imdbId) ?? this.request(imdbId, key, signal));
      if (outcome === "stop") break;
      if ("unusable" in outcome) {
        if (++unusable < MAX_UNUSABLE) continue;
        this.note({ error: msg("sort_omdb_http", { status: outcome.unusable }), failedAt: this.now() });
        break;
      }
      unusable = 0;
      this.keep(outcome);
      asked++;
    }
    // Without films (nobody chosen yet, the server gone) nothing is known about what is missing
    if (films.length) this.note({ titlesPending: this.fresh(films).size < new Set(films.map((f) => f.imdbId)).size });
    if (asked) log.info({ asked }, "Critics' ratings read from OMDb");
  }

  private request(imdbId: string, key: string, signal: AbortSignal): Promise<Outcome> {
    const request = this.fetchOne(imdbId, key, signal).finally(() => this.asking.delete(imdbId));
    this.asking.set(imdbId, request);
    return request;
  }

  /** One request: counts it, notes what OMDb said about it or why it could not be asked. */
  private async fetchOne(imdbId: string, key: string, signal: AbortSignal): Promise<Outcome> {
    const { db } = this.deps;
    // Counted before it is sent: a request that fails counts at OMDb too
    this.note({ day: this.today(), used: this.usedToday() + 1 });
    const url = new URL(URL_OMDB);
    url.searchParams.set("apikey", key);
    url.searchParams.set("i", imdbId);
    let status: number;
    let body: Answer | undefined;
    try {
      const res = await (this.deps.fetch ?? fetch)(url.href, {
        // A redirect could take the key elsewhere
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      status = res.status;
      body = (await res.json().catch(() => undefined)) as Answer | undefined;
    } catch (e) {
      if (!signal.aborted) this.note({ error: msg("sort_omdb_unreachable", { detail: errorCode(e) }), failedAt: this.now() });
      return "stop";
    }
    // An answer to a key that was changed meanwhile says nothing about the new one
    if (signal.aborted || getSettings(db).omdbApiKey !== key) return "stop";
    const said = body?.Error ?? "";
    if (/limit/i.test(said)) {
      this.note({ used: OMDB_PER_DAY, error: msg("sort_omdb_limit") });
      return "stop";
    }
    if (status === 401) {
      this.note({ rejected: true, error: msg("sort_omdb_key") });
      return "stop";
    }
    if (status !== 200) {
      // It may be this film: the next run begins with the others
      this.skipped.set(imdbId, this.now() + SKIP_MS);
      this.note({ error: msg("sort_omdb_http", { status }), failedAt: this.now() });
      return "stop";
    }
    // Another ID than asked for (two entries became one): not this film's, so it has nothing
    const none =
      (body?.Response === "False" && /not found|incorrect imdb/i.test(said)) || (body?.Response === "True" && body.imdbID !== imdbId);
    if (!body || !(none || body.Response === "True")) {
      this.skipped.set(imdbId, this.now() + SKIP_MS);
      return { unusable: status };
    }
    const tomatoes = body.Ratings?.find((r) => r.Source === "Rotten Tomatoes")?.Value;
    const row: OmdbRating = {
      imdbId,
      tomatoes: none ? null : numberOf(tomatoes, /^(\d+)%$/),
      metascore: none ? null : numberOf(body.Metascore, /^(\d+)$/),
      fetchedAt: this.now(),
    };
    this.note({ error: undefined, failedAt: undefined });
    return { row, imdb: none ? null : imdbOf(body) };
  }
}
