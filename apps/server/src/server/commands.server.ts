import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AUDIO_EXTENSIONS, realpathOrName, resolveInRoots, VIDEO_EXTENSIONS } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { allowedRoots, getItem, getJob, getSettings, inboxIdsFrom, listWatchFolders, resolveFormats, resolveTargets } from "@namarr/db";
import type { z } from "zod";
import type {
  approveInboxInput,
  assignInboxInput,
  browseInput,
  createJobInput,
  executeJobInput,
  ignoreInboxInput,
  searchInput,
  undoInput,
} from "~/lib/inputs";
import { automaticConfig } from "./automation.server.ts";
import { desktop } from "./desktop.server.ts";
import { JOB_BUSY, JOB_WAITS, JobError, NO_PROVIDER } from "./jobs.server.ts";
import { hiddenInBrowser } from "./paths.server.ts";
import type { Runtime } from "./runtime.server.ts";

/**
 * What the workbench's server functions and the MCP tools both do. The inputs are validated by
 * the caller (`~/lib/inputs`); here they are only carried out.
 */

/** A manual job: scan and match are queued, the preview follows. Test mode unless `action` says otherwise. */
export async function createManualJob(rt: Runtime, data: z.infer<typeof createJobInput>) {
  const settings = getSettings(rt.db);
  const mode = data.mode ?? "media";
  const targets = resolveTargets(settings);
  const formats = resolveFormats(settings, data.formats);
  const media = data.media ?? "video";
  return rt.jobs.create({
    paths: data.paths,
    config: {
      mode,
      media,
      template: {
        movie: data.template?.movie ?? formats.movie.template,
        episode: data.template?.episode ?? formats.series.template,
        album: data.template?.album ?? formats.album.template,
      },
      formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
      rules: data.rules ?? [],
      // Test mode is the default: nothing happens without a second, explicit step.
      action: data.action ?? "test",
      conflictPolicy: data.conflictPolicy ?? "skip",
      // Rule mode renames in place unless a folder is chosen; media sorts by kind into the library.
      targetRoot: data.targetRoot,
      targets: data.targets === null ? undefined : (data.targets ?? { movie: targets.movie, series: targets.series, music: targets.music }),
      order: data.order,
      provider: data.provider,
      language: data.language,
      recursive: data.recursive,
      unpack: data.unpack || undefined,
    },
  });
}

/** A preview of what already lies in a watch folder, named and sorted like what will arrive there. */
export async function previewWatchFolder(rt: Runtime, id: number) {
  const folder = listWatchFolders(rt.db).find((f) => f.id === id);
  if (!folder) throw new Error(msg("watch_error_notFound"));
  const settings = getSettings(rt.db);
  const config = automaticConfig(settings, folder, { targets: resolveTargets(settings, folder.targets), autoThreshold: null });
  // Someone looks at it: nothing runs by itself, and nothing has to wait in the inbox
  return rt.jobs.create({ paths: [folder.path], config: { ...config, action: "test", alwaysReview: false } });
}

/** Queues the execution; it runs in the worker, progress arrives over SSE. Resolves when it is done. */
export function executeJob(rt: Runtime, data: z.infer<typeof executeJobInput>): Promise<unknown> {
  return rt.jobs.executeNow(data.jobId, {
    action: data.action,
    conflictPolicy: data.conflictPolicy,
    itemIds: data.itemIds,
    tags: data.tags,
    cover: data.cover,
  });
}

export function undo(rt: Runtime, data: z.infer<typeof undoInput>) {
  if (!data.jobId && !data.itemIds && !data.operationIds && !data.since) throw new Error(msg("history_error_nothingToUndo"));
  return rt.jobs.undo({ ...data, since: data.since ? new Date(data.since) : undefined });
}

export function searchMetadata(rt: Runtime, data: z.infer<typeof searchInput>) {
  // The job's series source, so the picker offers what the job matches against.
  const job = data.jobId ? getJob(rt.db, data.jobId) : undefined;
  const provider = rt.provider({ series: job?.config.provider, media: data.kind === "album" ? "music" : job?.config.media });
  if (!provider) throw new Error(NO_PROVIDER);
  if (data.kind === "album") {
    if (!provider.music) throw new Error(msg("providers_musicOnly"));
    return provider.music.searchAlbum({ album: data.q, year: data.year });
  }
  return data.kind === "movie" ? provider.searchMovie(data.q, { year: data.year }) : provider.searchSeries(data.q, { year: data.year });
}

