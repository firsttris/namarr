import * as fs from "node:fs/promises";
import * as path from "node:path";
import { hasFfprobe, type ProbeInfo, probe, resolveInRoots, type TitleDetails } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allowedRoots,
  getLibraryTitle,
  getSettings,
  insertOperation,
  listCollections,
  listLibraryFiles,
  listOperationsForPaths,
  reassignLibraryTitle,
  removeLibraryFileByPath,
  resolveFormats,
  setCollectionIgnored,
  setTitleArtwork,
} from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isSpare } from "~/lib/library-copies";
import { withChecks } from "~/server/library.server";
import { authed } from "./middleware";

const id = z.number().int().positive();
const SUB_EXT = /\.(?:srt|ass|ssa|sub|vtt)$/i;
const EXTRA_EXT = /\.(?:nfo|jpg|jpeg|png|webp)$/i;
const TMDB_IMG_URL = /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w185|w342|w500|w780|w1280|original)\/[\w.-]+$/;

export type SidecarSubtitle = {
  path: string;
  name: string;
  language?: string;
  forced: boolean;
  ext: string;
};

export type TitleSidecarSummary = {
  subtitlesByFileId: Record<number, SidecarSubtitle[]>;
  extras: { path: string; name: string; kind: "nfo" | "image" }[];
};

function parseSubtitleName(stem: string, filename: string): { language?: string; forced: boolean; ext: string } {
  const ext = path.extname(filename).slice(1).toLowerCase();
  const rest = filename.slice(stem.length, filename.length - ext.length - 1);
  const tokens = rest
    .split(/[._-]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const forced = tokens.includes("forced");
  const lang = tokens.find((t) => t !== "forced" && t !== "sdh" && t !== "hi" && t !== "default" && /^[a-z]{2,3}$/.test(t));
  return { language: lang?.toUpperCase(), forced, ext };
}

/** Reads each directory of a title's files once and collects matching sidecar subtitles plus folder NFO/artwork files. */
async function scanTitleSidecars(files: { id: number; path: string }[]): Promise<TitleSidecarSummary> {
  const byDir = new Map<string, { id: number; stem: string }[]>();
  for (const f of files) {
    const dir = path.dirname(f.path);
    const stem = path.parse(f.path).name;
    const list = byDir.get(dir) ?? [];
    list.push({ id: f.id, stem });
    byDir.set(dir, list);
  }
  const subtitlesByFileId: Record<number, SidecarSubtitle[]> = {};
  const extras: { path: string; name: string; kind: "nfo" | "image" }[] = [];
  const seenExtras = new Set<string>();

  for (const [dir, entries] of byDir) {
    const names = await fs.readdir(dir).catch(() => []);
    for (const name of names) {
      const lower = name.toLowerCase();
      if (SUB_EXT.test(lower)) {
        for (const e of entries) {
          if (lower.startsWith(`${e.stem.toLowerCase()}.`)) {
            const parsed = parseSubtitleName(e.stem, name);
            const list = subtitlesByFileId[e.id] ?? [];
            list.push({ path: path.join(dir, name), name, ...parsed });
            subtitlesByFileId[e.id] = list;
          }
        }
      } else if (EXTRA_EXT.test(lower)) {
        const isGeneric = /^(?:movie|tvshow|poster|fanart|backdrop|folder|banner|clearlogo|season\d+-poster)\./i.test(name);
        const matchesStem = entries.some(
          (e) => lower.startsWith(`${e.stem.toLowerCase()}.`) || lower.startsWith(`${e.stem.toLowerCase()}-`),
        );
        if (isGeneric || matchesStem) {
          const full = path.join(dir, name);
          if (!seenExtras.has(full)) {
            seenExtras.add(full);
            extras.push({ path: full, name, kind: lower.endsWith(".nfo") ? "nfo" : "image" });
          }
        }
      }
    }
  }
  extras.sort((a, b) => a.name.localeCompare(b.name));
  return { subtitlesByFileId, extras };
}

export const getLibraryOverview = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => ({
    titles: rt.library.listOverview(),
    upcoming: rt.library.listUpcoming(),
    filmSeries: rt.library.listFilmSeries(),
    inspection: { ...rt.inspector.state },
    /** For removing sound tracks: whether ffprobe is there, and the languages to keep. */
    tracks: { available: await rt.tracks.available(), keep: getSettings(rt.db).keepLanguages ?? [] },
    language: getSettings(rt.db).language.slice(0, 2).toLowerCase(),
    quasarrConfigured: rt.quasarr.isConfigured(),
  }));

