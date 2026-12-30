/**
 * MCP tools for tidying up: what could be better, what can go, and the trash. Every change goes through the services the
 * pages "could be better", "clean up" and the trash use, with their checks; nothing here deletes a file for good.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { getSettings, listLibraryFiles } from "@namarr/db";
import { toolError } from "@speicherstadt/mcp";
import { z } from "zod";
import { type CleanupFilm, DEFAULT_SORT, filmSize, filterFilms, NOTES, sortFilms } from "~/lib/cleanup";
import { SERIES_NOTES } from "~/lib/cleanup-series";
import { KINDS, REASONS, THRESHOLDS } from "~/lib/upgrade";
import type { CleanupOverview } from "./cleanup.server.ts";
import { en, gb, page, paging, ranges, scrub, type Tool, tool } from "./mcp-tool.server.ts";
import type { Runtime } from "./runtime.server.ts";
import { listTrash, restoreTrash, type TrashEntry } from "./trash.server.ts";
import type { Arrival, Candidate, Facts } from "./upgrade.server.ts";

const id = z.number().int().positive();
const language = z.string().regex(/^[a-z]{2,3}$/);
const downloadId = z.string().min(1).max(200);
const wantedOr = (rt: Runtime, chosen?: string) => chosen ?? getSettings(rt.db).language.slice(0, 2).toLowerCase();

/** How long the trash keeps what goes in, said with every answer that puts something there. */
const retention = (rt: Runtime) => {
  const days = getSettings(rt.db).backupDays;
  return days ? `The trash deletes files after ${days} days (a setting of the user).` : "The trash keeps them until the user empties it.";
};

// ---------- could be better ----------

const FILE_ROWS = 30;
const ARRIVALS = 10;

/** What the user was shown of one file: replacing refuses anything else. */
const markOf = (seen: NonNullable<Candidate["seen"]>) => createHash("sha256").update(JSON.stringify(seen)).digest("hex").slice(0, 16);

const factsView = (f: Facts) => ({
  file: f.file,
  sizeGB: gb(f.size),
  resolution: f.resolution,
  source: f.source,
  codec: f.videoCodec,
  audio: f.audio.map((a) => a.language),
  subtitles: f.subtitles.map((s) => s.language),
});

const candidateView = (rt: Runtime, c: Candidate) => ({
  itemId: c.itemId,
  mark: c.seen && markOf(c.seen),
  season: c.season,
  episodes: c.episodes.length ? c.episodes : undefined,
  old: c.old && factsView(c.old),
  new: factsView(c.next),
  verdict: c.judgement === "new" ? "new" : c.judgement?.verdict,
  replaceWithoutAsking: c.free || undefined,
  asks: c.asks?.length ? c.asks : undefined,
  cannotReplace: c.obstacle,
  otherEdition: c.otherEdition,
  error: scrub(rt, en(c.error)),
});

const arrivalView = (rt: Runtime, a: Arrival) => ({
  downloadId: a.downloadId,
  title: a.title,
  year: a.year,
  season: a.season,
  episode: a.episode,
  state: a.state,
  error: scrub(rt, en(a.error)),
  ...(a.state === "arrived"
    ? {
        files: a.files.slice(0, FILE_ROWS).map((c) => candidateView(rt, c)),
        filesLeftOut: Math.max(0, a.files.length - FILE_ROWS) || undefined,
      }
    : {}),
});

