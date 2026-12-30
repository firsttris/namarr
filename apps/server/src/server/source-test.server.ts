import { msg } from "@namarr/core/i18n";
import { getSettings, type SeriesProvider } from "@namarr/db";
import { type ProviderCache, ProviderError } from "@namarr/providers";
import type { z } from "zod";
import type { testSourceInput } from "~/lib/inputs";
import { providerFactory } from "./providers.server.ts";
import type { Runtime } from "./runtime.server.ts";

/** A key nobody asked with yet must not get its answer from the cache; only AniDB's daily title list may. */
const onlyTitles = (cache: ProviderCache): ProviderCache => ({
  get: async (provider, key) => (key === "titles" ? cache.get(provider, key) : undefined),
  set: async (provider, key, value, ttl) => (key === "titles" ? cache.set(provider, key, value, ttl) : undefined),
});

/** One small question to a source with the access as entered; an empty field means the stored one. */
export async function testSource(
  rt: Pick<Runtime, "db" | "cache"> & { env: { demo: boolean } },
  data: z.infer<typeof testSourceInput>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const source: SeriesProvider = data.source;
  const stored = getSettings(rt.db);
  const settings = {
    ...stored,
    tmdbApiKey: data.tmdbApiKey || stored.tmdbApiKey,
    tvdbApiKey: data.tvdbApiKey || stored.tvdbApiKey,
    tvdbPin: data.tvdbPin || stored.tvdbPin,
    anidbClient: data.anidbClient ?? stored.anidbClient,
    anidbClientVersion: data.anidbClientVersion || stored.anidbClientVersion,
    seriesProvider: source,
    movieProvider: source === "tvdb" ? ("tvdb" as const) : ("tmdb" as const),
  };
  const provider = providerFactory(onlyTitles(rt.cache), rt.env.demo)(settings);
  try {
    if (!provider) throw new ProviderError(msg(`settings_missing_${source as "tmdb" | "tvdb" | "anidb"}`));
    // AniDB checks the client only for a single entry (1: Crest of the Stars), not for the title list.
    if (source === "anidb") await provider.details("series", "1");
    else await provider.searchSeries("Dark");
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Whether AcoustID takes the keys as entered; an empty field means the stored one. */
export async function testAcoustId(
  rt: Pick<Runtime, "db" | "acoustId">,
  entered: { apiKey: string; userKey: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const stored = getSettings(rt.db);
  const apiKey = entered.apiKey.trim() || stored.acoustidApiKey || "";
  const userKey = entered.userKey.trim() || stored.acoustidUserKey || "";
  if (!apiKey || !userKey) return { ok: false, reason: msg("settings_acoustidBoth") };
  try {
    await rt.acoustId({ apiKey, userKey }).check();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}