export const getTitleDetailFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const detail = rt.library.getTitleDetail(data.titleId);
    const settings = getSettings(rt.db);
    const subtitlesEnabled = Boolean(settings.subtitles.enabled && settings.subtitles.apiKey);
    let meta: TitleDetails | undefined;
    let sidecars: TitleSidecarSummary = { subtitlesByFileId: {}, extras: [] };
    let history: {
      id: number;
      action: string;
      fromPath: string;
      toPath: string;
      undoneAt: Date | null;
      createdAt: Date;
      removed?: { audio: number; subtitles: number } | null;
      shift?: { offsetMs: number; scale: number } | null;
    }[] = [];

    if (detail) {
      const provider = rt.provider(detail.title.kind === "movie" ? { movies: detail.title.provider } : { series: detail.title.provider });
      if (provider) {
        const full = await provider
          .details(detail.title.kind, detail.title.externalId, { language: settings.language, full: true })
          .catch(() => undefined);
        meta = full?.details;
      }
      if (detail.title.backdrop) {
        meta = { ...meta, backdrop: detail.title.backdrop };
      }
      if (detail.files.length) {
        sidecars = await scanTitleSidecars(detail.files);
        history = listOperationsForPaths(
          rt.db,
          // What happened to the subtitle files next to them too
          [
            ...detail.files.map((f) => f.path),
            ...Object.values(sidecars.subtitlesByFileId)
              .flat()
              .map((s) => s.path),
          ],
          15,
        ).map((op) => ({
          id: op.id,
          action: op.action,
          fromPath: op.fromPath,
          toPath: op.toPath,
          undoneAt: op.undoneAt,
          createdAt: op.executedAt,
          removed: op.removed,
          shift: op.shift,
        }));
      }
    }

    const subtitleFileIds = Object.entries(sidecars.subtitlesByFileId)
      .filter(([, list]) => list.length > 0)
      .map(([fileId]) => Number(fileId));

    return {
      /** For removing tracks. */
      tracks: {
        available: await rt.tracks.available(),
        backupDays: settings.backupDays ?? null,
        hasKeep: Boolean(settings.keepLanguages?.length),
      },
      detail,
      meta,
      subtitlesEnabled,
      subtitleFileIds,
      sidecars,
      history,
      language: settings.language.slice(0, 2).toLowerCase(),
      quasarrConfigured: rt.quasarr.isConfigured(),
      /** Plex reads info files only with an agent of its own: with Plex alone they are not offered. */
      infoFiles: !settings.libraryRefresh.length || settings.libraryRefresh.some((t) => t.kind !== "plex"),
      /** Info files of namarr's that no longer fit, and episodes without one. */
      nfoCheck: detail?.title.kind === "series" ? await rt.nfo.check(data.titleId).catch(() => undefined) : undefined,
    };
  });

/** Creates a workbench preview job scoped exclusively to the files of a single library title. */
export const renameTitleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found in library");
    const files = listLibraryFiles(rt.db, title.id);
    if (!files.length) throw new Error("Title has no files");
    const settings = getSettings(rt.db);
    const root = await resolveInRoots(title.rootFolder, allowedRoots(settings));
    const formats = resolveFormats(settings, {});
    const job = await rt.jobs.create({
      paths: [root],
      kind: "manual",
      config: {
        mode: "media",
        media: "video",
        template: { movie: formats.movie.template, episode: formats.series.template, album: formats.album.template },
        formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
        rules: [],
        action: "test",
        conflictPolicy: "skip",
        targets: { movie: root, series: root },
        files: files.map((f) => f.path),
        provider: title.provider,
        order: title.order,
      },
    });
    return { jobId: job.id };
  });

