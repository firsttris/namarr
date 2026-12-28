import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { REASONS } from "~/lib/sortout";
import type { SortOverview } from "~/server/sortout.server";
import { MAX_DELETE } from "~/server/watched.server";
import { authed } from "./middleware";

const key = z.string().regex(/^\d+:(?:\d+|m)$/);

/** What could be sorted out, or why the media servers could not be asked. */
export const getSortOut = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ fresh: z.boolean().optional() }))
  .handler(async ({ data, context: { rt } }): Promise<SortOverview | { error: string }> => {
    try {
      return await rt.sortOut.overview(data.fresh);
    } catch (e) {
      // By name: server.ts and the Start bundle each carry a copy of the class
      if ((e as Error).name === "MediaServerError") return { error: (e as Error).message };
      throw e;
    }
  });

export const getPlot = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ titleId: z.number().int() }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.plot(data.titleId));

export const chooseSort = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ key, choice: z.enum(["keep", "go", "later"]).nullable(), mark: z.string().max(64).optional() }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.choose(data.key, data.choice, data.mark));

export const undoSort = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ key: key.optional() }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.undo(data.key) ?? null);

/** Without a media server from now on: the people chosen on the one that was removed are forgotten. */
export const goOnWithoutServer = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.watched.forgetPeople());

export const saveSort = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      minRating: z.number().min(0).max(10).optional(),
      minVotes: z.number().int().min(0).max(10_000_000).optional(),
      criticBelow: z.number().int().min(0).max(100).optional(),
      metaBelow: z.number().int().min(0).max(100).optional(),
      goodRating: z.number().min(0).max(10).optional(),
      apart: z.number().int().min(1).max(100).optional(),
      seenYears: z.number().min(0.5).max(100).optional(),
      neverYears: z.number().min(0.5).max(100).optional(),
      off: z.array(z.enum(REASONS)).max(REASONS.length).optional(),
      languages: z.array(z.string().max(20)).max(100).optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.sortOut.saveSettings(data));

/** Turning it on (again) downloads at once. */
export const setRatings = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.setRatings(data.enabled));

export const setCritics = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.setCritics(data.enabled));

export const previewSort = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ keys: z.array(key).min(1).max(MAX_DELETE) }))
  .handler(async ({ data, context: { rt } }) => rt.sortOut.preview(data.keys));

export const deleteSort = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      units: z
        .array(z.object({ key, signature: z.string().max(64) }))
        .min(1)
        .max(MAX_DELETE),
      backupDays: z.number().optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.sortOut.remove(data.units, data.backupDays));
