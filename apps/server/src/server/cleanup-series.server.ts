/**
 * "Clean up", series: every season of the library with what there is to know about it, and which of them stay. Deleting
 * is `WatchedService`'s, as for films.
 */
import { isParked, rankOf } from "@namarr/core";
import {
  type Db,
  getSettings,
  type LibraryFileRow,
  type LibraryKeepKey,
  type LibraryTitleRow,
  listConversions,
  listImdbRatings,
  listKeeps,
  listLibraryFiles,
  listLibraryTitles,
  titlesWithEpisodesAfter,
} from "@namarr/db";
import { type CleanupSeason, type CleanupSeries, LOCKS, type Lock, seasonKey } from "~/lib/cleanup-series";
import { episodesOf } from "~/lib/library-copies";
import { formatName } from "~/lib/library-savings";
import {
  blind,
  downloadsOnTheWay,
  groupBy,
  keyText,
  latest,
  MIN_VOTES,
  markOf,
  NEVER_YEARS,
  placedBy,
  RECENT_YEARS,
  SEEN_YEARS,
  savingsOf,
  YEAR_MS,
} from "./cleanup-shared.server.ts";
import type { WatchedService, WatchedState } from "./watched.server.ts";
import { type SeasonWatch, seasonsOf } from "./watched-match.server.ts";

export type SeasonEntry = {
  season: CleanupSeason;
  title: LibraryTitleRow;
  /** Every video of the season. */
  files: LibraryFileRow[];
  identity: LibraryKeepKey;
};

export type SeriesEntries = { series: CleanupSeries[]; seasons: Map<string, SeasonEntry> };

type Deps = { db: Db; watched: WatchedService; now: number };