/**
 * Safely moves a duplicate library file aside as a `.namarr-bak-<ts>` backup and records a `move`
 * operation in the history so Undo restores it. Never allows removing the last copy of a movie or episode.
 */
export const archiveDuplicateFileFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, fileId: id }))
  .handler(async ({ data, context: { rt } }) => {
    return rt.jobs.inFileQueue(async () => {
      const title = getLibraryTitle(rt.db, data.titleId);
      if (!title) throw new Error("Title not found");
      const known = listLibraryFiles(rt.db, title.id);
      const target = known.find((f) => f.id === data.fileId);
      if (!target) throw new Error("File not found");
      // Deleted since the last check: then this one may be the last
      const isThere = await Promise.all(
        known.map((f) =>
          fs.stat(f.path).then(
            (s) => s.isFile(),
            () => false,
          ),
        ),
      );
      const files = withChecks(
        rt.db,
        known.filter((_, i) => isThere[i]),
      );

      const checked = files.find((f) => f.id === target.id) ?? target;
      if ((title.kind === "series" && target.episode === null) || !isSpare(checked, files)) {
        throw new Error("Cannot remove the last remaining copy");
      }

      const settings = getSettings(rt.db);
      const resolved = await resolveInRoots(target.path, allowedRoots(settings));
      const st = await fs.lstat(resolved);
      const backupPath = `${resolved}.namarr-bak-${Date.now()}`;
      await fs.rename(resolved, backupPath);

      insertOperation(rt.db, {
        jobId: null,
        jobItemId: target.jobItemId ?? null,
        action: "move",
        fromPath: resolved,
        toPath: backupPath,
        size: st.size,
        inode: st.ino,
        mtime: Math.round(st.mtimeMs),
        backupPath: null,
        createdDirs: [],
      });

      removeLibraryFileByPath(rt.db, target.path);
      rt.bus.emit({ type: "library.updated" });
      rt.log.info({ from: resolved, to: backupPath }, "Duplicate library file moved to backup");
      return { ok: true, backupPath };
    });
  });

/** Safely moves a sidecar subtitle file aside as `.namarr-bak-<ts>` and records it in History for Undo. */
export const archiveSidecarFileFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, sidecarPath: z.string().min(1).max(2000) }))
  .handler(async ({ data, context: { rt } }) => {
    return rt.jobs.inFileQueue(async () => {
      if (!SUB_EXT.test(data.sidecarPath)) throw new Error("Only subtitle sidecars can be archived here");
      const title = getLibraryTitle(rt.db, data.titleId);
      if (!title) throw new Error("Title not found");
      const files = listLibraryFiles(rt.db, title.id);
      const dirs = new Set(files.map((f) => path.dirname(f.path)));
      if (!dirs.has(path.dirname(data.sidecarPath))) throw new Error("Subtitle does not belong to this title");

      const settings = getSettings(rt.db);
      const resolved = await resolveInRoots(data.sidecarPath, allowedRoots(settings));
      const st = await fs.lstat(resolved);
      if (!st.isFile()) throw new Error("Not a regular file");

      const backupPath = `${resolved}.namarr-bak-${Date.now()}`;
      await fs.rename(resolved, backupPath);
      insertOperation(rt.db, {
        jobId: null,
        jobItemId: null,
        action: "move",
        fromPath: resolved,
        toPath: backupPath,
        size: st.size,
        inode: st.ino,
        mtime: Math.round(st.mtimeMs),
        backupPath: null,
        createdDirs: [],
      });
      rt.log.info({ from: resolved, to: backupPath }, "Sidecar subtitle moved to backup");
      void rt.inspector.run([title.id]);
      return { ok: true, backupPath };
    });
  });

