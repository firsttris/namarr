import {
  type AnswerListener,
  type DetailsOptions,
  type EpisodeInfo,
  type EpisodeOrder,
  type ExternalIds,
  type FilmCollection,
  type MediaCandidate,
  type MetadataProvider,
  type SearchOptions,
  type TitleImages,
  titleSimilarity,
} from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { ProviderCache } from "./cache.ts";
import { lang2, ProviderError, ProviderHttp, regionOf, VIDEO_LANGUAGES } from "./http.ts";
import { bestTrailer, youtubeUrl } from "./trailer.ts";

export type TmdbOptions = {
  /** v3 API key or v4 read access token. Every user brings their own. */
  apiKey: string;
  language?: string;
  cache?: ProviderCache;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Requests per second; TMDB allows roughly 50. */
  rateLimit?: number;
  ttlSeconds?: { search: number; details: number };
};

const IMAGE_BASE = "https://image.tmdb.org/t/p/w185";
const BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280";
const STILL_BASE = "https://image.tmdb.org/t/p/w300";
const yearOf = (date?: string | null) => (date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : undefined);

type TmdbExternalIds = { imdb_id?: string | null; tvdb_id?: number | null };
type TmdbVideo = { site?: string; type?: string; key?: string; official?: boolean; iso_639_1?: string | null };
type TmdbMovie = {
  id: number;
  title: string;
  original_title?: string;
  release_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string | null;
  tagline?: string | null;
  runtime?: number | null;
  vote_average?: number;
  vote_count?: number;
  imdb_id?: string | null;
  external_ids?: TmdbExternalIds;
  genres?: { name: string }[];
  belongs_to_collection?: { id?: number; name?: string } | null;
  credits?: { crew?: { job?: string; name: string }[] };
  release_dates?: { results?: { iso_3166_1: string; release_dates: { certification?: string }[] }[] };
  videos?: { results?: TmdbVideo[] };
};
type TmdbTv = {
  id: number;
  name: string;
  original_name?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string | null;
  tagline?: string | null;
  episode_run_time?: number[];
  vote_average?: number;
  vote_count?: number;
  external_ids?: TmdbExternalIds;
  number_of_episodes?: number;
  original_language?: string;
  origin_country?: string[];
  seasons?: { season_number: number; episode_count: number; poster_path?: string | null }[];
  genres?: { name: string }[];
  networks?: { name: string }[];
  content_ratings?: { results?: { iso_3166_1: string; rating?: string }[] };
  videos?: { results?: TmdbVideo[] };
};

/**
 * A title TMDB fills in when nobody translated the episode: "Episode 5", "Folge 5", "Épisode 5",
 * a bare number, or nothing. Such a title must not end up in a file name.
 */
export function isPlaceholderTitle(title: string | undefined): boolean {
  if (!title?.trim()) return true;
  return NUMBERED_TITLE.test(title.trim()) || /^\d+$/.test(title.trim());
}
const NUMBERED_TITLE =
  /^(episode|folge|épisode|episodio|epizod|aflevering|afl\.?|odcinek|avsnitt|jakso|capítulo|エピソード|第)\s*\d+\s*(話)?$/i;

/**
 * Takes the placeholders out that no language had a title for. A bare number stays when it is not the
 * episode's own: "1969" is an episode of Stargate.
 */
export function dropPlaceholderTitles(episodes: EpisodeInfo[]): EpisodeInfo[] {
  for (const e of episodes) {
    const title = e.title?.trim() ?? "";
    if (NUMBERED_TITLE.test(title) || (/^\d+$/.test(title) && Number(title) === e.episode)) e.title = undefined;
  }
  return episodes;
}
type TmdbEpisode = {
  id?: number;
  overview?: string | null;
  still_path?: string | null;
  season_number: number;
  episode_number: number;
  name?: string;
  air_date?: string | null;
  order?: number;
  runtime?: number | null;
};
type TmdbEpisodeGroup = { id: string; type: number; name: string; episode_count: number };

