/**
 * The read-only REST API of the library (`/api/library/titles…`), for other programs such as a player on a TV.
 * Only titles with files, none the user ignores, and only what is stored: no request reads a video or asks a source.
 */
import { createHash } from "node:crypto";
import * as path from "node:path";
import { trackLanguage } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  episodesOfFile,
  getLibraryFileById,
  getLibraryTitle,
  getSettings,
  type LibraryFileRow,
  type LibraryTitleRow,
  listLibraryEpisodes,
  listLibraryFileRefs,
  listLibraryFiles,
  listLibraryTitles,
} from "@namarr/db";
import { linkOwner } from "./auth.server.ts";
import type { Runtime } from "./runtime.server.ts";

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

export type ApiEpisode = {
  season: number;
  episode: number;
  title: string | null;
  airDate: string | null;
  runtime: number | null;
  overview: string | null;
  still: string | null;
  files: ApiFile[];
};

export type ApiTitleDetail = ApiTitle & { overview: string | null; imdbId: string | null; tmdbId: string | null } & (
    | { kind: "movie"; files: ApiFile[] }
    | { kind: "series"; seasons: { season: number; episodes: ApiEpisode[] }[] }
  );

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
    ...(title.kind === "series" ? { episodes: new Set(files.flatMap(episodesOfFile)).size } : {}),
  };
}

const runtimesOf = (episodes: { season: number; runtime: number | null }[]) =>
  episodes.flatMap((e) => (e.season > 0 && e.runtime ? [e.runtime] : []));

export function listTitles(db: Db): ApiTitle[] {
  const files = groupBy(listLibraryFileRefs(db), (f) => f.titleId);
  const episodes = groupBy(listLibraryEpisodes(db), (e) => e.titleId);
  return listLibraryTitles(db).flatMap((t) => {
    const own = files.get(t.id);
    return !t.ignored && own ? [summary(t, own, runtimesOf(episodes.get(t.id) ?? []))] : [];
  });
}

/** `{ titles }` with an ETag: unchanged, a client that sends it back gets 304 and no body. */
export function titlesResponse(db: Db, headers: Headers): Response {
  const body = JSON.stringify({ titles: listTitles(db) });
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

export function titleDetail(db: Db, id: number): ApiTitleDetail | undefined {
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
    imdbId: title.imdbId,
    tmdbId: title.tmdbId,
  };
  if (title.kind === "movie") return { ...head, kind: "movie", files: files.map(apiFile) };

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
        files: own.map(apiFile),
      };
    })
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const seasons = [...groupBy(episodes, (e) => e.season)].map(([season, list]) => ({ season, episodes: list }));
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
