import type {
  AnswerListener,
  DetailsOptions,
  EpisodeInfo,
  EpisodeOrder,
  ExternalIds,
  MediaCandidate,
  MetadataProvider,
  SearchOptions,
  TitleDetails,
} from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { ProviderCache } from "./cache.ts";
import { lang3, ProviderError, ProviderHttp, regionOf, yearOf } from "./http.ts";
import { dropPlaceholderTitles, isPlaceholderTitle } from "./tmdb.ts";
import { bestTrailer, youtubeWatchUrl } from "./trailer.ts";

export type TvdbOptions = {
  /** Project API key from thetvdb.com. */
  apiKey: string;
  /** Subscriber PIN, needed with a user-supported key. */
  pin?: string;
  language?: string;
  cache?: ProviderCache;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Requests per second. TheTVDB names no limit; stay polite. */
  rateLimit?: number;
  ttlSeconds?: { search: number; details: number };
};

type TvdbSearchResult = {
  tvdb_id: string;
  name: string;
  year?: string;
  first_air_time?: string;
  image_url?: string;
  thumbnail?: string;
  translations?: Record<string, string>;
  aliases?: string[];
  /** ISO 3166 alpha-3, lower case. */
  country?: string;
  type?: string;
};
type TvdbRecord = { id: number; name: string; year?: string; firstAired?: string; image?: string; originalLanguage?: string };
type TvdbExtended = {
  /** `type`: 3 is a series' background, 15 a film's. */
  artworks?: { type?: number; image?: string; score?: number; language?: string | null }[] | null;
  genres?: { name: string }[] | null;
  /** Lists of titles; the official ones are the collections, the others are made by users. */
  lists?: { id: number; name: string; isOfficial?: boolean }[] | null;
  characters?: { peopleType?: string; personName?: string }[] | null;
  /** `country`: ISO 3166 alpha-3, lower case. */
  contentRatings?: { name: string; country?: string }[] | null;
  originalNetwork?: { name?: string } | null;
  latestNetwork?: { name?: string } | null;
  trailers?: { url?: string; language?: string; name?: string }[] | null;
  originalLanguage?: string | null;
  /** Series only, in the original language. */
  overview?: string | null;
};
type TvdbTranslation = { name?: string; overview?: string | null };
type TvdbEpisode = {
  id?: number;
  overview?: string | null;
  seasonNumber: number;
  number: number;
  absoluteNumber?: number;
  name?: string | null;
  aired?: string | null;
  runtime?: number | null;
  image?: string | null;
};
type TvdbEpisodePage = { data: { series?: TvdbRecord; episodes: TvdbEpisode[] }; links?: { next?: string | null } };

/** Artworks have a whole address, the pictures of episodes often only the path (`/banners/episodes/…`). */
const pictureUrl = (image?: string | null) => (image?.startsWith("/") ? `https://artworks.thetvdb.com${image}` : image || undefined);

const BACKGROUND = { series: 3, movie: 15 };

/** TheTVDB says neither "official" nor "teaser", only what somebody called the trailer. */
const trailersOf = (list: TvdbExtended["trailers"]) =>
  (list ?? []).flatMap(({ url: link, language, name }) => {
    const url = youtubeWatchUrl(link);
    // Not "Unofficial" or "Inoffizieller"
    const official = /(?<!\b(?:un|in|non)[- ]?)offi[cz]i/i.test(name ?? "");
    return url ? [{ url, language, name, official, teaser: /teaser/i.test(name ?? "") }] : [];
  });

const COUNTRIES: Record<string, string> = { usa: "US", gbr: "GB", aus: "AU", nzl: "NZ", can: "CA" };

/** For the age ratings: the countries of the title languages. */
const RATED_IN: Record<string, string> = {
  US: "usa",
  GB: "gbr",
  DE: "deu",
  AT: "aut",
  CH: "che",
  FR: "fra",
  ES: "esp",
  IT: "ita",
  JP: "jpn",
  NL: "nld",
  PT: "prt",
  BR: "bra",
  PL: "pol",
  SE: "swe",
  DK: "dnk",
  FI: "fin",
  NO: "nor",
  RU: "rus",
  TR: "tur",
  CZ: "cze",
  HU: "hun",
  KR: "kor",
  CN: "chn",
};

/** TheTVDB season types: what namarr calls "aired" is TVDB's "default". */
const SEASON_TYPE: Record<EpisodeOrder, string> = { aired: "default", dvd: "dvd", absolute: "absolute" };

