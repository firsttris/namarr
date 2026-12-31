/**
 * The REST API of the library (`/api/library/…`), for other programs such as a player on a TV. The lists have only
 * titles with files, none the user ignores, and only what is stored: no such request reads a video or asks a source
 * (of one title, the folder is looked into for its theme song). Only the lookup of a title by its IMDb ID asks sources:
 * library-lookup.server.ts.
 * A player also reports how far it got (kept here, never sent to a media server) and may ask for a subtitle.
 */
import { createHash } from "node:crypto";
import * as path from "node:path";
import { NO_SKIP_TIMES, rankOf, type SkipTimes, skipTimes, trackLanguage } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  episodesOfFile,
  getHeardSegments,
  getLibraryFileById,
  getLibraryTitle,
  getSettings,
  type LibraryFileRow,
  type LibraryTitleRow,
  listIntroDbSegments,
  listLibraryEpisodes,
  listLibraryFileRefs,
  listLibraryFiles,
  listLibraryTitles,
  listProgress,
  saveProgress,
  titleProgress,
  type WatchProgressRow,
} from "@namarr/db";
import { z } from "zod";
import { localizeIn } from "~/lib/i18n";
import { isExtra } from "~/lib/library-copies";
import { SUBTITLE_LANGUAGES } from "~/lib/subtitle-languages";
import { linkOwner } from "./auth.server.ts";
import type { Runtime } from "./runtime.server.ts";
import { rangeResponse } from "./stream.server.ts";
import { findTheme } from "./theme.server.ts";
import { headlineRatings, heldRatings } from "./title-ratings.server.ts";

export type ApiTitle = {
  id: number;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  poster: string | null;
  backdrop: string | null;
  genres: string[];
  /** Minutes: a film's, or what an episode of the series usually runs. */
  runtime: number | null;
  addedAt: string;
  fileCount: number;
  /** Series: how many episodes have a file. */
  episodes?: number;
  imdbId: string | null;
};

/** A title of the list: with what a program would else have to ask for title by title. */
export type ApiListTitle = ApiTitle & {
  /** 0-10: IMDb's, else TMDB's. */
  rating: number | null;
  /** The highest resolution among the files, such as "1080p". */
  quality: string | null;
  /** Series: how many seasons have a file, without the specials. */
  seasonCount?: number;
};

export type ApiFile = {
  id: number;
  name: string;
  size: number;
  quality: string | null;
  edition: string | null;
  part: number | null;
  /** Seconds. */
  duration: number | null;
  video: { codec: string | null; width: number | null; height: number | null; hdr: string | null } | null;
  audio: { language: string; codec: string; channels: number | null; title: string | null }[];
  subtitles: { language: string; codec?: string; external: boolean }[];
};

/** A file in the detail of a title: also when its intro, recap and end credits run. */
export type ApiDetailFile = ApiFile & { segments: SkipTimes };

export type ApiEpisode = {
  season: number;
  episode: number;
  title: string | null;
  airDate: string | null;
  runtime: number | null;
  overview: string | null;
  still: string | null;
  files: ApiDetailFile[];
};

export type ApiSeason = {
  season: number;
  /** The season's own, never the series'. */
  poster: string | null;
  episodes: ApiEpisode[];
};

/** Null: the source has none, it was not asked yet, or it is turned off in the settings. */
export type ApiRatings = {
  /** 0-10. */
  imdb: { value: number; votes: number } | null;
  /** Percent of positive reviews. */
  rottenTomatoes: number | null;
  /** 0-100. */
  metacritic: number | null;
  /** 0-10. */
  tmdb: { value: number; votes: number } | null;
};

/** What is stored of a title; `ApiTitleDetail` adds what is read from the disk. */
type StoredDetail = ApiTitle & {
  overview: string | null;
  /** `https://www.youtube.com/watch?v=…` */
  trailer: string | null;
  ratings: ApiRatings;
  tmdbId: string | null;
} & ({ kind: "movie"; files: ApiDetailFile[] } | { kind: "series"; seasons: ApiSeason[] });

export type ApiTitleDetail = StoredDetail & {
  /** Whether `GET /api/library/titles/:id/theme` has a song to play. */
  theme: boolean;
};

/** What the list needs of a file. */
type FileRef = Pick<LibraryFileRow, "season" | "episode" | "episodeEnd" | "episodes"> & { mtime: number | null; updatedAt: Date };