/** Triggers OpenSubtitles lookup for a specific library file's job item. */
export const fetchFileSubtitlesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobItemId: id }))
  .handler(async ({ data, context: { rt } }) => {
    rt.subtitles.want([data.jobItemId]);
    void rt.subtitles.run();
    return { ok: true };
  });

/** Lists selectable TMDB posters and backdrops for a library title. */
export const listTitleImagesFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found");
    const settings = getSettings(rt.db);
    const provider = rt.provider(title.kind === "movie" ? { movies: title.provider } : { series: title.provider });
    return (await provider?.images?.(title.kind, title.externalId, { language: settings.language })) ?? { posters: [], backdrops: [] };
  });

/** Saves a user-chosen poster or backdrop URL on a library title. */
export const setTitleArtworkFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      titleId: id,
      poster: z.string().regex(TMDB_IMG_URL).nullable().optional(),
      backdrop: z.string().regex(TMDB_IMG_URL).nullable().optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    const updated = setTitleArtwork(rt.db, data.titleId, { poster: data.poster, backdrop: data.backdrop });
    if (!updated) throw new Error("Title not found");
    rt.bus.emit({ type: "library.updated" });
    return { ok: true };
  });

/** Searches the title's metadata source for alternative matches (used by "Reassign title"). */
export const searchReassignTitleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, query: z.string().min(1).max(300), year: z.number().int().min(1880).max(2100).optional() }))
  .handler(async ({ data, context: { rt } }) => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found");
    const settings = getSettings(rt.db);
    const provider = rt.provider(title.kind === "movie" ? { movies: title.provider } : { series: title.provider });
    if (!provider) return [];
    const results =
      title.kind === "movie"
        ? await provider.searchMovie(data.query, { year: data.year, language: settings.language })
        : await provider.searchSeries(data.query, { year: data.year, language: settings.language });
    return results.slice(0, 12).map((r) => ({
      id: r.id,
      title: r.title,
      originalTitle: r.originalTitle,
      year: r.year,
      poster: r.poster,
    }));
  });

/** Reassigns a library title to another metadata ID from its provider and refreshes episodes for series. */
export const reassignTitleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, externalId: z.string().min(1).max(100) }))
  .handler(async ({ data, context: { rt } }) => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found");
    const settings = getSettings(rt.db);
    const provider = rt.provider(title.kind === "movie" ? { movies: title.provider } : { series: title.provider });
    if (!provider) throw new Error("Metadata provider not configured");
    const full = await provider.details(title.kind, data.externalId, { language: settings.language, full: true });
    const updated = reassignLibraryTitle(rt.db, title.id, {
      provider: title.provider,
      externalId: full.id,
      title: full.title,
      year: full.year ?? null,
      poster: full.poster ?? null,
      backdrop: full.details?.backdrop ?? null,
      imdbId: full.ids?.imdb ?? null,
      tmdbId: full.ids?.tmdb ?? (title.provider === "tmdb" ? full.id : null),
      tvdbId: full.ids?.tvdb ?? (title.provider === "tvdb" ? full.id : null),
    });
    if (!updated) throw new Error("Title not found");
    if (updated.kind === "series") {
      await rt.library.refreshSeries(updated.id).catch(() => {});
    }
    void rt.inspector.run([updated.id]);
    rt.bus.emit({ type: "library.updated" });
    return { titleId: updated.id };
  });

