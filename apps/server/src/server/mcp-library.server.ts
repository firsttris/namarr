/** MCP tools for the library: what is there and what is missing, releases, and the downloads. */
import * as path from "node:path";
import {
  allItems,
  dashboardStats,
  getLibraryTitle,
  getSettings,
  listCollections,
  listImdbRatings,
  listOmdbRatings,
  listQuasarrDownloads,
  SERIES_PROVIDERS,
} from "@namarr/db";
import { toolError } from "@speicherstadt/mcp";
import { z } from "zod";
import { isBroken } from "~/lib/library-copies";
import { affected } from "~/lib/library-health";
import { describeDownloads } from "./downloads.server.ts";
import type { CheckedFile, LibraryTitleDetail, LibraryTitleSummary } from "./library.server.ts";
import { atQuasarr, en, gb, needsQuasarr, page, paging, ranges, scrub, type Tool, tool } from "./mcp-tool.server.ts";
import type { ParsedQuasarrRelease } from "./quasarr.server.ts";
import {
  absoluteOf,
  externalTitle,
  keepTicket,
  searchFilmReleases,
  searchTitleReleases,
  type Ticket,
  ticketOf,
} from "./releases.server.ts";
import type { Runtime } from "./runtime.server.ts";

const id = z.number().int().positive();
const language = z.string().regex(/^[a-z]{2,3}$/);
const wantedOr = (rt: Runtime, chosen?: string) => chosen ?? getSettings(rt.db).language.slice(0, 2).toLowerCase();

// ---------- library ----------

const PROBLEMS = ["missing", "damaged", "language", "lowres", "duplicates", "misnamed"] as const;
type Problem = (typeof PROBLEMS)[number];

function problemsOf(t: LibraryTitleSummary, wanted: string): Problem[] {
  const found: Record<Problem, boolean> = {
    missing: t.missingCount > 0,
    damaged: affected(t.health, "damaged", wanted) > 0,
    language: affected(t.health, "audio", wanted) > 0,
    lowres: affected(t.health, "lowres", wanted) > 0,
    duplicates: t.duplicateCount > 0,
    misnamed: t.wrongNameCount > 0,
  };
  return PROBLEMS.filter((p) => found[p]);
}

const folded = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

function titleRow(t: LibraryTitleSummary, wanted: string) {
  return {
    titleId: t.id,
    kind: t.kind,
    title: t.title,
    year: t.year,
    files: t.fileCount,
    ...(t.kind === "series" ? { episodes: t.haveEpisodes, missingEpisodes: t.missingCount } : {}),
    problems: problemsOf(t, wanted),
    ...(t.ignored ? { ignored: true } : {}),
  };
}

const fileView = (f: CheckedFile, expected?: number) => ({
  file: path.basename(f.path),
  quality: f.media?.resolution ?? f.quality ?? undefined,
  codec: f.media?.videoCodec,
  sizeGB: gb(f.size),
  audio: f.media ? [...new Set(f.media.audio.map((a) => a.language ?? "und"))] : undefined,
  subtitles: f.media
    ? [...new Set([...f.media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(f.sidecars ?? [])])]
    : undefined,
  edition: f.edition ?? undefined,
  part: f.part ?? undefined,
  damaged: f.media?.problem || isBroken(f) || expected ? true : undefined,
});

const FILM_FILES = 10;
const EPISODE_ROWS = 100;

function seasonsView(detail: LibraryTitleDetail) {
  return detail.seasons.map((s) => ({
    season: s.season,
    have: s.haveCount,
    aired: s.totalAiredCount,
    missing: ranges(s.episodes.filter((e) => e.status === "missing").map((e) => e.episode)) || undefined,
    upcoming: s.episodes.filter((e) => e.status === "upcoming").length || undefined,
    ...(s.ignored ? { ignored: true } : {}),
  }));
}

