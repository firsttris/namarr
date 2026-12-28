import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

// Info files for the episodes of a series. Files are named by their library ID, never by a path.

export const previewNfoFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ titleId: id, season: z.number().int().nonnegative().optional() }))
  .handler(({ data, context: { rt } }) => rt.nfo.preview(data.titleId, data.season));

export const writeNfoFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      titleId: id,
      /** `digest`: of the content that was shown; only that is written. */
      picks: z
        .array(z.object({ fileId: id, digest: z.string().length(64) }))
        .min(1)
        .max(5000),
    }),
  )
  .handler(({ data, context: { rt } }) => rt.nfo.write(data.titleId, data.picks));