/** The credits of a film name hundreds of people. */
const directorsOnly = (m: TmdbMovie): TmdbMovie =>
  m.credits ? { ...m, credits: { crew: m.credits.crew?.filter((c) => c.job === "Director").map(({ job, name }) => ({ job, name })) } } : m;

/** Of all the videos of a title, only the trailer to show goes into the cache. */
function trailerOnly<T extends { videos?: { results?: TmdbVideo[] } }>(answer: T, language: string): T {
  if (!answer.videos) return answer;
  const found = (answer.videos.results ?? []).flatMap((v) => {
    const url = v.site === "YouTube" && (v.type === "Trailer" || v.type === "Teaser") ? youtubeUrl(v.key) : undefined;
    return url ? [{ url, language: v.iso_639_1 ?? undefined, official: v.official, teaser: v.type === "Teaser", video: v }] : [];
  });
  const best = bestTrailer(found, language, "en")?.video;
  const results = best ? [{ site: best.site, type: best.type, key: best.key }] : [];
  return { ...answer, videos: { results } };
}

const titlesOf = (c: MediaCandidate) => [c.title, c.originalTitle, ...(c.aliases ?? [])].filter((t): t is string => Boolean(t));

/** TMDB episode group types: 2 = absolute, 3 = DVD. */
const GROUP_TYPE: Record<Exclude<EpisodeOrder, "aired">, number> = { absolute: 2, dvd: 3 };

export class TmdbProvider implements MetadataProvider {
  readonly name = "tmdb";
  private readonly http: ProviderHttp;
  private readonly baseUrl: string;
  private readonly ttl: { search: number; details: number };

  constructor(private readonly options: TmdbOptions) {
    const rate = options.rateLimit ?? 40;
    this.http = new ProviderHttp(this.name, {
      cache: options.cache,
      fetch: options.fetch,
      minTime: Math.ceil(1000 / rate),
      maxConcurrent: 8,
    });
    this.baseUrl = options.baseUrl ?? "https://api.themoviedb.org/3";
    this.ttl = options.ttlSeconds ?? { search: 24 * 3600, details: 7 * 24 * 3600 };
  }

  onAnswer(listener: AnswerListener) {
    return this.http.onAnswer(listener);
  }

