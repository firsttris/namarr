import { getSettings } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { chooseMatchInput, id } from "~/lib/inputs";
import { coversDue, runExtras, tagPreview } from "~/server/job-tags.server";
import { jobLeftovers, listEpisodes, listSources, takenCompanions, wouldReplace } from "~/server/rename.server";
import { authed } from "./middleware";

/** What the rename page and the page of a rule ask besides the jobs. */

export const getSources = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ path: z.string().max(4096).optional() }))
  .handler(async ({ data, context: { rt } }) => listSources(rt.db, data.path));

export const getLeftovers = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => jobLeftovers(rt.db, data.jobId));

export const getEpisodes = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id, itemId: id }))
  .handler(async ({ data, context: { rt } }) => listEpisodes(rt, data.jobId, data.itemId));

export const getFileFacts = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id, meta: z.boolean().optional(), limit: z.number().int().positive().optional() }))
  .handler(async ({ data: { jobId, ...options }, context: { rt } }) => rt.jobs.fileFacts(jobId, options));

export const chooseMatch = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(chooseMatchInput)
  .handler(async ({ data, context: { rt } }) => {
    await rt.jobs.chooseMatch(data.jobId, data.itemIds, data.match, data.remember);
    return { ok: true };
  });

export const getReplacements = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobId: id, itemIds: z.array(id).optional() }))
  .handler(async ({ data, context: { rt } }) => wouldReplace(rt.db, data.jobId, data.itemIds));

export const getTakenCompanions = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id, itemId: id }))
  .handler(async ({ data, context: { rt } }) => takenCompanions(rt.db, data.jobId, data.itemId));

export const getTagPreview = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id, itemId: id }))
  .handler(async ({ data, context: { rt } }) => tagPreview(rt.db, data.jobId, data.itemId));

export const getCoversDue = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => coversDue(rt.db, data.jobId, getSettings(rt.db)));

export const getRunExtras = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => runExtras(rt.db, data.jobId));