async function listBetter(
  rt: Runtime,
  args: {
    reason?: (typeof REASONS)[number];
    kind?: (typeof KINDS)[number];
    below?: (typeof THRESHOLDS)[number];
    language?: string;
    query?: string;
    offset?: number;
    limit?: number;
  },
) {
  const wanted = wantedOr(rt, args.language);
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 25;
  const list = rt.upgrade.list({
    below: args.below ?? "1080p",
    wanted,
    kind: args.kind,
    reason: args.reason,
    q: args.query,
    limit: offset + limit,
  });
  const rows = list.rows.slice(offset);
  const more = Math.max(0, list.total - offset - rows.length);
  if (rt.quasarr.isConfigured()) await rt.quasarr.poll();
  const arrivals = await rt.upgrade.arrivals(wanted);
  return {
    kind: list.kind,
    counts: list.counts,
    total: list.total,
    offset,
    returned: rows.length,
    more,
    ...(more ? { nextOffset: offset + rows.length } : {}),
    rows: rows.map((r) => ({
      titleId: r.titleId,
      title: r.title,
      year: r.year,
      season: r.season ?? undefined,
      reasons: r.reasons,
      episodes: r.episodes,
      have: { ...r.have, size: undefined, sizeGB: gb(r.have.size) },
      searchable: r.searchable,
    })),
    downloads: arrivals.slice(0, ARRIVALS).map((a) => arrivalView(rt, a)),
    downloadsLeftOut: Math.max(0, arrivals.length - ARRIVALS) || undefined,
  };
}

async function replaceFiles(
  rt: Runtime,
  args: { downloadId: string; files: { itemId: number; mark: string }[]; confirmed?: boolean; language?: string },
) {
  const wanted = wantedOr(rt, args.language);
  const [arrival] = await rt.upgrade.arrivals(wanted, args.downloadId);
  if (arrival?.state !== "arrived") throw toolError("Nothing has arrived to compare under this downloadId: list_better shows what has.");
  const picks = args.files.map(({ itemId, mark }) => {
    const found = arrival.files.find((f) => f.itemId === itemId);
    if (!found?.seen || markOf(found.seen) !== mark)
      throw toolError("A file changed since it was shown: list_better again, show it to the user and ask again.");
    return { itemId, seen: found.seen };
  });
  await rt.upgrade.replace(args.downloadId, wanted, picks, args.confirmed);
  const itemIds = picks.map((p) => p.itemId);
  // Large files take minutes: then the answer comes before they are done
  const until = Date.now() + 20_000;
  let result = await rt.upgrade.replaced(args.downloadId, itemIds);
  while (result.running && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 300));
    result = await rt.upgrade.replaced(args.downloadId, itemIds);
  }
  return {
    title: result.title,
    stillRunning: result.running || undefined,
    replaced: result.operationIds.length,
    oldFilesInTrash: result.backups.length,
    sizeGB: gb(result.bytes),
    trash: retention(rt),
  };
}

// ---------- clean up ----------

/**
 * The mark of a row as `list_cleanup` hands it out: what the page's mark says, and the files as they are on disk now.
 * The library may not have looked since a file changed, and what the user saw is what may go.
 */
async function seenMark(rt: Runtime, titleId: number, mark: string, fileIds: number[]): Promise<string> {
  const ids = new Set(fileIds);
  const files = listLibraryFiles(rt.db, titleId).filter((f) => ids.has(f.id));
  const stats = await Promise.all(
    files.map(async (f) => {
      const st = await fs.lstat(f.path).catch(() => undefined);
      return [f.path, st?.size, st && Math.floor(st.mtimeMs), st?.ino];
    }),
  );
  return createHash("sha256")
    .update(JSON.stringify([mark, stats.sort()]))
    .digest("hex")
    .slice(0, 32);
}

const WARNINGS = {
  unreachable: "A media server cannot be asked: nothing about watching is known.",
  stale: "What is known about watching is old.",
  unconfirmed: "Nobody has chosen whose watching counts.",
  newUsers: "A media server has new people.",
} as const;

const warningOf = (o: CleanupOverview) => (o.warning ? WARNINGS[o.warning.kind] : undefined);

const careful = (f: { favorite?: boolean; recent?: boolean; unsure?: boolean; undated?: boolean; fresh?: boolean; coming?: boolean }) =>
  (["favorite", "recent", "unsure", "undated", "fresh", "coming"] as const).filter((k) => f[k]);

