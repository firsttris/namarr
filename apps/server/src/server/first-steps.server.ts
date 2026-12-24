import { getSettings, listJobs, listWatchFolders, type Settings } from "@namarr/db";
import type { Runtime } from "./runtime.server.ts";

export type FirstSteps = { source: boolean; library: boolean; watch: boolean };

/** Whether the chosen sources have what they need; `demo` answers for TMDB without a key. */
export function sourceReady(s: Settings, demo: boolean): boolean {
  const ready = { tmdb: demo || Boolean(s.tmdbApiKey), tvdb: Boolean(s.tvdbApiKey), tvmaze: true, anidb: Boolean(s.anidbClient) };
  return ready[s.seriesProvider ?? "tmdb"] && ready[s.movieProvider ?? "tmdb"];
}

/**
 * What a new installation still needs, for the start page. Null once it is in use (the first job ran; a library check only looks)
 * or the steps were hidden: whoever renames by hand needs no watch folder.
 */
export function firstSteps(rt: Pick<Runtime, "db"> & { env: { demo: boolean } }): FirstSteps | null {
  const settings = getSettings(rt.db);
  if (settings.firstStepsHidden || listJobs(rt.db, 50).some((j) => !j.config.check)) return null;
  return {
    source: sourceReady(settings, rt.env.demo),
    library: settings.folders.some((f) => f.kind === "movies" || f.kind === "series"),
    watch: listWatchFolders(rt.db).length > 0,
  };
}
