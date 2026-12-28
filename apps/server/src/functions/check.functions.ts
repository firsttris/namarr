import { getSettings, lastCheck, setSettings } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { BACKUP_DAYS } from "~/lib/constants";
import { id } from "~/lib/inputs";
import { listBackups, olderThan } from "~/server/backups.server";
import { libraryReport, startCheck } from "~/server/library-check.server";
import { authed } from "./middleware";

const SHOWN = 100;

/** The library folders with their last check, and the replaced files. */
export const getLibrary = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const settings = getSettings(rt.db);
    const paths = new Map<string, string>();
    for (const f of settings.folders) if (f.kind === "movies" || f.kind === "series") paths.set(f.path, paths.get(f.path) ?? f.name);
    return {
      /** Whether folders are checked on their own now and then. */
      autoScan: (settings.libraryScanHours ?? 0) > 0,
      folders: [...paths].map(([path, name]) => {
        const job = lastCheck(rt.db, path);
        return {
          path,
          name,
          check: job && {
            jobId: job.id,
            status: job.status,
            at: job.createdAt,
            error: job.error,
            progressDone: job.progressDone,
            progressTotal: job.progressTotal,
          },
        };
      }),
    };
  });

export const getBackups = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    const all = await listBackups(rt.db);
    return {
      count: all.length,
      bytes: all.reduce((sum, b) => sum + b.size, 0),
      /** "Delete all" means the ones listed here, not what jobs replace meanwhile. */
      latest: Math.max(0, ...all.map((b) => b.operationId)),
      deletable: all.filter((b) => b.replaced).length,
      /** How many each period would delete right away. */
      older: BACKUP_DAYS.map((days) => ({ days, n: olderThan(all, days).length })),
      days: getSettings(rt.db).backupDays ?? null,
      shown: all.sort((a, b) => b.size - a.size).slice(0, SHOWN),
    };
  });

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

export const getLibraryReport = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ jobId: id }))
  .handler(async ({ data, context: { rt } }) => libraryReport(rt, data.jobId));

export const deleteBackupsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ operationIds: z.array(id).min(1).max(1000) }).or(z.object({ upTo: id })))
  .handler(async ({ data, context: { rt } }) => rt.jobs.deleteBackups(data));

/** Only stores the period; the next round of tidying up (every six hours and at the start) uses it. */
export const keepBackups = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ days: z.union(BACKUP_DAYS.map((d) => z.literal(d))).nullable() }))
  .handler(async ({ data, context: { rt } }) => {
    setSettings(rt.db, { backupDays: data.days ?? undefined });
  });
