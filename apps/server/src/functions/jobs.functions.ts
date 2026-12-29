import { countItemsByState, getJob as findJob, getItem, type JobItem, jobFailures, jobOutcomes, listItems } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createJobInput, executeJobInput, jobItemsInput, recomputeInput, searchInput, undoInput, updateItemInput } from "~/lib/inputs";
import { ROWS_MAX } from "~/lib/refresh";
import * as commands from "~/server/commands.server";
import { JOB_NOT_FOUND } from "~/server/jobs.server";
import { assertSeen } from "~/server/rename.server";
import { authed } from "./middleware";

const id = z.number().int().positive();

export const createJob = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(createJobInput)
  .handler(async ({ data, context: { rt } }) => ({ jobId: (await commands.createManualJob(rt, data)).id }));

export const getJob = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const job = findJob(rt.db, data.jobId);
    if (!job) throw new Error(JOB_NOT_FOUND);
    const outcome = jobOutcomes(rt.db, [job.id]).get(job.id)?.row.outcome;
    return { job, outcome, counts: countItemsByState(rt.db, job.id), failures: jobFailures(rt.db, job.id) };
  });

export const getJobItems = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(jobItemsInput)
  .handler(async ({ data, context: { rt } }) =>
    listItems(rt.db, data.jobId, { filter: { states: data.states, search: data.search }, cursor: data.cursor, limit: data.limit ?? 2000 }),
  );

/** Single files of a job, after an event that named them. POST: hundreds of ids do not fit into an address. */
export const getJobItemRows = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ itemIds: z.array(id).max(ROWS_MAX) }))
  .handler(async ({ data, context: { rt } }) =>
    data.itemIds.flatMap((itemId) => {
      const item = getItem(rt.db, itemId);
      return item ? [item] : [];
    }),
  );

export const updateJobItem = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(updateItemInput)
  .handler(async ({ data: { itemId, ...change }, context: { rt } }) => {
    // What it moves besides the file itself: the numbers after it, a name taken twice, the rest of its album
    const changed = new Set([itemId]);
    const stop = rt.bus.subscribe((e) => {
      if (e.type === "item.updated") for (const id of e.itemIds) changed.add(id);
    });
    let item: JobItem;
    try {
      item = await rt.jobs.updateItem(itemId, change);
    } finally {
      stop();
    }
    // Too many: the whole list is the shorter answer
    if (changed.size > ROWS_MAX) return { items: null };
    return { items: [...changed].flatMap((id) => getItem(rt.db, id) ?? []).filter((i) => i.jobId === item.jobId) };
  });

/** Approve several files of a preview at once; nothing runs yet. */
export const approveJobItems = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ itemIds: z.array(z.number().int().positive()).min(1) }))
  .handler(async ({ data, context: { rt } }) => {
    const ready = await rt.jobs.approve(data.itemIds);
    return { ready: [...ready.values()].flat().length };
  });

/** Numbers the season of this file in order, several episodes per file, as a proposal in the preview. */
export const numberInOrder = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobId: id, itemId: id }))
  .handler(async ({ data, context: { rt } }) => rt.jobs.numberInOrder(data.jobId, data.itemId));

/** Whether 7-Zip is there, for the switches that unpack archives. */
export const getUnpacker = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(({ context: { rt } }) => rt.unpacker.available());

export const recomputePreview = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(recomputeInput)
  .handler(async ({ data: { jobId, ...patch }, context: { rt } }) => rt.jobs.recompute(jobId, patch));

export const executeJob = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(executeJobInput)
  .handler(async ({ data: { seen, ...data }, context: { rt } }) => {
    const job = findJob(rt.db, data.jobId);
    // The page sends along which names it showed; an agent has its own look at the preview
    if (seen !== undefined && job) assertSeen(rt.db, data.jobId, seen, data.conflictPolicy ?? job.config.conflictPolicy);
    // Runs in the worker; progress arrives over SSE.
    void commands.executeJob(rt, data).catch((err) => rt.log.error({ err }, "Execution failed"));
    return { queued: true };
  });

export const undoJob = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(undoInput)
  .handler(async ({ data, context: { rt } }) => commands.undo(rt, data));

/** Subtitles the job's files still lack. */
export const getSubtitles = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => rt.subtitles.open(data.jobId));

export const lookForSubtitles = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => {
    rt.subtitles.lookAgain(data.jobId);
    return { ok: true };
  });

export const cancelJob = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => ({ cancelled: rt.jobs.cancel(data.jobId) }));

export const searchProvider = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(searchInput)
  .handler(async ({ data, context: { rt } }) => commands.searchMetadata(rt, data));
