import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

// Checking and changing the times of subtitle files. Files are named by their library ID and the row of a check,
// never by a path.

const title = z.object({ titleId: id });

export const getSubsyncFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => {
    await rt.subsync.notice(data.titleId);
    return rt.subsync.get(data.titleId) ?? null;
  });

export const startSubsyncFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title.extend({ season: z.number().int().nonnegative().optional(), fileId: id.optional() }))
  .handler(async ({ data: { titleId, ...only }, context: { rt } }) => rt.subsync.start(titleId, only));

/** Stops a running check; a finished one is put away. */
export const closeSubsyncFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => rt.subsync.close(data.titleId));

export const applySubsyncFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    title.extend({
      choices: z
        .array(
          z.object({
            id,
            offsetMs: z.number().int().min(-3_600_000).max(3_600_000),
            scale: z.number().min(0.9).max(1.1),
            revision: z.number().int(),
          }),
        )
        .min(1)
        .max(200),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.subsync.apply(data.titleId, data.choices));
