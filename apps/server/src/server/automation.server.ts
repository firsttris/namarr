import { findRuleSet, type JobConfig, type MediaType, resolveFormats, type Settings, type Targets, type WatchFolder } from "@namarr/db";

/**
 * Config for jobs that run without a click (watch folders, download-client hooks): the watch
 * folder's formats, series source and action (move unless set), and the auto threshold — `null` means "always review".
 * A rule set of the watch folder polishes the matched names (mode "both"); a deleted one is left out.
 *
 * `targets`: the folders resolved for this job (see resolveTargets); `targetRoot`: one folder for
 * every file, given explicitly (download client hook).
 */
export function automaticConfig(
  settings: Settings,
  folder: Pick<WatchFolder, "options"> | undefined,
  opts: { targets: Targets; targetRoot?: string; autoThreshold: number | null; media?: MediaType; unpack?: boolean },
): JobConfig {
  const options = folder?.options ?? {};
  const formats = resolveFormats(settings, options.formats);
  // The hook's `media` wins over the watch folder's.
  const media = opts.media ?? options.media;
  const ruleSet = findRuleSet(settings, options.ruleSet);
  return {
    mode: ruleSet?.rules.length ? "both" : "media",
    rules: ruleSet?.rules.length ? ruleSet.rules : undefined,
    media: media === "music" ? "music" : undefined,
    // Only what was surely recognised runs by itself; the rest waits in the inbox, untouched
    tags: media === "music" ? options.tags : undefined,
    cover: media === "music" ? options.cover : undefined,
    template: { movie: formats.movie.template, episode: formats.series.template, album: formats.album.template },
    formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
    action: options.action ?? "move",
    conflictPolicy: options.conflictPolicy ?? "skip",
    provider: options.provider,
    targetRoot: opts.targetRoot,
    targets: { movie: opts.targets.movie, series: opts.targets.series, music: opts.targets.music },
    autoThreshold: opts.autoThreshold ?? undefined,
    unpack: (opts.unpack ?? options.unpack) || undefined,
    alwaysReview: opts.autoThreshold === null,
  };
}
