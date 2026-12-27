import * as fs from "node:fs/promises";
import * as path from "node:path";
import { resolveInRoots, type TitleDetails } from "@namarr/core";
import {
  allowedRoots,
  getLibraryTitle,
  getSettings,
  insertOperation,
  listLibraryFiles,
  removeLibraryFileByPath,
  resolveFormats,
} from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authed } from "./middleware";

const id = z.number().int().positive();
const SUB_EXT = /\.(?:srt|ass|ssa|sub|vtt)$/i;

/** Checks which library files already have a sidecar subtitle in their directory (one readdir per folder). */
async function detectSubtitleFileIds(files: { id: number; path: string }[]): Promise<number[]> {
  const byDir = new Map<string, { id: number; stem: string }[]>();
  for (const f of files) {
    const dir = path.dirname(f.path);
    const stem = path.parse(f.path).name.toLowerCase();
    const list = byDir.get(dir) ?? [];
    list.push({ id: f.id, stem });
    byDir.set(dir, list);
  }
  const found: number[] = [];
  for (const [dir, entries] of byDir) {
    const names = await fs.readdir(dir).catch(() => []);
    const subs = names.filter((n) => SUB_EXT.test(n)).map((n) => n.toLowerCase());
    if (!subs.length) continue;
    for (const e of entries) {
      if (subs.some((s) => s.startsWith(`${e.stem}.`))) found.push(e.id);
    }
  }
  return found;
}

export const getLibraryOverview = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => ({
    titles: rt.library.listOverview(),
    upcoming: rt.library.listUpcoming(),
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
    let subtitleFileIds: number[] = [];

    if (detail) {
      const provider = rt.provider(detail.title.kind === "movie" ? { movies: detail.title.provider } : { series: detail.title.provider });
      if (provider) {
        const full = await provider
          .details(detail.title.kind, detail.title.externalId, { language: settings.language, full: true })
          .catch(() => undefined);
        meta = full?.details;
      }
      if (subtitlesEnabled && detail.files.length) {
        subtitleFileIds = await detectSubtitleFileIds(detail.files);
      }
    }

    return {
      detail,
      meta,
      subtitlesEnabled,
      subtitleFileIds,
      quasarrConfigured: rt.quasarr.isConfigured(),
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
      const files = listLibraryFiles(rt.db, title.id);
      const target = files.find((f) => f.id === data.fileId);
      if (!target) throw new Error("File not found");

      const siblings = files.filter((f) =>
        title.kind === "movie"
          ? (f.part ?? null) === (target.part ?? null) && (f.edition ?? null) === (target.edition ?? null)
          : f.season === target.season && f.episode === target.episode && (f.part ?? null) === (target.part ?? null),
      );
      if (siblings.length < 2) {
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

/** Triggers OpenSubtitles lookup for a specific library file's job item. */
export const fetchFileSubtitlesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobItemId: id }))
  .handler(async ({ data, context: { rt } }) => {
    rt.subtitles.want([data.jobItemId]);
    void rt.subtitles.run();
    return { ok: true };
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
    await rt.library.refreshSeries(data.titleId);
    return { ok: true };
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
    if (!title.imdbId) throw new Error("Title has no IMDb ID");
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