function getTitle(rt: Runtime, args: { titleId: number; season?: number; episodeOffset?: number }) {
  const detail = rt.library.getTitleDetail(args.titleId);
  if (!detail) throw toolError("No such title in the library: search_library finds the titleId.");
  const { title } = detail;
  const settings = getSettings(rt.db);
  const imdb = settings.imdb?.enabled ? listImdbRatings(rt.db).find((r) => r.imdbId === title.imdbId)?.rating : undefined;
  const meta = settings.critics?.enabled ? listOmdbRatings(rt.db).find((r) => r.imdbId === title.imdbId)?.metascore : undefined;
  const facts = {
    titleId: title.id,
    kind: title.kind,
    title: title.title,
    year: title.year,
    imdbId: title.imdbId,
    genres: title.genres ?? undefined,
    ratings: imdb || meta ? { imdb: imdb ?? undefined, metascore: meta ?? undefined } : undefined,
    folder: title.rootFolder,
    duplicates: detail.duplicateCount || undefined,
    misnamed: detail.wrongNameCount || undefined,
    ...(title.ignored ? { ignored: true } : {}),
  };
  if (title.kind === "movie") {
    const files = detail.files.slice(0, FILM_FILES).map((f) => fileView(f, detail.tooShort[f.id]));
    return { ...facts, files, filesLeftOut: detail.files.length - files.length || undefined };
  }
  if (args.season === undefined)
    return {
      ...facts,
      files: detail.files.length,
      sizeGB: gb(detail.files.reduce((n, f) => n + f.size, 0)),
      seasons: seasonsView(detail),
      hint: "Ask again with a season for its episodes.",
    };
  const season = detail.seasons.find((s) => s.season === args.season);
  if (!season) throw toolError(`The series has no season ${args.season}: get_title without a season lists them.`);
  const offset = args.episodeOffset ?? 0;
  const episodes = season.episodes.slice(offset, offset + EPISODE_ROWS).map((e) => ({
    episode: e.episode,
    title: e.title ?? undefined,
    airDate: e.airDate ?? undefined,
    status: e.status,
    files: e.files.length ? e.files.map((f) => fileView(f, detail.tooShort[f.id])) : undefined,
  }));
  const more = season.episodes.length - offset - episodes.length;
  return {
    ...facts,
    season: season.season,
    episodes,
    episodesLeftOut: more || undefined,
    ...(more ? { nextEpisodeOffset: offset + episodes.length } : {}),
  };
}

// ---------- missing ----------

function missingSeries(rt: Runtime, args: { offset?: number; limit?: number }) {
  const short = rt.library.listOverview().filter((t) => t.kind === "series" && t.missingCount > 0);
  short.sort((a, b) => b.missingCount - a.missingCount || a.title.localeCompare(b.title));
  const { rows, ...counts } = page(short, args, 20);
  return {
    ...counts,
    series: rows.map((t) => ({
      titleId: t.id,
      title: t.title,
      year: t.year,
      missingEpisodes: t.missingCount,
      seasons: seasonsView(rt.library.getTitleDetail(t.id)!).flatMap(({ season, missing }) => (missing ? [{ season, missing }] : [])),
    })),
  };
}

function missingFilms(rt: Runtime, args: { offset?: number; limit?: number }) {
  const short = rt.library.listFilmSeries().filter((c) => !c.ignored && c.missing > 0);
  const { rows, ...counts } = page(short, args, 20);
  return {
    ...counts,
    collections: rows.map((c) => ({
      collection: c.name,
      have: c.films.length - c.missing,
      missing: c.films.filter((f) => !f.titleId).map((f) => ({ filmId: f.id, title: f.title, year: f.year })),
    })),
  };
}

// ---------- releases ----------

const RELEASE_ROWS = 15;

type Found = ParsedQuasarrRelease & { verdict?: { kind: string; why: string; from?: string; to?: string } };

async function releaseView(rt: Runtime, release: Found, searched: Omit<Ticket, "releaseId" | "name">) {
  // What the release itself names, where the search did not: whether it replaces something depends on it
  const ticket =
    searched.category === "tv"
      ? {
          ...searched,
          season: searched.season ?? release.season,
          episode: searched.episode ?? (release.episodes.length === 1 ? release.episodes[0] : undefined),
        }
      : searched;
  return {
    releaseId: await keepTicket(rt, { ...ticket, releaseId: release.id, name: release.title }),
    inLibrary: (ticket.titleId !== undefined && rt.quasarr.has(ticket)) || undefined,
    name: scrub(rt, release.title),
    sizeGB: gb(release.sizeBytes),
    resolution: release.resolution,
    source: release.source,
    codec: release.videoCodec,
    languages: release.languages,
    season: release.season,
    episodes: release.episodes.length ? release.episodes : undefined,
    mismatch: release.mismatch,
    warnings: release.warnings.length ? release.warnings.slice(0, 5).map((w) => scrub(rt, w, 120)) : undefined,
    needsInput: release.interactionKnown || undefined,
    verdict: release.verdict,
  };
}

