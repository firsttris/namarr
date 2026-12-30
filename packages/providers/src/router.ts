import type { AnswerListener, DetailsOptions, EpisodeOrder, ExternalIds, MetadataProvider, SearchOptions, TitleImages } from "@namarr/core";

/** Movies from one source, series from another: TMDB for films, TheTVDB or AniDB for shows. */
export class RoutedProvider implements MetadataProvider {
  readonly name: string;

  constructor(
    private readonly movies: MetadataProvider,
    private readonly series: MetadataProvider,
  ) {
    this.name = movies.name === series.name ? series.name : `${movies.name}+${series.name}`;
  }

  private for(kind: "movie" | "series") {
    return kind === "movie" ? this.movies : this.series;
  }

  nameFor(kind: "movie" | "series") {
    return this.for(kind).nameFor?.(kind) ?? this.for(kind).name;
  }

  onAnswer(listener: AnswerListener) {
    const stops = [this.movies, this.series].map((p) => p.onAnswer?.(listener));
    return () => {
      for (const stop of stops) stop?.();
    };
  }

  searchMovie(query: string, opts?: SearchOptions) {
    return this.movies.searchMovie(query, opts);
  }

  searchSeries(query: string, opts?: SearchOptions) {
    return this.series.searchSeries(query, opts);
  }

  episodes(seriesId: string, opts?: { season?: number; language?: string; order?: EpisodeOrder; fresh?: boolean }) {
    return this.series.episodes(seriesId, opts);
  }

  async seasonPosters(seriesId: string, opts?: { language?: string; fresh?: boolean }) {
    return (await this.series.seasonPosters?.(seriesId, opts)) ?? {};
  }

  details(kind: "movie" | "series", id: string, opts?: DetailsOptions) {
    return this.for(kind).details(kind, id, opts);
  }

  get collection(): MetadataProvider["collection"] {
    return this.movies.collection?.bind(this.movies);
  }

  async images(kind: "movie" | "series", id: string, opts?: { language?: string }): Promise<TitleImages> {
    return (await this.for(kind).images?.(kind, id, opts)) ?? { posters: [], backdrops: [] };
  }

  async findById(kind: "movie" | "series", ids: ExternalIds, opts?: { language?: string }) {
    return this.for(kind).findById?.(kind, ids, opts);
  }
}
