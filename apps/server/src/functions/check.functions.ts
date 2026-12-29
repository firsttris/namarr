import { getJob, getSettings, lastCheck, lastDoneCheck, operationsSetAside, operationsWithBackup, setSettings } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { BACKUP_DAYS } from "~/lib/constants";
import { id } from "~/lib/inputs";
import { listBackups, olderThan } from "~/server/backups.server";
import { libraryReport, startCheck } from "~/server/library-check.server";
import { listTrash, restoreTrash } from "~/server/trash.server";
import { authed } from "./middleware";

/** The library folders with their last check: what the header of the overview says. */
export const getLibrary = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const settings = getSettings(rt.db);
    const paths = new Map<string, string>();
    for (const f of settings.folders) if (f.kind === "movies" || f.kind === "series") paths.set(f.path, paths.get(f.path) ?? f.name);
    return {
      /** How often the folders are checked on their own; 0: never. */
      scanHours: settings.libraryScanHours ?? 0,
      folders: [...paths].map(([path, name]) => {
        const job = lastCheck(rt.db, path);
        const done = lastDoneCheck(rt.db, path);
        return {
          path,
          name,
          check: job && {
            jobId: job.id,
            status: job.status,
            error: job.error,
            progressDone: job.progressDone,
            progressTotal: job.progressTotal,
          },
          /** Of the last check that read the folder to the end. */
          done: done && { jobId: done.id, at: done.createdAt, ...rt.library.tallies(done.id) },
        };
      }),
    };
  });

/** What one finished check brought, for the line after a refresh. */
export const getCheckResult = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => {
    const job = getJob(rt.db, data.jobId);
    const report = await libraryReport(rt, data.jobId);
    return {
      status: job?.status ?? "cancelled",
      error: job?.error ?? null,
      changes: job?.config.changes ?? null,
      report: report && {
        files: report.files,
        unsure: report.unsure,
        unanswered: report.unanswered,
        noDetails: report.noDetails,
      },
    };
  });

export const setScanHours = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ hours: z.number().int().min(0).max(720) }))
  .handler(async ({ data, context: { rt } }) => {
    setSettings(rt.db, { libraryScanHours: data.hours || undefined });
  });

/** The newest entries the page shows at once, while a large trash is still being looked through. */
const FIRST = 300;

/** What is in the trash, and how long it is kept. `first`: only the newest, quickly; `more` says there is more. */
export const getTrash = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ first: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    const all = await listBackups(rt.db, data.first ? FIRST : undefined);
    return {
      entries: await listTrash(rt.db, all),
      more: data.first && operationsWithBackup(rt.db).length + operationsSetAside(rt.db).length > FIRST,
      /** How many files each period would delete right away. */
      older: BACKUP_DAYS.map((days) => ({ days, n: olderThan(all, days).length })),
      days: getSettings(rt.db).backupDays ?? null,
    };
  });

export const restoreTrashFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ operationIds: z.array(id).min(1).max(10_000) }))
  .handler(async ({ data, context: { rt } }) => restoreTrash(rt, data.operationIds));

export const checkLibrary = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ path: z.string().min(1) }))
  .handler(async ({ data, context: { rt } }) => ({ jobId: (await startCheck(rt, data.path)).id }));

/** Reads the files of one title again, in the background; `titleCheckState` tells what came of it. */
export const checkTitleFiles = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => rt.titleChecks.start(data.titleId));

export const titleCheckState = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => rt.titleChecks.state(data.titleId));

export const deleteBackupsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ operationIds: z.array(id).min(1).max(100_000) }))
  .handler(async ({ data, context: { rt } }) => rt.jobs.deleteBackups(data));

/** Only stores the period; the next round of tidying up (every six hours and at the start) uses it. */
export const keepBackups = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ days: z.union(BACKUP_DAYS.map((d) => z.literal(d))).nullable() }))
  .handler(async ({ data, context: { rt } }) => {
    setSettings(rt.db, { backupDays: data.days ?? undefined });
  });