const notesOf = (film: CleanupFilm) => NOTES.filter((note) => note !== "kept" && filterFilms([film], { note }).length);

const filmRow = async (rt: Runtime, film: CleanupFilm) => ({
  id: film.id,
  mark: await seenMark(
    rt,
    film.id,
    film.mark,
    film.versions.flatMap((v) => v.files),
  ),
  title: film.title,
  year: film.year,
  sizeGB: gb(filmSize(film)),
  reasons: notesOf(film),
  weakFor: film.weakFor,
  foreign: film.foreign,
  lastWatchedYear: film.lastYear,
  rating: film.rating,
  careful: careful(film).length ? careful(film) : undefined,
  versions: film.versions.map((v) => ({
    version: v.id,
    quality: v.quality,
    codec: v.codec,
    audio: v.audio,
    sizeGB: gb(v.size),
    damaged: v.damaged,
    incomplete: v.incomplete,
    converting: v.queued,
  })),
});

async function listCleanup(rt: Runtime, args: { kind: "films" | "seasons"; note?: string; offset?: number; limit?: number }) {
  const overview = await rt.cleanup.overview();
  const common = {
    warning: warningOf(overview),
    watchingKnown: overview.watchKnown,
    trash: retention(rt),
  };
  if (args.kind === "films") {
    const note = NOTES.find((n) => n === args.note);
    if (args.note && !note) throw toolError(`For films, note is one of: ${NOTES.join(", ")}.`);
    const listed = note ? filterFilms(overview.films, { note }) : filterFilms(overview.films, {}).filter((f) => notesOf(f).length);
    const { rows, ...counts } = page(sortFilms(listed, DEFAULT_SORT, "en"), args, 20);
    return { ...common, ...counts, films: await Promise.all(rows.map((film) => filmRow(rt, film))) };
  }
  const note = SERIES_NOTES.find((n) => n === args.note);
  if (args.note && !note) throw toolError(`For seasons, note is one of: ${SERIES_NOTES.join(", ")}.`);
  const seasons = overview.series.flatMap((series) =>
    series.seasons
      .filter((s) => (note === "kept" ? s.kept : !s.kept && !s.lock && (!note || (note === "old" ? s.old : s.watch === note))))
      .filter((s) => note || s.watch || s.old)
      .map((s) => ({ series, s })),
  );
  seasons.sort((a, b) => b.s.size - a.s.size);
  const { rows, ...counts } = page(seasons, args, 20);
  return {
    ...common,
    ...counts,
    seasons: await Promise.all(
      rows.map(async ({ series, s }) => ({
        id: series.id,
        season: s.season,
        mark: await seenMark(rt, series.id, s.mark, s.files),
        title: series.title,
        year: series.year,
        episodes: s.episodes,
        quality: s.quality,
        codec: s.codec,
        sizeGB: gb(s.size),
        reasons: [s.watch, s.old ? "old" : undefined].filter(Boolean),
        lock: s.lock,
        careful: careful(s).length ? careful(s) : undefined,
      })),
    ),
  };
}

const MOST_AT_ONCE = 20;

const cleanUpInput = z.object({
  films: z
    .array(z.object({ id, versions: z.array(id).min(1).max(20), mark: z.string().max(64) }))
    .min(1)
    .max(MOST_AT_ONCE)
    .optional()
    .describe("From list_cleanup: the film's id and mark, and the versions the user picked."),
  seasons: z
    .array(z.object({ id, season: z.number().int().min(0).max(100_000), mark: z.string().max(64) }))
    .min(1)
    .max(MOST_AT_ONCE)
    .optional(),
});

type CleanedUp = {
  id: number;
  season?: number;
  title: string;
  status: "moved to trash" | "skipped" | "failed";
  reason?: string;
  sizeGB?: number;
};

const CHANGED = "It changed or was watched since list_cleanup showed it, or is kept: list it again and ask the user again.";
const PROTECTED = "A favorite, or watched or started lately: the user can do this on the Clean up page.";
const CONVERTING = "It waits to be converted or is being converted.";

