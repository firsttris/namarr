import type { MetadataProvider, MusicProvider } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { ProviderError } from "./http.ts";

/**
 * The provider of a music job: albums come from the music source, movies and series are not asked
 * for. It exists so a job with music only runs without a TMDB or TheTVDB key.
 */
export class MusicOnlyProvider implements MetadataProvider {
  constructor(readonly music: MusicProvider) {}

  get name() {
    return this.music.name;
  }

  private fail(): never {
    throw new ProviderError(msg("providers_musicOnly"));
  }

  searchMovie = async () => this.fail();
  searchSeries = async () => this.fail();
  episodes = async () => this.fail();
  details = async () => this.fail();
}
