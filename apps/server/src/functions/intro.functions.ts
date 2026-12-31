import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

// Finding the opening and end credits of a season. Files are named by their library ID, never by a path.

const title = z.object({ titleId: id });
const stretch = z.object({ start: z.number().min(0), end: z.number().positive() });

export const getIntroFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => rt.intro.get(data.titleId) ?? null);

export const findIntroFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title.extend({ season: z.number().int().nonnegative() }))
  .handler(({ data, context: { rt } }) => rt.intro.start(data.titleId, data.season));

/** Stops a running search; a finished one is put away. */
export const closeIntroFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => rt.intro.close(data.titleId));

export const writeIntroFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    title.extend({
      picks: z
        .array(z.object({ fileId: id, intro: stretch.optional(), credits: stretch.optional() }))
        .min(1)
        .max(2000),
    }),
  )
  .handler(({ data, context: { rt } }) => rt.intro.write(data.titleId, data.picks));

export const getIntroAllFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.intro.allStatus());

export const findAllIntrosFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(({ context: { rt } }) => rt.intro.startAll());

export const cancelAllIntrosFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.intro.cancelAll());
