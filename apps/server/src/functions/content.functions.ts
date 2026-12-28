import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

const title = z.object({ titleId: id });

export const getContentCheckFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => rt.content.get(data.titleId) ?? null);

export const startContentCheckFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title.extend({ season: z.number().int().nonnegative().optional() }))
  .handler(async ({ data, context: { rt } }) => {
    // In the background; the page asks how far it is
    void rt.content.start(data.titleId, data.season);
  });

/** Stops a running check; a finished one is put away. */
export const closeContentCheckFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title)
  .handler(async ({ data, context: { rt } }) => rt.content.close(data.titleId));

export const fixContentFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(title.extend({ fileIds: z.array(id).min(1).max(10_000) }))
  .handler(async ({ data, context: { rt } }) => rt.content.fix(data.titleId, data.fileIds));