export async function browseFolder(rt: Runtime, data: z.infer<typeof browseInput>) {
  const all = data.scope === "all";
  const roots = all ? ["/"] : allowedRoots(getSettings(rt.db));
  if (!data.path && !all)
    return {
      path: null,
      parent: null,
      roots,
      entries: [] as { name: string; path: string; dir: boolean; video: boolean; audio: boolean }[],
    };
  // On the desktop the whole file system starts at the user's home, not at a container mount
  const start = desktop() ? os.homedir() : "/";
  const dir = all ? path.resolve(data.path ?? start) : await resolveInRoots(data.path!, roots);
  const dirents = await fs.readdir(dir, { withFileTypes: true });
  const hidden = await Promise.all(dirents.map((d) => all && d.isDirectory() && hiddenInBrowser(path.join(dir, d.name), rt.env.configDir)));
  const entries = dirents
    .filter((d, i) => !d.name.startsWith(".") && d.name !== "@eaDir" && (!all || (d.isDirectory() && !hidden[i])))
    .map((d) => ({
      name: d.name,
      path: path.join(dir, d.name),
      dir: d.isDirectory(),
      video: VIDEO_EXTENSIONS.includes(path.extname(d.name).slice(1).toLowerCase()),
      audio: AUDIO_EXTENSIONS.includes(path.extname(d.name).slice(1).toLowerCase()),
    }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "de", { numeric: true }));
  // `dir` is a real path, the settings keep the name the user gave: on Fedora Atomic /home is a
  // symlink to /var/home, so the root is compared by its real path too.
  const realRoots = await Promise.all(roots.map(realpathOrName));
  const atRoot = [...roots.map((r) => path.resolve(r)), ...realRoots].includes(dir);
  return { path: dir, parent: atRoot ? null : path.dirname(dir), roots, entries };
}

/** A proxy in front of namarr cuts off a request that takes longer than about a minute. */
const ANSWER_WITHIN = 20_000;

/**
 * Approve: mark ready and execute with the job's action. A job that is busy or waits for its drive does not hold up
 * the others; it is reported at the end. Large files take minutes: then the answer comes before they are done.
 */
export async function approveInbox(rt: Runtime, data: z.infer<typeof approveInboxInput>) {
  const asked = data.itemIds && new Set(data.itemIds);
  // By a threshold, nobody has looked at the files
  const threshold = data.minConfidence !== undefined;
  const chosen = inboxIdsFrom(rt.db, data.minConfidence ?? 0, { doubted: !threshold }).filter((id) => !asked || asked.has(id));
  const busy: number[] = [];
  const byJob = await rt.jobs.approve(chosen, busy);
  let refused = busy.length ? new JobError(JOB_BUSY) : undefined;
  const run = async () => {
    for (const [jobId, itemIds] of byJob) {
      if (!itemIds.length) continue;
      try {
        await rt.jobs.executeNow(jobId, { itemIds });
      } catch (err) {
        const { message } = err as Error;
        if (message !== JOB_WAITS && message !== JOB_BUSY) throw err;
        refused = new JobError(message);
      }
    }
    if (refused) throw refused;
  };
  const running = run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(resolve, ANSWER_WITHIN, "late");
  });
  try {
    if ((await Promise.race([running, late])) === "late")
      running.catch((err) => rt.log.error({ err }, "Approved files could not be renamed"));
  } finally {
    clearTimeout(timer);
  }
  const approved = [...byJob.values()].flat();
  return { approved: approved.length, done: approved.filter((i) => getItem(rt.db, i)?.state === "done").length };
}

/** Leaves files where they are and takes them out of the inbox; `undo` puts them back. */
export async function ignoreInbox(rt: Runtime, data: z.infer<typeof ignoreInboxInput>) {
  return { changed: await rt.jobs.ignore(data.itemIds, !data.undo) };
}

/** One match for several inbox files. They stay in the inbox, with the new name, until they are approved. */
export async function assignInbox(rt: Runtime, data: z.infer<typeof assignInboxInput>) {
  await rt.jobs.assign(data.itemIds, data.match, data.remember);
  return { ok: true };
}