/**
 * TheTVDB v4. Sonarr and Jellyfin count episodes the TVDB way, so a library organised by them
 * keeps its numbering. Needs a project API key, with a user-supported key also the subscriber PIN.
 */
export class TvdbProvider implements MetadataProvider {
  readonly name = "tvdb";
  private readonly http: ProviderHttp;
  private readonly baseUrl: string;
  private readonly ttl: { search: number; details: number };
  private token?: Promise<string>;

  constructor(private readonly options: TvdbOptions) {
    this.http = new ProviderHttp(this.name, {
      cache: options.cache,
      fetch: options.fetch,
      minTime: Math.ceil(1000 / (options.rateLimit ?? 10)),
    });
    this.baseUrl = options.baseUrl ?? "https://api4.thetvdb.com/v4";
    this.ttl = options.ttlSeconds ?? { search: 24 * 3600, details: 7 * 24 * 3600 };
  }

  onAnswer(listener: AnswerListener) {
    return this.http.onAnswer(listener);
  }

  /** The bearer token lives a month; one login per process is enough. */
  private login(): Promise<string> {
    this.token ??= (async () => {
      const res = await this.http.request(`${this.baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(this.options.pin ? { apikey: this.options.apiKey, pin: this.options.pin } : { apikey: this.options.apiKey }),
      });
      if (res.status === 401) throw new ProviderError(msg("providers_tvdb_invalidKey"), 401);
      if (!res.ok) throw new ProviderError(`TheTVDB: HTTP ${res.status}`, res.status);
      const body = (await res.json()) as { data?: { token?: string } };
      if (!body.data?.token) throw new ProviderError(msg("providers_tvdb_noToken"));
      return body.data.token;
    })();
    this.token.catch(() => (this.token = undefined));
    return this.token;
  }

  /** GET with cache; a 404 becomes undefined, an expired token one new login. */
  private async get<T>(
    path: string,
    params: Record<string, string | number | undefined>,
    ttl: number,
    slim = (answer: T) => answer,
    fresh = false,
  ): Promise<T | undefined> {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      if (v !== undefined && v !== "") query.set(k, String(v));
    }
    const qs = query.size ? `?${query}` : "";
    return this.http.cached(
      `${path}${qs}`,
      ttl,
      async () => {
        for (let attempt = 0; ; attempt++) {
          const token = await this.login();
          const res = await this.http.request(`${this.baseUrl}${path}${qs}`, {
            headers: { accept: "application/json", authorization: `Bearer ${token}` },
          });
          if (res.status === 401 && attempt === 0) {
            this.token = undefined;
            continue;
          }
          if (res.status === 404) return undefined as T;
          if (res.status === 401) throw new ProviderError(msg("providers_tvdb_invalidKey"), 401);
          if (!res.ok) throw new ProviderError(`TheTVDB: HTTP ${res.status}`, res.status);
          return slim((await res.json()) as T);
        }
      },
      fresh,
    );
  }

  private language(opts?: { language?: string }) {
    return lang3(opts?.language ?? this.options.language);
  }

  private candidate(kind: "movie" | "series", r: TvdbSearchResult, lang: string): MediaCandidate {
    const translated = r.translations?.[lang];
    const title = translated || r.name;
    // The file may carry the title of any language: "Money Heist" for "Haus des Geldes".
    const aliases = [...new Set([...(r.aliases ?? []), ...Object.values(r.translations ?? {})])].filter(
      (t) => t && t !== title && t !== r.name,
    );
    const country = r.country && COUNTRIES[r.country.toLowerCase()];
    return {
      provider: this.name,
      id: String(r.tvdb_id),
      kind,
      title,
      originalTitle: title !== r.name ? r.name : undefined,
      aliases: aliases.length ? aliases : undefined,
      countries: country ? [country] : undefined,
      year: r.year ? Number(r.year) : yearOf(r.first_air_time),
      poster: r.thumbnail || r.image_url || undefined,
    };
  }

  private async search(kind: "movie" | "series", query: string, opts?: SearchOptions) {
    const lang = this.language(opts);
    const params = { query, type: kind, year: opts?.year, limit: 10 };
    let res = await this.get<{ data: TvdbSearchResult[] }>("/search", params, this.ttl.search);
    // The parsed year can be off (premiere vs. first episode); retry without it.
    if (!res?.data?.length && opts?.year) res = await this.get("/search", { ...params, year: undefined }, this.ttl.search);
    return (res?.data ?? []).slice(0, 10).map((r) => this.candidate(kind, r, lang));
  }

  searchMovie(query: string, opts?: SearchOptions) {
    return this.search("movie", query, opts);
  }

  searchSeries(query: string, opts?: SearchOptions) {
    return this.search("series", query, opts);
  }

  async details(kind: "movie" | "series", id: string, opts?: DetailsOptions): Promise<MediaCandidate> {
    const found = await this.record(kind, id, this.language(opts));
    if (!found) throw new ProviderError(msg("providers_tvdb_idNotFound", { id }), 404);
    if (opts?.full) found.details = await this.extended(kind, id, opts.language ?? this.options.language);
    return found;
  }

  /** Genres and collections are in English unless somebody translated them. */
  private async extended(kind: "movie" | "series", id: string, language?: string): Promise<TitleDetails> {
    const movie = kind === "movie";
    const ask = (fresh = false) =>
      this.get<{ data: TvdbExtended }>(
        `/${movie ? "movies" : "series"}/${id}/extended`,
        // A series with `short` comes without its pictures
        {},
        this.ttl.details,
        // Other pictures, the cast and more would fill the cache
        ({ data: d }) => ({
          data: {
            genres: d.genres?.map(({ name }) => ({ name })),
            lists: d.lists?.filter((l) => l.isOfficial).map(({ id, name }) => ({ id, name })),
            characters: d.characters?.filter((c) => c.peopleType === "Director").map(({ personName }) => ({ personName })),
            contentRatings: d.contentRatings?.map(({ name, country }) => ({ name, country })),
            originalNetwork: d.originalNetwork && { name: d.originalNetwork.name },
            latestNetwork: d.latestNetwork && { name: d.latestNetwork.name },
            originalLanguage: d.originalLanguage,
            overview: d.overview,
            // The best of each language: which one is wanted is not part of this answer
            trailers: [...new Set((d.trailers ?? []).map((t) => t.language))].flatMap((language) => {
              const best = bestTrailer(trailersOf(d.trailers?.filter((t) => t.language === language)), "", "");
              return best ? [{ url: best.url, language, name: best.name }] : [];
            }),
            // The best rated background, without a title written on it where there is one
            artworks: (d.artworks ?? [])
              .filter((a) => a.type === BACKGROUND[kind] && a.image)
              .sort((a, b) => Number(Boolean(a.language)) - Number(Boolean(b.language)) || (b.score ?? 0) - (a.score ?? 0))
              .slice(0, 1)
              .map(({ type, image }) => ({ type, image })),
          },
        }),
        fresh,
      );
    let res = await ask();
    // Cached by an earlier version, which kept no trailers (and before that no pictures)
    if (res?.data && !res.data.trailers) res = await ask(true);
    const d = res?.data;
    const country = RATED_IN[regionOf(language)];
    const details: TitleDetails = {
      genres: d?.genres?.map((g) => g.name).filter(Boolean),
      certification: d?.contentRatings?.find((r) => country && r.country?.toLowerCase() === country)?.name || undefined,
      backdrop: d?.artworks?.[0]?.image,
      overview: d && (await this.overview(`/${movie ? "movies" : "series"}/${id}`, lang3(language), d)),
      trailerUrl: bestTrailer(trailersOf(d?.trailers), lang3(language), "eng")?.url,
    };
    if (!movie) return { ...details, network: d?.originalNetwork?.name || d?.latestNetwork?.name || undefined };
    // A film can be on several: "The Avengers Collection" is meant, not "Marvel Cinematic Universe"
    const list = d?.lists?.find((l) => /collection$/i.test(l.name)) ?? d?.lists?.[0];
    const directors = d?.characters?.map((c) => c.personName).filter((n): n is string => Boolean(n));
    return { ...details, directors, collection: list && (await this.listName(list, lang3(language))) };
  }

  private translation(path: string, lang: string) {
    return this.get<{ data?: TvdbTranslation }>(`${path}/translations/${lang}`, {}, this.ttl.details);
  }

  /** In the title language, else in English or the original one. */
  private async overview(path: string, lang: string, d: TvdbExtended): Promise<string | undefined> {
    for (const language of new Set([lang, "eng", d.originalLanguage])) {
      const found = language ? (await this.translation(path, language))?.data?.overview?.trim() : undefined;
      if (found) return found;
    }
    return d.overview?.trim() || undefined;
  }

  private async listName(list: { id: number; name: string }, lang: string): Promise<string> {
    if (lang === "eng") return list.name;
    type Translation = { name?: string };
    const res = await this.get<{ data?: Translation | Translation[] }>(`/lists/${list.id}/translations/${lang}`, {}, this.ttl.details);
    return [res?.data].flat()[0]?.name || list.name;
  }

  private async record(kind: "movie" | "series", id: string, lang: string): Promise<MediaCandidate | undefined> {
    const path = kind === "movie" ? `/movies/${id}` : `/series/${id}`;
    const base = await this.get<{ data: TvdbRecord }>(path, {}, this.ttl.details);
    if (!base?.data) return undefined;
    const translation = await this.translation(path, lang);
    const r = base.data;
    const title = translation?.data?.name || r.name;
    return {
      provider: this.name,
      id: String(r.id),
      kind,
      title,
      originalTitle: title !== r.name ? r.name : undefined,
      year: r.year ? Number(r.year) : yearOf(r.firstAired),
      poster: r.image || undefined,
    };
  }

  async findById(kind: "movie" | "series", ids: ExternalIds, opts?: { language?: string }) {
    const lang = this.language(opts);
    if (ids.tvdb) {
      const found = await this.record(kind, ids.tvdb, lang);
      if (found) return found;
    }
    for (const remote of [ids.imdb, ids.tmdb]) {
      if (!remote) continue;
      const res = await this.get<{ data: { series?: { id: number }; movie?: { id: number } }[] }>(
        `/search/remoteid/${remote}`,
        {},
        this.ttl.details,
      );
      const hit = res?.data?.map((d) => (kind === "movie" ? d.movie : d.series)).find(Boolean);
      if (hit) return this.record(kind, String(hit.id), lang);
    }
    return undefined;
  }

  async episodes(
    seriesId: string,
    opts?: { season?: number; language?: string; order?: EpisodeOrder; fresh?: boolean },
  ): Promise<EpisodeInfo[]> {
    const order = opts?.order ?? "aired";
    const lang = this.language(opts);
    const { episodes, series } = await this.episodesIn(seriesId, order, lang, opts?.fresh);
    // Untranslated titles: take them from the original language, then from English.
    for (const fallback of [...new Set([series?.originalLanguage, "eng"])]) {
      if (!fallback || fallback === lang) continue;
      const missing = episodes.filter((e) => isPlaceholderTitle(e.title));
      if (!missing.length) break;
      const other = await this.episodesIn(seriesId, order, fallback, opts?.fresh);
      const byKey = new Map(other.episodes.map((e) => [`${e.season}x${e.episode}`, e.title]));
      for (const e of missing) {
        const title = byKey.get(`${e.season}x${e.episode}`);
        if (!isPlaceholderTitle(title)) e.title = title;
      }
    }
    dropPlaceholderTitles(episodes);
    return opts?.season === undefined ? episodes : episodes.filter((e) => e.season === opts.season);
  }

  /** All pages of one season type in one language; without that translation the original titles. */
  private async episodesIn(seriesId: string, order: EpisodeOrder, lang: string, fresh?: boolean) {
    const type = SEASON_TYPE[order];
    const raw: TvdbEpisode[] = [];
    let series: TvdbRecord | undefined;
    let path = `/series/${seriesId}/episodes/${type}/${lang}`;
    for (let page = 0; page < 50; page++) {
      let res = await this.get<TvdbEpisodePage>(path, { page }, this.ttl.details, undefined, fresh);
      if (!res && page === 0) {
        path = `/series/${seriesId}/episodes/${type}`;
        res = await this.get<TvdbEpisodePage>(path, { page }, this.ttl.details, undefined, fresh);
      }
      if (!res) break;
      series ??= res.data.series;
      raw.push(...res.data.episodes);
      if (!res.links?.next) break;
    }
    const episodes = raw.map((e) => this.episode(e, order));
    // Absolute numbers count through the regular seasons when TVDB has none.
    if (order !== "absolute" && episodes.every((e) => e.season === 0 || e.absolute === undefined)) {
      let abs = 0;
      for (const e of episodes.filter((x) => x.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode)) e.absolute = ++abs;
    }
    return { episodes, series };
  }

  private episode(e: TvdbEpisode, order: EpisodeOrder): EpisodeInfo {
    const absolute = e.absoluteNumber && e.absoluteNumber > 0 ? e.absoluteNumber : undefined;
    // Absolute order: one long season, as with TMDB's absolute episode groups.
    const [season, episode] = order === "absolute" && e.seasonNumber > 0 ? [1, absolute ?? e.number] : [e.seasonNumber, e.number];
    return {
      season,
      episode,
      absolute,
      title: e.name || undefined,
      airDate: e.aired || undefined,
      overview: e.overview?.trim() || undefined,
      id: e.id ? String(e.id) : undefined,
      runtime: e.runtime || undefined,
      still: pictureUrl(e.image),
    };
  }
}