  /** `slim` takes out of a large answer what goes into the cache. */
  private async get<T>(
    path: string,
    params: Record<string, string | number | undefined>,
    ttl: number,
    slim = (answer: T) => answer,
    fresh = false,
  ): Promise<T> {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      if (v !== undefined && v !== "") query.set(k, String(v));
    }
    const key = `${path}?${query}`;
    return this.http.cached(
      key,
      ttl,
      async () => {
        const bearer = this.options.apiKey.startsWith("eyJ");
        if (!bearer) query.set("api_key", this.options.apiKey);
        const headers: Record<string, string> = { accept: "application/json" };
        if (bearer) headers.authorization = `Bearer ${this.options.apiKey}`;
        const res = await this.http.request(`${this.baseUrl}${path}?${query}`, { headers });
        if (res.status === 401) throw new ProviderError(msg("providers_tmdb_invalidKey"), 401);
        if (!res.ok) throw new ProviderError(`TMDB: HTTP ${res.status}`, res.status);
        return slim((await res.json()) as T);
      },
      fresh,
    );
  }

  private language(opts?: { language?: string }) {
    return opts?.language ?? this.options.language;
  }

  private movie(m: TmdbMovie): MediaCandidate {
    return {
      provider: this.name,
      id: String(m.id),
      kind: "movie",
      title: m.title,
      originalTitle: m.original_title && m.original_title !== m.title ? m.original_title : undefined,
      year: yearOf(m.release_date),
      poster: m.poster_path ? IMAGE_BASE + m.poster_path : undefined,
      rating: m.vote_average || undefined,
      votes: m.vote_count,
    };
  }

  private tv(t: TmdbTv): MediaCandidate {
    return {
      provider: this.name,
      id: String(t.id),
      kind: "series",
      title: t.name,
      originalTitle: t.original_name && t.original_name !== t.name ? t.original_name : undefined,
      year: yearOf(t.first_air_date),
      poster: t.poster_path ? IMAGE_BASE + t.poster_path : undefined,
      countries: t.origin_country?.length ? t.origin_country : undefined,
      episodeCount: t.number_of_episodes,
      rating: t.vote_average || undefined,
      votes: t.vote_count,
    };
  }

  /**
   * TMDB finds a title in every language but answers only in ours: "Money Heist" comes back as "Haus des
   * Geldes / La casa de papel". When no result is called like the query, the same search in English adds
   * those names; is that not it either (romaji titles), the first result's other titles are looked up. The search
   * itself worked, so neither of the two may fail it.
   */
  private async withAliases(
    kind: "movie" | "series",
    query: string,
    opts: SearchOptions | undefined,
    found: MediaCandidate[],
  ): Promise<MediaCandidate[]> {
    const known = () => found.some((c) => titlesOf(c).some((t) => titleSimilarity(query, t) === 1));
    const add = (c: MediaCandidate, titles: (string | undefined)[]) => {
      const fresh = titles.filter((t): t is string => Boolean(t) && !titlesOf(c).includes(t!));
      if (fresh.length) c.aliases = [...(c.aliases ?? []), ...new Set(fresh)];
    };
    if (!found.length || known()) return found;
    if (!/^en/i.test(this.language(opts) ?? "en")) {
      const english = await (kind === "movie"
        ? this.movieSearch(query, opts?.year, "en-US")
        : this.tvSearch(query, opts?.year, "en-US")
      ).catch(() => []);
      for (const c of found) add(c, [english.find((e) => e.id === c.id)?.title]);
      if (known()) return found;
    }
    const first = found[0]!;
    type Titles = { titles?: { title: string }[]; results?: { title: string }[] };
    const other = await this.get<Titles>(
      `/${kind === "movie" ? "movie" : "tv"}/${first.id}/alternative_titles`,
      {},
      this.ttl.details,
    ).catch(() => undefined);
    add(
      first,
      (other?.titles ?? other?.results ?? []).map((t) => t.title),
    );
    return found;
  }

  async searchMovie(query: string, opts?: SearchOptions) {
    const found = await this.movieSearch(query, opts?.year, this.language(opts));
    return opts?.aliases ? this.withAliases("movie", query, opts, found) : found;
  }

  private async movieSearch(query: string, year?: number, language?: string) {
    const params = { query, year, language, include_adult: "false" };
    let res = await this.get<{ results: TmdbMovie[] }>("/search/movie", params, this.ttl.search);
    // The parsed year can be off (festival vs. release); retry without it.
    if (!res.results.length && year) {
      res = await this.get("/search/movie", { ...params, year: undefined }, this.ttl.search);
    }
    return res.results.slice(0, 10).map((m) => this.movie(m));
  }

  async searchSeries(query: string, opts?: SearchOptions) {
    const found = await this.tvSearch(query, opts?.year, this.language(opts));
    return opts?.aliases ? this.withAliases("series", query, opts, found) : found;
  }

  private async tvSearch(query: string, year?: number, language?: string) {
    const params = { query, first_air_date_year: year, language };
    let res = await this.get<{ results: TmdbTv[] }>("/search/tv", params, this.ttl.search);
    if (!res.results.length && year) {
      res = await this.get("/search/tv", { ...params, first_air_date_year: undefined }, this.ttl.search);
    }
    return res.results.slice(0, 10).map((t) => this.tv(t));
  }

  /** With the IDs in other databases (`external_ids`), for `{imdb}` and `{tvdb}`; `full` also with collection, genres … */
  async details(kind: "movie" | "series", id: string, opts?: DetailsOptions) {
    const extra = opts?.full ? (kind === "movie" ? ",credits,release_dates,videos" : ",content_ratings,videos") : "";
    const language = lang2(this.language(opts));
    const params = {
      language: this.language(opts),
      append_to_response: `external_ids${extra}`,
      // Without it TMDB lists only the videos in `language`; `null` are those without one
      include_video_language: opts?.full ? [...new Set([language, "en", "null", ...VIDEO_LANGUAGES])].join(",") : undefined,
    };
    const region = regionOf(this.language(opts));
    const names = (list?: { name: string }[]) => list?.map((x) => x.name).filter(Boolean);
    const trailer = (videos?: { results?: TmdbVideo[] }) => youtubeUrl(videos?.results?.[0]?.key);
    const withIds = (c: MediaCandidate, external?: TmdbExternalIds, imdb?: string | null): MediaCandidate => ({
      ...c,
      ids: {
        tmdb: c.id,
        ...((imdb ?? external?.imdb_id) ? { imdb: (imdb ?? external?.imdb_id)! } : {}),
        ...(external?.tvdb_id ? { tvdb: String(external.tvdb_id) } : {}),
      },
    });
    if (kind === "movie") {
      const m = await this.get<TmdbMovie>(`/movie/${id}`, params, this.ttl.details, (answer) =>
        trailerOnly(directorsOnly(answer), language),
      );
      const movie = withIds(this.movie(m), m.external_ids, m.imdb_id);
      if (!opts?.full) return movie;
      const releases = m.release_dates?.results?.find((r) => r.iso_3166_1 === region)?.release_dates;
      movie.details = {
        collection: m.belongs_to_collection?.name || undefined,
        collectionId: m.belongs_to_collection?.id ? String(m.belongs_to_collection.id) : undefined,
        genres: names(m.genres),
        directors: names(m.credits?.crew),
        certification: releases?.find((r) => r.certification)?.certification,
        overview: m.overview?.trim() || undefined,
        tagline: m.tagline?.trim() || undefined,
        runtime: m.runtime && m.runtime > 0 ? m.runtime : undefined,
        rating: m.vote_average && m.vote_average > 0 ? m.vote_average : undefined,
        backdrop: m.backdrop_path ? BACKDROP_BASE + m.backdrop_path : undefined,
        trailerUrl: trailer(m.videos),
      };
      return movie;
    }
    const t = await this.get<TmdbTv>(`/tv/${id}`, params, this.ttl.details, (answer) => trailerOnly(answer, language));
    const series = withIds(this.tv(t), t.external_ids);
    if (!opts?.full) return series;
    series.details = {
      genres: names(t.genres),
      network: t.networks?.[0]?.name || undefined,
      certification: t.content_ratings?.results?.find((r) => r.iso_3166_1 === region)?.rating || undefined,
      overview: t.overview?.trim() || undefined,
      tagline: t.tagline?.trim() || undefined,
      runtime: t.episode_run_time?.[0] && t.episode_run_time[0] > 0 ? t.episode_run_time[0] : undefined,
      rating: t.vote_average && t.vote_average > 0 ? t.vote_average : undefined,
      backdrop: t.backdrop_path ? BACKDROP_BASE + t.backdrop_path : undefined,
      trailerUrl: trailer(t.videos),
    };
    return series;
  }

  /** https://developer.themoviedb.org/reference/collection-details */
  async collection(id: string, opts?: { language?: string }): Promise<FilmCollection> {
    type Answer = { id: number; name: string; poster_path?: string | null; parts?: TmdbMovie[] };
    const c = await this.get<Answer>(`/collection/${encodeURIComponent(id)}`, { language: this.language(opts) }, this.ttl.details);
    const parts = (c.parts ?? []).map((m) => {
      const { id, title, year, poster } = this.movie(m);
      return { id, title, year, poster, releaseDate: m.release_date || undefined };
    });
    return { id: String(c.id), name: c.name, poster: c.poster_path ? IMAGE_BASE + c.poster_path : undefined, parts };
  }

  /** Lists available posters and backdrops for a movie or series (for the artwork picker). */
  async images(kind: "movie" | "series", id: string, opts?: { language?: string }): Promise<TitleImages> {
    const lang = (this.language(opts) ?? "en").slice(0, 2).toLowerCase();
    const include = [...new Set([lang, "en", "null"])].join(",");
    type TmdbImg = { file_path: string; iso_639_1?: string | null; width?: number; height?: number; vote_average?: number };
    const res = await this.get<{ posters?: TmdbImg[]; backdrops?: TmdbImg[] }>(
      `/${kind === "movie" ? "movie" : "tv"}/${id}/images`,
      { include_image_language: include },
      this.ttl.details,
    );
    const rank = (img: TmdbImg) => (img.iso_639_1 === lang ? 3 : img.iso_639_1 === null ? 2 : img.iso_639_1 === "en" ? 1 : 0);
    const sortImgs = (list?: TmdbImg[]) =>
      (list ?? [])
        .filter((i) => i.file_path?.startsWith("/"))
        .slice()
        .sort((a, b) => rank(b) - rank(a) || (b.vote_average ?? 0) - (a.vote_average ?? 0));

    return {
      posters: sortImgs(res.posters)
        .slice(0, 24)
        .map((p) => ({
          url: `${IMAGE_BASE}${p.file_path}`,
          preview: `https://image.tmdb.org/t/p/w342${p.file_path}`,
          language: p.iso_639_1 ?? null,
          width: p.width ?? 0,
          height: p.height ?? 0,
        })),
      backdrops: sortImgs(res.backdrops)
        .slice(0, 16)
        .map((b) => ({
          url: `${BACKDROP_BASE}${b.file_path}`,
          preview: `https://image.tmdb.org/t/p/w780${b.file_path}`,
          language: b.iso_639_1 ?? null,
          width: b.width ?? 0,
          height: b.height ?? 0,
        })),
    };
  }

  /** TMDB's own ID, else TVDB or IMDb IDs through `/find`. */
  async findById(kind: "movie" | "series", ids: ExternalIds, opts?: { language?: string }) {
    const orNothing = (e: Error) => {
      if ((e as ProviderError).status === 404) return undefined;
      throw e;
    };
    if (ids.tmdb) {
      const found = await this.details(kind, ids.tmdb, opts).catch(orNothing);
      if (found) return found;
    }
    const language = this.language(opts);
    for (const [source, id] of [
      ["tvdb_id", ids.tvdb],
      ["imdb_id", ids.imdb],
    ] as const) {
      if (!id) continue;
      const res = await this.get<{ movie_results: TmdbMovie[]; tv_results: TmdbTv[] }>(
        `/find/${id}`,
        { external_source: source, language },
        this.ttl.details,
      ).catch(orNothing);
      const hit = kind === "movie" ? res?.movie_results?.[0] : res?.tv_results?.[0];
      if (hit) return kind === "movie" ? this.movie(hit as TmdbMovie) : this.tv(hit as TmdbTv);
    }
    return undefined;
  }

  /** From the show's own answer, the one `episodes` read: no request of its own while that is cached. */
  async seasonPosters(seriesId: string, opts?: { language?: string; fresh?: boolean }) {
    const params = { language: this.language(opts) };
    const show = await this.get<TmdbTv>(`/tv/${seriesId}`, params, this.ttl.details, undefined, opts?.fresh);
    return Object.fromEntries(
      (show.seasons ?? []).flatMap((s) =>
        s.poster_path ? [[s.season_number, { poster: IMAGE_BASE + s.poster_path, episodes: s.episode_count }] as const] : [],
      ),
    );
  }

  async episodes(seriesId: string, opts?: { season?: number; language?: string; order?: EpisodeOrder; fresh?: boolean }) {
    const language = this.language(opts);
    const show = await this.get<TmdbTv>(`/tv/${seriesId}`, { language }, this.ttl.details, undefined, opts?.fresh);
    const list = await this.episodesIn(seriesId, show, { ...opts, language });
    // Untranslated titles: take them from the original language, then from English.
    const fallbacks = [show.original_language, "en-US"].filter(
      (l): l is string => Boolean(l) && l!.slice(0, 2) !== (language ?? "").slice(0, 2),
    );
    for (const fallback of [...new Set(fallbacks)]) {
      const missing = list.filter((e) => isPlaceholderTitle(e.title));
      if (!missing.length) break;
      const other = await this.episodesIn(seriesId, show, { ...opts, language: fallback, seasons: new Set(missing.map((e) => e.season)) });
      const byKey = new Map(other.map((e) => [`${e.season}x${e.episode}`, e.title]));
      for (const e of missing) {
        const title = byKey.get(`${e.season}x${e.episode}`);
        if (!isPlaceholderTitle(title)) e.title = title;
      }
    }
    return dropPlaceholderTitles(list);
  }

  /** Episodes in one language; `seasons` limits the fetch (fallback lookups). */
  private async episodesIn(
    seriesId: string,
    show: TmdbTv,
    opts: { season?: number; language?: string; order?: EpisodeOrder; seasons?: Set<number>; fresh?: boolean },
  ): Promise<EpisodeInfo[]> {
    const { language } = opts;
    const order = opts.order ?? "aired";
    if (order !== "aired") {
      const grouped = await this.groupedEpisodes(seriesId, GROUP_TYPE[order], language, opts.fresh);
      if (grouped) return opts?.season === undefined ? grouped : grouped.filter((e) => e.season === opts.season);
    }
    const seasons = (show.seasons ?? [])
      .map((s) => s.season_number)
      .filter((n) => (opts.season === undefined || n === opts.season) && (!opts.seasons || opts.seasons.has(n)))
      .sort((a, b) => a - b);
    const lists = await Promise.all(
      seasons.map((n) =>
        this.get<{ episodes: TmdbEpisode[] }>(`/tv/${seriesId}/season/${n}`, { language }, this.ttl.details, undefined, opts.fresh),
      ),
    );
    const all = lists.flatMap((l) => l.episodes).map((e) => this.episode(e));
    // Absolute numbers count through the regular seasons in aired order. With only some seasons
    // loaded, each starts after the episodes of the seasons before it (from the show's counts).
    const regular = (show.seasons ?? []).filter((x) => x.season_number > 0);
    const partial = seasons.filter((n) => n > 0).length < regular.length;
    const before = (n: number) => regular.filter((x) => x.season_number < n).reduce((sum, x) => sum + (x.episode_count ?? 0), 0);
    let abs = 0;
    let season: number | undefined;
    for (const e of all.filter((x) => x.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode)) {
      if (partial && e.season !== season) abs = before(e.season);
      season = e.season;
      e.absolute = ++abs;
    }
    return all;
  }

  private episode(e: TmdbEpisode): EpisodeInfo {
    return {
      season: e.season_number,
      episode: e.episode_number,
      title: e.name || undefined,
      airDate: e.air_date || undefined,
      overview: e.overview?.trim() || undefined,
      id: e.id ? String(e.id) : undefined,
      runtime: e.runtime || undefined,
      still: e.still_path ? STILL_BASE + e.still_path : undefined,
    };
  }

  /** Episode groups (DVD, absolute) remap the numbering: each group is a season. */
  private async groupedEpisodes(seriesId: string, type: number, language?: string, fresh?: boolean): Promise<EpisodeInfo[] | undefined> {
    const groups = await this.get<{ results: TmdbEpisodeGroup[] }>(
      `/tv/${seriesId}/episode_groups`,
      {},
      this.ttl.details,
      undefined,
      fresh,
    );
    const group = groups.results.filter((g) => g.type === type).sort((a, b) => b.episode_count - a.episode_count)[0];
    if (!group) return undefined;
    const detail = await this.get<{ groups: { order: number; episodes: TmdbEpisode[] }[] }>(
      `/tv/episode_group/${group.id}`,
      { language },
      this.ttl.details,
      undefined,
      fresh,
    );
    const out: EpisodeInfo[] = [];
    let abs = 0;
    for (const g of [...detail.groups].sort((a, b) => a.order - b.order)) {
      for (const e of [...g.episodes].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        const season = type === GROUP_TYPE.absolute ? 1 : g.order;
        const episode = type === GROUP_TYPE.absolute ? ++abs : (e.order ?? 0) + 1;
        out.push({
          season,
          episode,
          absolute: type === GROUP_TYPE.absolute ? abs : undefined,
          title: e.name || undefined,
          airDate: e.air_date || undefined,
          overview: e.overview?.trim() || undefined,
          still: e.still_path ? STILL_BASE + e.still_path : undefined,
          id: e.id ? String(e.id) : undefined,
        });
      }
    }
    return out;
  }
}