function groupBy<T, K>(list: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

function summary(title: LibraryTitleRow, files: FileRef[], runtimes: number[]): ApiTitle {
  // As the library page: a title from before this was noted counts from its oldest file
  const added = title.addedAt?.getTime() ?? Math.min(...files.map((f) => f.mtime ?? f.updatedAt.getTime()));
  return {
    id: title.id,
    kind: title.kind,
    title: title.title,
    year: title.year,
    poster: title.poster,
    backdrop: title.backdrop,
    genres: title.genres ?? [],
    runtime: title.kind === "movie" ? title.runtime || null : median(runtimes),
    addedAt: new Date(added).toISOString(),
    fileCount: files.length,
    imdbId: title.imdbId,
    ...(title.kind === "series" ? { episodes: new Set(files.flatMap(episodesOfFile)).size } : {}),
  };
}

const runtimesOf = (episodes: { season: number; runtime: number | null }[]) =>
  episodes.flatMap((e) => (e.season > 0 && e.runtime ? [e.runtime] : []));

/** The scale of `keep-better` knows only 1080i of the interlaced ones: the others stand just below their progressive one. */
function resolutionRank(quality: string): number | undefined {
  const known = rankOf("resolution", quality);
  if (known !== undefined || !/^\d+i$/i.test(quality)) return known;
  const progressive = rankOf("resolution", `${quality.slice(0, -1)}p`);
  return progressive === undefined ? undefined : progressive - 0.5;
}

/** A film's trailer or other extra does not count. What was read from the video wins over its name. */
function bestQuality(kind: ApiTitle["kind"], files: ReturnType<typeof listLibraryFileRefs>): string | null {
  const film = kind === "movie" ? files.filter((f) => !isExtra(f.path)) : [];
  let best: string | null = null;
  let top = -1;
  for (const file of film.length ? film : files) {
    const quality = file.resolution ?? file.quality;
    const rank = quality ? resolutionRank(quality) : undefined;
    if (rank !== undefined && rank > top) [best, top] = [quality, rank];
  }
  return best;
}

const countSeasons = (files: FileRef[]) =>
  new Set(
    files
      .flatMap(episodesOfFile)
      .map((key) => Number(key.split("x")[0]))
      .filter((season) => season > 0),
  ).size;

export function listTitles(db: Db): ApiListTitle[] {
  const files = groupBy(listLibraryFileRefs(db), (f) => f.titleId);
  const episodes = groupBy(listLibraryEpisodes(db), (e) => e.titleId);
  const rating = headlineRatings(db);
  return listLibraryTitles(db).flatMap((t) => {
    const own = files.get(t.id);
    if (t.ignored || !own) return [];
    return [
      {
        ...summary(t, own, runtimesOf(episodes.get(t.id) ?? [])),
        rating: rating(t),
        quality: bestQuality(t.kind, own),
        ...(t.kind === "series" ? { seasonCount: countSeasons(own) } : {}),
      },
    ];
  });
}

/** JSON with an ETag: unchanged, a client that sends it back gets 304 and no body. */
export function etagged(value: unknown, headers: Headers): Response {
  const body = JSON.stringify(value);
  // Weak: the server may send it compressed
  const etag = `W/"${createHash("sha256").update(body).digest("base64url")}"`;
  const answer = { etag, "cache-control": "private, no-cache" };
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  if (
    headers
      .get("if-none-match")
      ?.split(",")
      .some((tag) => opaque(tag) === opaque(etag))
  ) {
    return new Response(null, { status: 304, headers: answer });
  }
  return new Response(body, { headers: { ...answer, "content-type": "application/json" } });
}

export const titlesResponse = (db: Db, headers: Headers): Response => etagged({ titles: listTitles(db) }, headers);

export function apiFile(file: LibraryFileRow): ApiFile {
  const media = file.media;
  const hasVideo = media && (media.videoCodec || media.width || media.height);
  return {
    id: file.id,
    name: path.basename(file.path),
    size: file.size,
    quality: file.quality,
    edition: file.edition,
    part: file.part,
    duration: media?.duration ?? null,
    video: hasVideo
      ? { codec: media.videoCodec ?? null, width: media.width ?? null, height: media.height ?? null, hdr: media.hdr ?? null }
      : null,
    audio: (media?.audio ?? []).map((a) => ({
      language: trackLanguage(a.language) ?? "und",
      codec: a.codec,
      channels: a.channels ?? null,
      title: a.title ?? null,
    })),
    subtitles: [
      ...(media?.subtitles ?? []).map((s) => ({
        language: trackLanguage(s.language) ?? "und",
        ...(s.codec ? { codec: s.codec } : {}),
        external: false,
      })),
      ...(file.sidecars ?? []).map((language) => ({ language, external: true })),
    ],
  };
}

/** Of one title's files. A file with several episodes has none. */
export function segmentsReader(db: Db, title: LibraryTitleRow, files: LibraryFileRow[]) {
  const rows = title.imdbId ? listIntroDbSegments(db, title.imdbId) : [];
  const byEpisode = groupBy(rows, (r) => `${r.season}x${r.episode}`);
  // IntroDB counts seasons and episodes as aired; one entry per season (AniDB) counts on its own
  const asAired = title.order === "aired" && !title.seasonsAsEntries;
  // IntroDB speaks of the whole film
  const known = (file: LibraryFileRow) => {
    if (title.kind === "movie") return file.part === null && !isFilmExtra(title, file, files) ? byEpisode.get("-1x-1") : undefined;
    return asAired ? byEpisode.get(episodesOfFile(file)[0] ?? "") : undefined;
  };
  return (file: LibraryFileRow): SkipTimes => {
    if (title.kind === "series" && episodesOfFile(file).length > 1) return NO_SKIP_TIMES;
    const media = file.media;
    return skipTimes({
      duration: media?.duration,
      marks: media?.segmentChapters,
      heard: media ? getHeardSegments(db, media.size, media.mtime) : undefined,
      introdb: known(file)?.map((r) => ({ segment: r.segment, start: r.startMs / 1000, end: r.endMs === null ? null : r.endMs / 1000 })),
    });
  };
}

/** `titleDetail`, what is read from the disk for it and, the first time, what OMDb says about it. */
export async function titleAnswer({ db, omdb }: Pick<Runtime, "db" | "omdb">, id: number): Promise<ApiTitleDetail | undefined> {
  const title = getLibraryTitle(db, id);
  const detail = titleDetail(db, id);
  if (!title || !detail) return undefined;
  const [theme] = await Promise.all([
    hasTheme(db, id),
    title.imdbId && within(omdb.ask({ imdbId: title.imdbId, year: title.year }), OMDB_WAIT_MS),
  ]);
  return { ...detail, ratings: heldRatings(db, title), theme };
}

/** An app shows the title only with the answer. What OMDb says later is stored and there the next time. */
const OMDB_WAIT_MS = 2500;

const THEME_WAIT_MS = 2000;
/** A drive that hangs does not hold up the title. */
export const hasTheme = async (db: Db, id: number): Promise<boolean> => Boolean(await within(findTheme(db, id), THEME_WAIT_MS));

/** The theme song of a title as it is on the disk: with `Range`, and 304 for the one a client has. */
export async function themeResponse(db: Db, id: number, request: Request): Promise<Response> {
  const theme = titleDetail(db, id) && (await findTheme(db, id));
  if (!theme) return Response.json({ error: "Not found" }, { status: 404 });
  const etag = `"${theme.size.toString(36)}-${theme.mtime.toString(36)}-${theme.inode.toString(36)}"`;
  const headers = { "content-type": theme.type, etag, "cache-control": "private, no-cache", "x-content-type-options": "nosniff" };
  if (
    request.headers
      .get("if-none-match")
      ?.split(",")
      .some((tag) => tag.trim().replace(/^W\//, "") === etag)
  )
    return new Response(null, { status: 304, headers });
  // A range of a file that has another content by now is worth nothing: the whole one
  const ifRange = request.headers.get("if-range");
  const asked = ifRange && ifRange !== etag ? new Request(request.url, { method: request.method }) : request;
  const whole = (start: number, end: number) => start === 0 && end === theme.size - 1;
  return rangeResponse(
    asked,
    theme.path,
    theme.size,
    (start, end) => (whole(start, end) ? Bun.file(theme.path) : Bun.file(theme.path).slice(start, end + 1)),
    headers,
  );
}

export function titleDetail(db: Db, id: number): StoredDetail | undefined {
  const title = getLibraryTitle(db, id);
  if (!title || title.ignored) return undefined;
  const files = listLibraryFiles(db, id);
  if (!files.length) return undefined;
  const known = title.kind === "series" ? listLibraryEpisodes(db, id) : [];
  const head = {
    ...summary(
      title,
      files.map((f) => ({ ...f, mtime: f.media?.mtime ?? null })),
      runtimesOf(known),
    ),
    overview: title.overview,
    trailer: title.trailerUrl,
    ratings: heldRatings(db, title),
    tmdbId: title.tmdbId,
  };
  const segments = segmentsReader(db, title, files);
  const detailFile = (file: LibraryFileRow): ApiDetailFile => ({ ...apiFile(file), segments: segments(file) });
  if (title.kind === "movie") return { ...head, kind: "movie", files: files.map(detailFile) };

  const byEpisode = new Map<string, LibraryFileRow[]>();
  // A file with several episodes appears at each of them
  for (const file of files) {
    for (const key of episodesOfFile(file)) byEpisode.set(key, [...(byEpisode.get(key) ?? []), file]);
  }
  const stored = new Map(known.map((e) => [`${e.season}x${e.episode}`, e]));
  const episodes = [...byEpisode]
    .map(([key, own]): ApiEpisode => {
      const [season, episode] = key.split("x").map(Number) as [number, number];
      const e = stored.get(key);
      return {
        season,
        episode,
        title: e?.title ?? null,
        airDate: e?.airDate ?? null,
        runtime: e?.runtime ?? null,
        overview: e?.overview ?? null,
        still: e?.still ?? null,
        files: own.map(detailFile),
      };
    })
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const seasons = [...groupBy(episodes, (e) => e.season)].map(([season, list]) => ({
    season,
    poster: title.seasonPosters?.[season] ?? null,
    episodes: list,
  }));
  return { ...head, kind: "series", seasons };
}

export type ApiPlayLink = { url: string; subtitles: { language: string; url: string }[] };

/**
 * A link for a player to one file and to the subtitle files next to it (play-links.server.ts). It ends with the
 * session or the token that asked for it. Undefined: no such file, or it cannot be read.
 */
export function playLink(rt: Pick<Runtime, "db" | "env" | "links">, headers: Headers, fileId: number): Promise<ApiPlayLink | undefined> {
  const file = getLibraryFileById(rt.db, fileId);
  if (!file) return Promise.resolve(undefined);
  // Nothing may be awaited between the sign-in check and here: `links` notes a sign-out from now on
  const owner = linkOwner(rt, headers);
  return rt.links.createWithSubtitles(file, allowedRoots(getSettings(rt.db)), owner);
}

/** From this share of the duration on, it counts as watched: what follows are the credits. */
const WATCHED_PERCENT = 93;
/** Longer than any film or episode, in seconds. */
const MAX_SECONDS = 999_999;
/** A player's position at the very end may be a moment past the duration. */
const PAST_END_SECONDS = 1;

const watchedAt = z.iso.datetime({ offset: true }).optional();

/** The body of `PUT …/progress`: where the player is, or a mark by hand. */
export const progressInput = z.union([
  z
    .strictObject({
      position: z.number().min(0).max(MAX_SECONDS),
      duration: z.number().positive().max(MAX_SECONDS),
      at: watchedAt,
    })
    .refine((p) => p.position <= p.duration + PAST_END_SECONDS),
  z.strictObject({ watched: z.boolean(), at: watchedAt }),
]);
export type ProgressInput = z.infer<typeof progressInput>;

export type ApiProgress = {
  titleId: number;
  /** Null for a film, as is `episode`. */
  season: number | null;
  episode: number | null;
  /** The file `position` and `duration` belong to. */
  fileId: number;
  position: number | null;
  duration: number | null;
  watched: boolean;
  at: string;
};

const apiProgress = (row: WatchProgressRow): ApiProgress => ({
  titleId: row.titleId,
  season: row.season < 0 ? null : row.season,
  episode: row.episode < 0 ? null : row.episode,
  fileId: row.fileId,
  position: row.position,
  duration: row.duration,
  watched: row.watched,
  at: row.at.toISOString(),
});

export const progressResponse = (db: Db, headers: Headers): Response => etagged({ items: listProgress(db).map(apiProgress) }, headers);

/** A trailer or other extra next to a film, which is not the film. */
export const isFilmExtra = (title: LibraryTitleRow, file: LibraryFileRow, files: LibraryFileRow[]) =>
  title.kind === "movie" && isExtra(file.path) && files.some((f) => !isExtra(f.path));

/** Whether another part of the same follows this file: its end is not the end of the film or episode. */
function partFollows(file: LibraryFileRow, files: LibraryFileRow[]): boolean {
  const covers = (f: LibraryFileRow) => `${f.edition ?? ""}|${episodesOfFile(f).join()}`;
  return file.part !== null && files.some((f) => f.part !== null && f.part > file.part! && covers(f) === covers(file));
}

/**
 * Stores how far the film, or each episode in this file, was watched. A state that was watched later stays (a device
 * that was offline delivers late). Returns what holds now; "untracked": an extra, or a file of a series whose episode
 * nobody knows.
 */
export function setProgress(
  db: Db,
  fileId: number,
  input: ProgressInput,
  now = new Date(),
): { items: ApiProgress[] } | "missing" | "untracked" {
  const file = getLibraryFileById(db, fileId);
  const title = file && getLibraryTitle(db, file.titleId);
  if (!file || !title) return "missing";
  const files = listLibraryFiles(db, title.id);
  const keys =
    title.kind === "movie"
      ? isFilmExtra(title, file, files)
        ? []
        : [[-1, -1]]
      : episodesOfFile(file).map((key) => key.split("x").map(Number));
  if (!keys.length) return "untracked";
  // A clock that runs ahead must not shut out all that is watched after
  const at = new Date(Math.min(input.at ? Date.parse(input.at) : now.getTime(), now.getTime()));
  let state: Pick<WatchProgressRow, "position" | "duration" | "watched">;
  if ("watched" in input) {
    state = { position: null, duration: file.media?.duration ?? null, watched: input.watched };
  } else {
    const end = input.position * 100 >= input.duration * WATCHED_PERCENT;
    state = { position: end ? null : input.position, duration: input.duration, watched: end && !partFollows(file, files) };
  }
  saveProgress(
    db,
    keys.map(([season, episode]) => ({ titleId: title.id, season: season!, episode: episode!, fileId, at, ...state })),
  );
  const own = new Set(keys.map((k) => k.join("x")));
  return {
    items: titleProgress(db, title.id)
      .filter((row) => own.has(`${row.season}x${row.episode}`))
      .sort((a, b) => a.season - b.season || a.episode - b.episode)
      .map(apiProgress),
  };
}

/** What `work` brings, or undefined when that takes longer than `ms`; the work goes on. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let done = () => {};
  const late = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, ms);
    done = () => clearTimeout(timer);
  });
  return Promise.race([work, late]).finally(done);
}

/** How long a request waits for a subtitle. The work goes on after it, and the next request joins it. */
export const SUBTITLE_WAIT_MS = 60_000;

export const subtitleInput = z.strictObject({ language: z.enum(SUBTITLE_LANGUAGES as [string, ...string[]]) });

export type SubtitleErrorCode =
  | "not-set-up"
  | "not-found"
  | "file-missing"
  | "file-error"
  | "none-found"
  | "daily-limit"
  | "access-refused"
  | "unavailable"
  | "timeout";

const SUBTITLE_STATUS: Record<SubtitleErrorCode, number> = {
  "not-set-up": 409,
  "not-found": 404,
  "file-missing": 404,
  "file-error": 500,
  "none-found": 404,
  "daily-limit": 429,
  "access-refused": 502,
  unavailable: 502,
  timeout: 504,
};

/**
 * Fetches a subtitle for this file now (`SubtitleService.fetchNow`) and answers with a play link to it, which ends
 * like those of `playLink`. `url` null: there is one, but no file a player could be handed (inside the video, VobSub).
 */
export async function fetchSubtitle(
  rt: Pick<Runtime, "db" | "env" | "links" | "subtitles">,
  headers: Headers,
  fileId: number,
  language: string,
  waitMs = SUBTITLE_WAIT_MS,
): Promise<Response> {
  // The answer holds a secret, as that of `play`
  const answer = { "cache-control": "no-store" };
  const fail = (error: SubtitleErrorCode, message: string, retryAt?: number) =>
    Response.json(
      { error, message, ...(retryAt ? { retryAt: new Date(retryAt).toISOString() } : {}) },
      {
        status: SUBTITLE_STATUS[error],
        headers: { ...answer, ...(retryAt ? { "retry-after": String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))) } : {}) },
      },
    );
  const file = getLibraryFileById(rt.db, fileId);
  if (!file) return fail("not-found", "No such file");
  // Who asks is noted now: a token removed while this runs gets no link
  const link = rt.links.linker(file, allowedRoots(getSettings(rt.db)), linkOwner(rt, headers));
  const result = await within(rt.subtitles.fetchNow(fileId, language), waitMs);
  if (!result) return fail("timeout", "Still being fetched, ask again");
  if (!result.ok) return fail(result.error, localizeIn(result.reason, "en"), result.retryAt);
  const url = result.path ? ((await link(result.path)) ?? null) : null;
  return Response.json({ language, url, ...(result.embedded ? { embedded: true } : {}) }, { headers: answer });
}
