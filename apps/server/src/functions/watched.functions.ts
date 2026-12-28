import { SERIES_PROVIDERS } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CATEGORIES, WATCHED_MODES } from "~/lib/watched";
import { MAX_DELETE, type WatchedOverview } from "~/server/watched.server";
import { authed } from "./middleware";

const key = z.string().regex(/^\d+:(?:\d+|m)$/);
const choice = { category: z.enum(CATEGORIES), years: z.number().min(0).max(100) };

/** What can go, or why the media servers could not be asked. */
export const getWatched = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ fresh: z.boolean().optional() }))
  .handler(async ({ data, context: { rt } }): Promise<WatchedOverview | { error: string }> => {
    try {
      return await rt.watched.overview(data.fresh);
    } catch (e) {
      // By name: server.ts and the Start bundle each carry a copy of the class
      if ((e as Error).name === "MediaServerError") return { error: (e as Error).message };
      throw e;
    }
  });

export const chooseWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ users: z.array(z.string().max(300)).max(500), mode: z.enum(WATCHED_MODES) }))
  .handler(async ({ data, context: { rt } }) => rt.watched.choose(data.users, data.mode));

export const previewDeletion = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ keys: z.array(key).min(1).max(MAX_DELETE), ...choice }))
  .handler(async ({ data, context: { rt } }) => rt.watched.preview(data.keys, data.category, data.years));

export const deleteWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      units: z
        .array(z.object({ key, signature: z.string().max(64) }))
        .min(1)
        .max(MAX_DELETE),
      ...choice,
      backupDays: z.number().optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.watched.remove(data.units, data.category, data.years, data.backupDays));

export const keepWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ key }))
  .handler(async ({ data, context: { rt } }) => rt.watched.keep(data.key));

export const getKept = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) =>
    rt.watched.kept().map(({ provider, kind, externalId, season, title }) => ({ provider, kind, externalId, season, title })),
  );

export const unkeepWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      provider: z.enum(SERIES_PROVIDERS),
      kind: z.enum(["movie", "series"]),
      externalId: z.string().max(100),
      season: z.number().int().min(-1),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.watched.unkeep(data));