const searchReleasesInput = z.object({
  titleId: id.optional().describe("A title of the library (search_library)."),
  filmId: z
    .string()
    .regex(/^\d{1,12}$/)
    .optional()
    .describe("A missing film of a collection (list_missing)."),
  metadata: z
    .object({ provider: z.enum(SERIES_PROVIDERS), kind: z.enum(["movie", "series"]), id: z.string().min(1).max(100) })
    .optional()
    .describe("A result of search_metadata, for what the library does not have."),
  season: z.number().int().min(0).optional(),
  episode: z.number().int().min(0).optional(),
  language: language.optional().describe("Language looked for (default: that of the titles)."),
});

async function searchReleases(rt: Runtime, args: z.infer<typeof searchReleasesInput>) {
  if ([args.titleId, args.filmId, args.metadata].filter(Boolean).length !== 1)
    throw toolError("Pass exactly one of titleId, filmId or metadata.");
  needsQuasarr(rt);
  if (args.filmId && !listCollections(rt.db).some((c) => c.parts.some((p) => p.id === args.filmId)))
    throw toolError("No such film in a film series of the library: list_missing names them with their filmId.");
  const wanted = wantedOr(rt, args.language);
  const at = { season: args.season, episode: args.episode };
  let titleId = args.titleId;
  let external: Awaited<ReturnType<typeof externalTitle>> | undefined;
  if (args.metadata) {
    external = await externalTitle(rt, args.metadata);
    titleId = external.known?.id;
  }
  if (args.filmId) {
    const owned = rt.library
      .listFilmSeries()
      .flatMap((c) => c.films)
      .find((f) => f.id === args.filmId);
    titleId = owned?.titleId;
  }
  const answer = async (items: Found[], ticket: Omit<Ticket, "releaseId" | "name">, more: object) => ({
    ...more,
    total: items.length,
    leftOut: Math.max(0, items.length - RELEASE_ROWS) || undefined,
    releases: await Promise.all(items.slice(0, RELEASE_ROWS).map((r) => releaseView(rt, r, ticket))),
  });

  if (titleId !== undefined) {
    const title = getLibraryTitle(rt.db, titleId);
    if (!title) throw toolError("No such title in the library: search_library finds the titleId.");
    const ticket = { category: title.kind === "movie" ? "movies" : "tv", titleId, ...at } as const;
    // There is something to compare with: the rules of the page "could be better" say what each release is
    const inLibrary = rt.quasarr.has({ titleId, ...at }) && (title.kind === "movie" || args.season !== undefined);
    if (inLibrary) {
      const found = await atQuasarr(rt, () => rt.upgrade.search({ titleId: title.id, ...at, wanted }));
      return answer(found.items, ticket, {
        titleId,
        inLibrary: { sizeGB: gb(found.present.size), resolution: found.present.resolution, languages: found.present.languages },
        complete: found.complete,
      });
    }
    const absoluteEpisode =
      args.season !== undefined && args.episode !== undefined ? absoluteOf(rt, title, args.season, args.episode) : undefined;
    const found = await atQuasarr(rt, () =>
      searchTitleReleases(rt, {
        titleId: title.id,
        ...(absoluteEpisode ? { absoluteEpisode } : at),
        preferredLanguage: wanted,
      }),
    );
    return answer(found.items, ticket, { titleId, inLibrary: false, complete: found.complete });
  }
  if (args.filmId) {
    const { result, expected } = await atQuasarr(rt, () => searchFilmReleases(rt, args.filmId!, wanted));
    return answer(result.items, { category: "movies", expected }, { inLibrary: false, complete: result.complete });
  }
  const { expected } = external!;
  if (!expected.imdbId) throw toolError("The metadata source knows no IMDb id for this title, and Quasarr needs one.");
  const found = await atQuasarr(rt, () =>
    rt.quasarr.search({ kind: expected.kind, title: expected.title, imdbId: expected.imdbId!, ...at, preferredLanguage: wanted }),
  );
  return answer(
    found.items,
    { category: expected.kind === "movie" ? "movies" : "tv", expected, ...at },
    { inLibrary: false, complete: found.complete },
  );
}

// ---------- downloads ----------

type Described = ReturnType<typeof describeDownloads>[number];

const settled = (d: Described) => d.group === "attention" || (d.group === "finished" && d.result !== "renaming");

const WAITING_FILES = 10;

