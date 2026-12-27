import { getLibraryTitle } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authed } from "./middleware";

const id = z.number().int().positive();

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
  .handler(async ({ data, context: { rt } }) => ({
    detail: rt.library.getTitleDetail(data.titleId),
    quasarrConfigured: rt.quasarr.isConfigured(),
  }));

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
