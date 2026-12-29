import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_DELETE } from "~/server/watched.server";
import { authed } from "./middleware";

const id = z.number().int().positive();
const ids = z.array(id).min(1).max(10_000);
const chosen = z.object({ id, versions: z.array(id).min(1).max(100), mark: z.string().max(64) });

/** Every film of the library, for the table. */
export const getCleanup = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ fresh: z.boolean().optional() }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.overview(data.fresh));

/** Whose watching counts and the two sources of ratings, for the settings. */
export const getCleanupSettings = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.cleanup.settingsStatus());

export const keepFilms = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.keep(data.ids));

export const unkeepFilms = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.unkeep(data.ids));

/** Without a media server from now on: the people chosen on the one that was removed are forgotten. */
export const goOnWithoutServer = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.watched.forgetPeople());

/** Turning it on (again) downloads at once. */
export const setRatings = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.setRatings(data.enabled));

export const setCritics = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.setCritics(data.enabled));

export const previewCleanup = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ films: z.array(chosen).min(1).max(MAX_DELETE) }))
  .handler(async ({ data, context: { rt } }) => rt.cleanup.preview(data.films));

export const deleteCleanup = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      films: z
        .array(chosen.extend({ signature: z.string().max(64) }))
        .min(1)
        .max(MAX_DELETE),
      backupDays: z.number().optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.cleanup.remove(data.films, data.backupDays));