async function cleanUp(rt: Runtime, args: z.infer<typeof cleanUpInput>) {
  if (Boolean(args.films) === Boolean(args.seasons)) throw toolError("Pass films or seasons, one of them.");
  const days = getSettings(rt.db).backupDays;
  // A period of less than a day would take the files out of the trash as they go in
  if (days !== undefined && !(days >= 1))
    throw toolError("The trash keeps nothing with this setting, so this would delete for good: the user can change it in Settings.");
  const overview = await rt.cleanup.overview(true);
  const results: CleanedUp[] = [];
  const skip = (at: { id: number; season?: number }, title: string, reason: string) =>
    results.push({ ...at, title, status: "skipped", reason });

  if (args.films) {
    const chosen: { id: number; versions: number[]; mark: string }[] = [];
    for (const c of args.films) {
      const film = overview.films.find((f) => f.id === c.id);
      const same =
        film &&
        (await seenMark(
          rt,
          film.id,
          film.mark,
          film.versions.flatMap((v) => v.files),
        )) === c.mark;
      if (!film || !same || film.kept) skip({ id: c.id }, film?.title ?? "", CHANGED);
      else if (film.favorite || film.recent) skip({ id: c.id }, film.title, PROTECTED);
      else if (film.versions.some((v) => c.versions.includes(v.id) && v.queued)) skip({ id: c.id }, film.title, CONVERTING);
      else chosen.push({ id: c.id, versions: c.versions, mark: film.mark });
    }
    if (chosen.length) {
      const previews = await rt.cleanup.preview(chosen);
      const ready = chosen.flatMap((c, i) => {
        const p = previews[i]!;
        if ("refused" in p) {
          skip({ id: c.id }, p.title, scrub(rt, en(p.refused)) ?? CHANGED);
          return [];
        }
        return [{ ...c, signature: p.signature }];
      });
      const removed = ready.length ? await rt.cleanup.remove(ready, days) : [];
      for (const r of removed)
        results.push({
          id: Number(r.key),
          title: r.title,
          status: r.status === "deleted" ? "moved to trash" : r.status,
          reason: scrub(rt, en(r.reason)),
          sizeGB: gb(r.frees),
        });
    }
  } else {
    const seasons = new Map(overview.series.flatMap((s) => s.seasons.map((x) => [`${s.id}:${x.season}`, { ...x, title: s.title }])));
    const chosen: { id: number; season: number; mark: string }[] = [];
    for (const c of args.seasons!) {
      const season = seasons.get(`${c.id}:${c.season}`);
      const at = { id: c.id, season: c.season };
      const same = season && (await seenMark(rt, c.id, season.mark, season.files)) === c.mark;
      if (!season || !same || season.kept) skip(at, season?.title ?? "", CHANGED);
      else if (season.lock || season.recent) skip(at, season.title, PROTECTED);
      else chosen.push({ ...at, mark: season.mark });
    }
    if (chosen.length) {
      const previews = await rt.cleanup.previewSeasons(chosen);
      const ready = chosen.flatMap((c, i) => {
        const p = previews[i]!;
        if ("refused" in p) {
          skip({ id: c.id, season: c.season }, p.title, scrub(rt, en(p.refused)) ?? CHANGED);
          return [];
        }
        return [{ ...c, signature: p.signature }];
      });
      const removed = ready.length ? await rt.cleanup.removeSeasons(ready, days) : [];
      for (const r of removed) {
        const [titleId, season] = r.key.split(":").map(Number);
        results.push({
          id: titleId!,
          season,
          title: r.title,
          status: r.status === "deleted" ? "moved to trash" : r.status,
          reason: scrub(rt, en(r.reason)),
          sizeGB: gb(r.frees),
        });
      }
    }
  }
  return { results, trash: retention(rt) };
}

// ---------- trash ----------