/** Probes a library file on demand with ffprobe to inspect video, audio tracks, and embedded subtitles. */
export const probeLibraryFileFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, fileId: id }))
  .handler(async ({ data, context: { rt } }): Promise<{ available: boolean; info?: ProbeInfo }> => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found");
    const files = listLibraryFiles(rt.db, title.id);
    const target = files.find((f) => f.id === data.fileId);
    if (!target) throw new Error("File not found");
    const settings = getSettings(rt.db);
    const resolved = await resolveInRoots(target.path, allowedRoots(settings));
    if (!(await hasFfprobe(rt.env.ffprobe))) return { available: false };
    const info = await probe(resolved, rt.env.ffprobe);
    return { available: true, info };
  });

export const setTitleIgnoredFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, ignored: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    rt.library.setTitleIgnored(data.titleId, data.ignored);
    return { ok: true };
  });

export const setSeasonIgnoredFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, season: z.number().int().min(0), ignored: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    rt.library.setSeasonIgnored(data.titleId, data.season, data.ignored);
    return { ok: true };
  });

export const setEpisodeIgnoredFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, season: z.number().int().min(0), episode: z.number().int().min(0), ignored: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    rt.library.setEpisodeIgnored(data.titleId, data.season, data.episode, data.ignored);
    return { ok: true };
  });

export const refreshSeriesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const changes = await rt.library.reloadEpisodes(data.titleId);
    if (!changes) throw new Error(msg("library_episodesNoSource"));
    return changes;
  });

export const searchQuasarrFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      titleId: id,
      season: z.number().int().min(0).optional(),
      episode: z.number().int().min(0).optional(),
      absoluteEpisode: z.number().int().min(1).optional(),
      airDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    const title = getLibraryTitle(rt.db, data.titleId);
    if (!title) throw new Error("Title not found in library");
    if (!title.imdbId) throw new Error(msg("quasarr_error_noImdb"));
    return rt.quasarr.search({
      kind: title.kind,
      title: title.title,
      imdbId: title.imdbId,
      season: data.season,
      episode: data.episode,
      absoluteEpisode: data.absoluteEpisode,
      airDate: data.airDate,
    });
  });

export const setFilmSeriesIgnoredFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id: z.string().min(1).max(100), ignored: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    setCollectionIgnored(rt.db, data.id, data.ignored);
    rt.bus.emit({ type: "library.updated" });
    return { ok: true };
  });

/** Looks for a film the library does not have yet: one of a series of films (`listFilmSeries`), nothing else. */
export const searchFilmFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ filmId: z.string().regex(/^\d{1,12}$/) }))
  .handler(async ({ data, context: { rt } }) => {
    const film = listCollections(rt.db)
      .flatMap((c) => c.parts)
      .find((p) => p.id === data.filmId);
    if (!film) throw new Error("Film not found");
    const found = await rt.provider({ movies: "tmdb" })?.details("movie", film.id, { language: getSettings(rt.db).language });
    if (!found?.ids?.imdb) throw new Error(msg("quasarr_error_noImdb"));
    return rt.quasarr.search({ kind: "movie", title: film.title, imdbId: found.ids.imdb });
  });

export const grabQuasarrFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      releaseId: z.string().min(1).max(2000),
      title: z.string().min(1).max(500),
      category: z.enum(["tv", "movies"]),
      titleId: id.optional(),
      season: z.number().int().min(0).optional(),
      episode: z.number().int().min(0).optional(),
      wish: z.boolean().optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.quasarr.grab(data));

export const getQuasarrDownloadsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    if (!rt.quasarr.isConfigured()) return { downloads: [], downloaderConnected: true };
    return rt.quasarr.poll();
  });

export const removeQuasarrDownloadFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id: z.string().min(1).max(200), alsoDeleteInQuasarr: z.boolean().optional(), deleteData: z.boolean().optional() }))
  .handler(async ({ data, context: { rt } }) => {
    await rt.quasarr.removeTracked(data.id, data.alsoDeleteInQuasarr, data.deleteData);
    return { ok: true };
  });

export const retryQuasarrDownloadFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id: z.string().min(1).max(200) }))
  .handler(async ({ data, context: { rt } }) => rt.quasarr.retry(data.id));