function downloadView(rt: Runtime, d: Described) {
  const items = d.importedJobId ? allItems(rt.db, d.importedJobId) : [];
  const done = items.filter((i) => i.state === "done" && i.targetPath).map((i) => i.targetPath!);
  const waiting = items.filter((i) => i.state !== "done" && (i.state === "needs_review" || i.state === "failed" || i.conflict !== null));
  return {
    id: d.id,
    name: scrub(rt, d.name),
    release: scrub(rt, d.title),
    state: d.state,
    progressPercent: d.group === "loading" ? (d.progressPercent ?? undefined) : undefined,
    group: d.group,
    result: d.result,
    reason: scrub(rt, en(d.reason)),
    needs:
      d.state === "awaiting_interaction"
        ? "Input in Quasarr (a captcha or similar): the user does that in Quasarr or on namarr's downloads list."
        : undefined,
    replacement: d.wish ? "Arrived to replace a file: list_better shows the comparison." : undefined,
    jobId: d.importedJobId ?? undefined,
    finalPaths: done.length ? done.slice(0, WAITING_FILES) : undefined,
    finalPathsLeftOut: Math.max(0, done.length - WAITING_FILES) || undefined,
    waiting: waiting.length
      ? waiting.slice(0, WAITING_FILES).map((i) => ({
          itemId: i.id,
          file: path.basename(i.sourcePath),
          state: i.state,
          reasons: [...i.reasons, i.conflict, i.error].flatMap((r) => (r ? [scrub(rt, en(r))] : [])),
        }))
      : undefined,
    waitingLeftOut: Math.max(0, waiting.length - WAITING_FILES) || undefined,
  };
}

/** A proxy in front of namarr cuts off a request that takes longer than about a minute. */
const MAX_WAIT = 50;
/** How often Quasarr is asked while a call waits. */
const ASK_EVERY = 3000;

async function listDownloads(rt: Runtime, args: { id?: string; waitSeconds?: number; offset?: number; limit?: number }) {
  needsQuasarr(rt);
  const until = Date.now() + (args.waitSeconds ?? 0) * 1000;
  for (;;) {
    const status = await rt.quasarr.poll();
    let rows = describeDownloads(rt.db, status.downloads);
    if (args.id !== undefined) {
      rows = rows.filter((d) => d.id === args.id);
      if (!rows.length) throw toolError("No such download: list_downloads without id lists them.");
    }
    // Waiting is of no use while Quasarr cannot be asked
    const left = until - Date.now();
    if (!status.error && left > 0 && rows.some((d) => !settled(d))) {
      await new Promise((r) => setTimeout(r, Math.min(left, ASK_EVERY)));
      continue;
    }
    const { rows: shown, ...counts } = page(rows, args, 20);
    return {
      downloaderConnected: status.downloaderConnected,
      quasarr: status.error ? { problem: "Quasarr could not be asked; the states are the last known ones." } : undefined,
      inbox: dashboardStats(rt.db).inboxOpen,
      ...counts,
      downloads: shown.map((d) => downloadView(rt, d)),
    };
  }
}