const trashView = (e: TrashEntry) => ({
  trashId: e.id,
  title: e.title,
  year: e.year,
  season: e.season ?? undefined,
  episodes: e.episodes.length ? ranges(e.episodes) : undefined,
  why: e.why,
  quality: e.quality ?? undefined,
  files: e.files.length,
  sizeGB: gb(e.size),
  at: new Date(e.at).toISOString(),
});

export const TIDY_TOOLS: Tool[] = [
  tool({
    name: "list_better",
    title: "Could be better",
    description:
      "What the page 'could be better' lists (damaged, cam, without the language, low resolution, much compressed), and the downloads that arrived to replace a file, each file with its mark and verdict. To find a better version: search_releases with titleId (and season), then grab_release with existing.",
    input: z.object({
      reason: z.enum(REASONS).optional(),
      kind: z.enum(KINDS).optional(),
      below: z.enum(THRESHOLDS).optional(),
      language: language.optional(),
      query: z.string().max(200).optional(),
      ...paging(50),
    }),
    effect: "read",
    external: true,
    run: listBetter,
  }),
  tool({
    name: "replace_files",
    title: "Replace files",
    description:
      "Replaces library files with the ones that arrived, as the page does: the old files go to the trash. Take itemId and mark from list_better. confirmed: true only after the user agreed to this; without it only one clearly better file is replaced.",
    input: z.object({
      downloadId,
      files: z
        .array(z.object({ itemId: id, mark: z.string().max(16) }))
        .min(1)
        .max(50),
      confirmed: z.boolean().optional(),
      language: language.optional(),
    }),
    effect: "files",
    run: replaceFiles,
  }),
  tool({
    name: "list_cleanup",
    title: "Suggestions to clean up",
    description:
      "What the page 'Clean up' suggests can go, with reasons and sizes: films (versions of a film) or seasons. Show it to the user and let them pick; clean_up takes the ids and marks from here.",
    input: z.object({
      kind: z.enum(["films", "seasons"]),
      note: z
        .string()
        .max(20)
        .optional()
        .describe("films: weak, duplicate, foreign, old, never, long, kept; seasons: never, long, old, kept."),
      ...paging(50, 20),
    }),
    effect: "read",
    run: listCleanup,
  }),
  tool({
    name: "clean_up",
    title: "Move to the trash",
    description:
      "Moves exactly what the user picked from list_cleanup to the trash (at most 20 at once). Refused: changed or watched since, kept, favorite, being converted. Ask the user first.",
    input: cleanUpInput,
    effect: "files",
    run: cleanUp,
  }),
  tool({
    name: "list_trash",
    title: "Trash",
    description: "What is in the trash, newest first. trashId goes into restore_trash.",
    input: z.object(paging(50, 20)),
    effect: "read",
    run: async (rt, args) => {
      const { rows, ...counts } = page(await listTrash(rt.db), args, 20);
      return { ...counts, trash: retention(rt), entries: rows.map(trashView) };
    },
  }),
  tool({
    name: "restore_trash",
    title: "Bring back from the trash",
    description:
      "Brings entries of the trash back, with the checks of undo: what a replacement brought is taken back too. Ask the user first.",
    input: z.object({ trashIds: z.array(id).min(1).max(MOST_AT_ONCE) }),
    effect: "files",
    run: async (rt, args) => {
      const entries = await listTrash(rt.db);
      const results = [];
      for (const trashId of new Set(args.trashIds)) {
        const entry = entries.find((e) => e.id === trashId);
        if (!entry) {
          results.push({ trashId, restored: 0, problem: "Nothing in the trash under this id: list_trash shows what is." });
          continue;
        }
        const { total, undone, failed } = await restoreTrash(
          rt,
          entry.files.map((f) => f.operationId),
        );
        results.push({
          trashId,
          title: entry.title,
          files: total,
          restored: undone,
          problems: failed.length ? [...new Set(failed.map((r) => scrub(rt, en(r))))] : undefined,
        });
      }
      return { results };
    },
  }),
];