/** `state` unset or blind: nothing about watching. */
export function collectSeries({ db, watched, now }: Deps, state?: WatchedState): SeriesEntries {
  const all = getSettings(db);
  const configured = all.libraryRefresh.length > 0;
  const known = state !== undefined && configured && !blind(state, configured);
  const titles = listLibraryTitles(db).filter((t) => t.kind === "series");
  const byTitle = groupBy(
    listLibraryFiles(db).filter((f) => !isParked(f.path) && f.season !== null),
    (f) => f.titleId,
  );
  const ratings = new Map(all.imdb?.enabled ? listImdbRatings(db).map((r) => [r.imdbId, r]) : []);
  const kept = new Set(listKeeps(db).map(keyText));
  const watches = known ? watched.seasons(state) : new Map<string, SeasonWatch>();
  const placed = placedBy(db, all.folders);
  const coming = downloadsOnTheWay(db);
  const upcoming = titlesWithEpisodesAfter(db, new Date(now).toISOString().slice(0, 10));
  const unsureAll = Boolean(configured || state?.stale);
  const converting = new Set(
    listConversions(db)
      .filter((c) => c.state === "queued" || c.state === "running" || c.step)
      .map((c) => c.fileId),
  );

  const seasons = new Map<string, SeasonEntry>();
  const series = titles.flatMap((title): CleanupSeries[] => {
    const own = byTitle.get(title.id);
    if (!own) return [];
    const bySeason = new Map<number, LibraryFileRow[]>();
    for (const f of own) for (const n of seasonsOf(f)) bySeason.set(n, [...(bySeason.get(n) ?? []), f]);
    const newest = Math.max(...bySeason.keys());
    const list = [...bySeason]
      .sort(([a], [b]) => a - b)
      .map(([number, files]): CleanupSeason => {
        const identity = { provider: title.provider, kind: title.kind, externalId: title.externalId, season: number };
        const key = seasonKey(title.id, number);
        const watch = watches.get(key);
        const added = latest([watch?.added, ...files.map((f) => placed(f.path) ?? f.media?.mtime)]);
        const recentSince = now - RECENT_YEARS * YEAR_MS;
        // A file of two seasons counts in the first of them, so that the sizes add up
        const counted = files.filter((f) => Math.min(...seasonsOf(f)) === number);
        const shared = files.some((f) => seasonsOf(f).length > 1);
        const unsure = unsureAll && (!known || !watch || watch.unsure);
        const locked: Record<Lock, boolean> = {
          favorite: Boolean(watch?.favorite),
          started: Boolean(watch?.started),
          // Some of it was played and the season as a whole is not seen yet
          partial: Boolean(watch && !watch.seen && watch.touched),
          // Without a server only what is still to air says that a series is going on
          running: watch ? watch.running : number > 0 && number === newest && upcoming.has(title.id),
          shared,
        };
        const season: CleanupSeason = {
          season: number,
          episodes: new Set(files.flatMap((f) => episodesOf(f).filter((e) => Number(e.split("x")[0]) === number))).size,
          files: files.map((f) => f.id),
          size: counted.reduce((n, f) => n + f.size, 0),
          ...qualityOf(files),
          savings: savingsOf(files.filter((f) => !converting.has(f.id))),
          shrink: files.filter((f) => !converting.has(f.id)).map((f) => f.id),
          lock: LOCKS.find((l) => locked[l]),
          fresh: (added !== undefined && added >= recentSince) || undefined,
          unsure: unsure || undefined,
          coming:
            coming.some(
              (d) => d.of === `${title.provider}:${title.kind}:${title.externalId}` && (d.season === null || d.season === number),
            ) || undefined,
          kept: kept.has(keyText(identity)) || undefined,
          mark: "",
        };
        if (watch) {
          season.recent = (watch.touched && (watch.lastPlayed ?? 0) >= recentSince) || undefined;
          season.undated = (watch.undated && !season.recent) || undefined;
          season.lastPlayed = watch.lastPlayed;
          if (!watch.unsure) {
            season.played = watch.touched || !watch.lostHistory ? watch.touched : undefined;
            const before = (at: number | undefined, years: number) => at !== undefined && at < now - years * YEAR_MS;
            const addedLongAgo = (years: number) => !watch.dateless && before(added, years);
            if (!watch.touched) {
              if (before(watch.since, NEVER_YEARS) && addedLongAgo(NEVER_YEARS)) season.watch = "never";
            }
            // What was watched long ago and fetched again since is new
            else if (watch.seen && !watch.undated && before(watch.lastPlayed, SEEN_YEARS) && addedLongAgo(SEEN_YEARS))
              season.watch = "long";
          }
        }
        season.mark = markOf(identity, files, [season.lock ?? null, watch ? watchFacts(watch) : null]);
        seasons.set(key, { season, title, files, identity });
        return season;
      });
    const imdb = title.imdbId ? ratings.get(title.imdbId) : undefined;
    return [
      {
        id: title.id,
        title: title.title,
        year: title.year,
        genres: title.genres ?? [],
        poster: title.poster,
        rating: imdb && imdb.rating !== null && (imdb.votes ?? 0) >= MIN_VOTES ? imdb.rating : undefined,
        seasons: list,
      },
    ];
  });
  return { series, seasons };
}

/** What most of the episodes are. */
function qualityOf(files: LibraryFileRow[]): Pick<CleanupSeason, "quality" | "codec" | "rank" | "old"> {
  const kinds = groupBy(files, (f) => JSON.stringify([f.media?.resolution ?? f.quality, f.media?.videoCodec ?? null]));
  const [most] = [...kinds.values()].sort((a, b) => b.length - a.length);
  const quality = most?.[0]?.media?.resolution ?? most?.[0]?.quality ?? undefined;
  const raw = most?.[0]?.media?.videoCodec;
  const lines = rankOf("resolution", quality);
  const old = files.some((f) => {
    const name = f.media?.videoCodec && formatName(f.media.videoCodec);
    return name !== undefined && name !== "H.265" && name !== "AV1";
  });
  return {
    quality,
    codec: raw ? formatName(raw) : undefined,
    rank: lines === undefined ? undefined : lines * 10 + (rankOf("codec", raw) ?? 0),
    old,
  };
}

const watchFacts = (w: SeasonWatch) => [
  w.unsure,
  w.favorite,
  w.started,
  w.touched,
  w.seen,
  w.seenByAnyone,
  w.running,
  w.undated,
  w.lastPlayed ?? null,
];
