import type { AnswerListener, DetailsOptions, EpisodeInfo, ExternalIds, MediaCandidate, MetadataProvider } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { ProviderCache } from "./cache.ts";
import { ProviderError, ProviderHttp, yearOf } from "./http.ts";

export type TvmazeOptions = {
  cache?: ProviderCache;
  fetch?: typeof fetch;
  baseUrl?: string;
  ttlSeconds?: { search: number; details: number };
};

type TvmazeShow = {
  id: number;
  name: string;
  premiered?: string | null;
  image?: { medium?: string; original?: string } | null;
  externals?: { thetvdb?: number | null; imdb?: string | null };
  rating?: { average?: number | null } | null;
  network?: { country?: { code?: string } | null } | null;
  webChannel?: { country?: { code?: string } | null } | null;
  genres?: string[];
  summary?: string | null;
  _embedded?: { images?: { type?: string; main?: boolean; resolutions?: { original?: { url?: string } } }[] };
};
type TvmazeEpisode = {
  id?: number;
  summary?: string | null;
  season: number;
  number: number | null;
  name?: string | null;
  airdate?: string | null;
  type?: string;
  runtime?: number | null;
  image?: { medium?: string | null } | null;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML as plain text: a paragraph a line, the entities as their characters. */
function plainText(html: string | null | undefined): string | undefined {
  const text = html
    ?.replace(/<\/p>\s*|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
      const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
  return text?.trim() || undefined;
}

/**
 * TVmaze: free, no key. Series only, titles mostly in English (or the original language).
 * A fallback for everyone without a TMDB or TVDB key; also knows TVDB and IMDb IDs.
 */
export class TvmazeProvider implements MetadataProvider {
  readonly name = "tvmaze";
  private readonly http: ProviderHttp;
  private readonly baseUrl: string;
  private readonly ttl: { search: number; details: number };

  constructor(options: TvmazeOptions = {}) {
    // TVmaze allows 20 calls per 10 seconds per IP.
    this.http = new ProviderHttp(this.name, { cache: options.cache, fetch: options.fetch, minTime: 500, maxConcurrent: 2 });
    this.baseUrl = options.baseUrl ?? "https://api.tvmaze.com";
    this.ttl = options.ttlSeconds ?? { search: 24 * 3600, details: 7 * 24 * 3600 };
  }

  onAnswer(listener: AnswerListener) {
    return this.http.onAnswer(listener);
  }

  private async get<T>(path: string, ttl: number, fresh = false): Promise<T | undefined> {
    return this.http.cached(
      path,
      ttl,
      async () => {
        const res = await this.http.request(`${this.baseUrl}${path}`, { headers: { accept: "application/json" } });
        if (res.status === 404) return undefined as T;
        if (!res.ok) throw new ProviderError(`TVmaze: HTTP ${res.status}`, res.status);
        return (await res.json()) as T;
      },
      fresh,
    );
  }

  private show(s: TvmazeShow): MediaCandidate {
    const country = s.network?.country?.code ?? s.webChannel?.country?.code;
    return {
      provider: this.name,
      id: String(s.id),
      kind: "series",
      title: s.name,
      year: yearOf(s.premiered),
      countries: country ? [country] : undefined,
      poster: s.image?.medium ?? undefined,
      rating: s.rating?.average ?? undefined,
      // TVmaze answers with its IDs in other databases right away: nothing more to look up.
      ids: {
        ...(s.externals?.imdb ? { imdb: s.externals.imdb } : {}),
        ...(s.externals?.thetvdb ? { tvdb: String(s.externals.thetvdb) } : {}),
      },
    };
  }

  async searchMovie(): Promise<MediaCandidate[]> {
    return [];
  }

  async searchSeries(query: string) {
    const res = await this.get<{ show: TvmazeShow }[]>(`/search/shows?q=${encodeURIComponent(query)}`, this.ttl.search);
    return (res ?? []).slice(0, 10).map((r) => this.show(r.show));
  }

  async details(kind: "movie" | "series", id: string, opts?: DetailsOptions) {
    if (kind === "movie") throw new ProviderError(msg("providers_tvmaze_noMovies"));
    // https://www.tvmaze.com/api#embedding: the pictures come with the show
    const show = await this.get<TvmazeShow>(`/shows/${id}${opts?.full ? "?embed=images" : ""}`, this.ttl.details);
    if (!show) throw new ProviderError(msg("providers_tvmaze_idNotFound", { id }), 404);
    const found = this.show(show);
    if (!opts?.full) return found;
    const backgrounds = show._embedded?.images?.filter((i) => i.type === "background") ?? [];
    found.details = {
      genres: show.genres,
      overview: plainText(show.summary),
      backdrop: (backgrounds.find((i) => i.main) ?? backgrounds[0])?.resolutions?.original?.url,
    };
    return found;
  }

  async findById(kind: "movie" | "series", ids: ExternalIds) {
    if (kind === "movie") return undefined;
    const lookups = [ids.tvdb && `thetvdb=${ids.tvdb}`, ids.imdb && `imdb=${ids.imdb}`].filter(Boolean);
    for (const q of lookups) {
      const show = await this.get<TvmazeShow>(`/lookup/shows?${q}`, this.ttl.details);
      if (show) return this.show(show);
    }
    return undefined;
  }

  async episodes(seriesId: string, opts?: { season?: number; fresh?: boolean }): Promise<EpisodeInfo[]> {
    const raw = (await this.get<TvmazeEpisode[]>(`/shows/${seriesId}/episodes?specials=1`, this.ttl.details, opts?.fresh)) ?? [];
    const out: EpisodeInfo[] = [];
    let special = 0;
    for (const e of raw) {
      // Specials carry no number; like everywhere else they become season 0.
      const isSpecial = e.number === null || e.type?.includes("special");
      const info: EpisodeInfo = {
        season: isSpecial ? 0 : e.season,
        episode: isSpecial ? ++special : e.number!,
        title: e.name || undefined,
        airDate: e.airdate || undefined,
        // TVmaze writes its summaries as HTML
        overview: plainText(e.summary),
        id: e.id ? String(e.id) : undefined,
        runtime: e.runtime || undefined,
        still: e.image?.medium || undefined,
      };
      out.push(info);
    }
    let abs = 0;
    for (const e of out.filter((x) => x.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode)) e.absolute = ++abs;
    return opts?.season === undefined ? out : out.filter((e) => e.season === opts.season);
  }
}