export const LIBRARY_TOOLS: Tool[] = [
  tool({
    name: "search_library",
    title: "Search library",
    description:
      "Films and series of the library: by name and kind, or those with a problem (missing episodes, damaged, sound without the language, low resolution, duplicates, misnamed). Short rows, paged.",
    input: z.object({
      query: z.string().max(200).optional(),
      kind: z.enum(["movie", "series"]).optional(),
      filter: z.enum(PROBLEMS).optional(),
      language: language.optional().describe("For filter language and the problems of each row (default: that of the titles)."),
      ...paging(50),
    }),
    effect: "read",
    run: (rt, args) => {
      const wanted = wantedOr(rt, args.language);
      const q = args.query && folded(args.query);
      const found = rt.library
        .listOverview()
        .filter(
          (t) =>
            (!args.kind || t.kind === args.kind) &&
            (!q || folded(t.title).includes(q)) &&
            (!args.filter || problemsOf(t, wanted).includes(args.filter)),
        );
      found.sort((a, b) => a.title.localeCompare(b.title, "de", { numeric: true }));
      const { rows, ...counts } = page(found, args);
      return { ...counts, titles: rows.map((t) => titleRow(t, wanted)) };
    },
  }),
  tool({
    name: "get_title",
    title: "Title",
    description:
      "One title of the library: facts, ratings if held, files; for a series its seasons with the missing episodes as ranges. With season: that season's episodes (100 at a time).",
    input: z.object({ titleId: id, season: z.number().int().min(0).optional(), episodeOffset: z.number().int().min(0).optional() }),
    effect: "read",
    run: getTitle,
  }),
  tool({
    name: "list_missing",
    title: "What is missing",
    description:
      "Missing episodes of the series, and films missing from the film series of which the library has some (filmId goes into search_releases). Paged, both kinds unless kind says one.",
    input: z.object({ kind: z.enum(["series", "films"]).optional(), ...paging(50, 20) }),
    effect: "read",
    run: (rt, args) => ({
      ...(args.kind !== "films" ? { series: missingSeries(rt, args) } : {}),
      ...(args.kind !== "series" ? { films: missingFilms(rt, args) } : {}),
    }),
  }),
  tool({
    name: "search_releases",
    title: "Search releases",
    description:
      "Asks Quasarr for releases of a library title (season, episode), a missing film of a collection, or a search_metadata result. Where the library already has it, each release has a verdict against what is there. Releases are ranked, at most 15; releaseId goes into grab_release and holds for an hour.",
    input: searchReleasesInput,
    effect: "read",
    external: true,
    run: searchReleases,
  }),
  tool({
    name: "grab_release",
    title: "Load a release",
    description:
      'Hands one release of search_releases to Quasarr. namarr then imports and renames it by itself. Where the library already has it, say existing: "replace" (arrives for comparison, nothing moves until replace_files) or "keep_both" (lands next to it).',
    input: z.object({
      releaseId: z.string().regex(/^rel_[0-9a-f]{16}$/),
      existing: z.enum(["replace", "keep_both"]).optional(),
    }),
    effect: "download",
    external: true,
    run: async (rt, args) => {
      needsQuasarr(rt);
      const ticket = await ticketOf(rt, args.releaseId);
      if (!ticket) throw toolError("Unknown or expired releaseId: search_releases again and take one of its releases.");
      const running = listQuasarrDownloads(rt.db).find(
        (d) => d.releaseId === ticket.releaseId && !d.importedJobId && d.state !== "failed" && d.state !== "removed",
      );
      if (running) return { alreadyLoading: true, id: running.id, state: running.state };
      const inLibrary = ticket.titleId !== undefined && rt.quasarr.has(ticket);
      if (inLibrary && !args.existing)
        throw toolError(
          'The library already has this. Ask the user, then pass existing: "replace" (compared first, replaced only after they agree) or "keep_both".',
        );
      const saved = await atQuasarr(rt, () =>
        rt.quasarr.grab({
          releaseId: ticket.releaseId,
          title: ticket.name,
          category: ticket.category,
          titleId: ticket.titleId,
          season: ticket.season,
          episode: ticket.episode,
          wish: args.existing === "replace" && inLibrary,
          expected: ticket.expected,
        }),
      );
      const [described] = describeDownloads(rt.db, [saved]);
      const afterImport = getSettings(rt.db).quasarr?.afterImport;
      return {
        ...downloadView(rt, described!),
        ...(afterImport === "delete"
          ? { afterImport: "Settings: once every file is filed, Quasarr deletes what is left of the download." }
          : {}),
      };
    },
  }),
  tool({
    name: "list_downloads",
    title: "Downloads",
    description:
      "The downloads namarr asked Quasarr for: state, what became of the finished ones with the final paths or why a file waits, and how much waits in the inbox. With id and waitSeconds it waits until that one is through or needs the user.",
    input: z.object({
      id: z.string().min(1).max(200).optional(),
      waitSeconds: z.number().int().min(0).max(MAX_WAIT).optional(),
      ...paging(30, 20),
    }),
    effect: "read",
    external: true,
    run: listDownloads,
  }),
  tool({
    name: "retry_download",
    title: "Retry a download",
    description: "Asks Quasarr to try a failed download again, or one that waits for input once that is done.",
    input: z.object({ id: z.string().min(1).max(200) }),
    effect: "download",
    external: true,
    run: async (rt, args) => {
      needsQuasarr(rt);
      const row = listQuasarrDownloads(rt.db).find((d) => d.id === args.id);
      if (!row) throw toolError("No such download: list_downloads lists them.");
      if (row.state !== "failed" && row.state !== "awaiting_interaction")
        throw toolError("Only a download that failed or waits for input can be tried again.");
      const updated = await atQuasarr(rt, () => rt.quasarr.retry(args.id));
      return downloadView(rt, describeDownloads(rt.db, [updated])[0]!);
    },
  }),
];
