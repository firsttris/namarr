/**
 * The files the formats page shows its formats on: real ones of the user's library, chosen so that they differ, and
 * one of their own, read like the workbench reads it. What comes out is what the rename itself would be given.
 */
import * as path from "node:path";
import {
  AUDIO_EXTENSIONS,
  buildValues,
  type FormatInput,
  loadDetails,
  type MatchResult,
  type MetadataProvider,
  matchAll,
  parse,
  parseTrack,
  prober,
  resolveInRoots,
  unloadedTokens,
  VIDEO_EXTENSIONS,
} from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import {
  allowedRoots,
  episodesOfFile,
  type FormatKind,
  getSettings,
  type JobConfig,
  listLibraryEpisodes,
  listOverrides,
  recentLibraryFiles,
  renamedFiles,
  type SeriesProvider,
} from "@namarr/db";
import { askFiles } from "./job-evidence.server.ts";
import { probeMissing } from "./job-media.server.ts";
import type { Runtime } from "./runtime.server.ts";

export type FormatFile = {
  /** The file with its folders: what a folder name says is read from it. */
  path: string;
  input: FormatInput;
  /** Tokens whose value the source was not asked for, or did not answer: not the same as missing. */
  unloaded: string[];
  /** The metadata source knows the file; without that the workbench would not name it yet. */
  recognised: boolean;
};

const NOT_OF_KIND = {
  movie: msg("formats_error_not_movie"),
  series: msg("formats_error_not_series"),
  album: msg("formats_error_not_album"),
};

/** How many files of each source are looked at to pick the examples. */
const LOOK_AT = 300;
/** How long a source may stay silent before the page goes on without its details. */
const SILENT_AFTER_MS = 5000;

type Candidate = {
  path: string;
  input: FormatInput;
  /** Read from the library, not from a job: nothing was ever read from inside it. */
  fromLibrary?: boolean;
};

function renamed(rt: Runtime, kind: FormatKind): Candidate[] {
  return renamedFiles(rt.db, kind, LOOK_AT).flatMap((item) => {
    const match = item.matchJson as MatchResult | null;
    if (!item.parsedJson || !match?.best) return [];
    const input = { parsed: item.parsedJson, match: match.best, episodes: match.episodes, track: match.track };
    return [{ path: item.sourcePath, input: { ...input, original: path.basename(item.sourcePath) } }];
  });
}

/** Files namarr found in the library but did not rename itself. */
function scanned(rt: Runtime, kind: "movie" | "series"): Candidate[] {
  const rows = [...recentLibraryFiles(rt.db, kind, LOOK_AT)];
  if (kind === "series") rows.push(...recentLibraryFiles(rt.db, kind, 5, { multi: true }));
  const known = new Map<number, ReturnType<typeof listLibraryEpisodes>>();
  return rows.map(({ file, title }) => {
    const numbers = new Set(episodesOfFile(file));
    let all = known.get(title.id);
    if (!all && numbers.size) {
      all = listLibraryEpisodes(rt.db, title.id);
      known.set(title.id, all);
    }
    const episodes = (all ?? [])
      .filter((e) => numbers.has(`${e.season}x${e.episode}`))
      .sort((a, b) => a.season - b.season || a.episode - b.episode)
      .map((e) => ({
        season: e.season,
        episode: e.episode,
        absolute: e.absolute ?? undefined,
        title: e.title ?? undefined,
        airDate: e.airDate ?? undefined,
      }));
    const ids = { imdb: title.imdbId ?? undefined, tmdb: title.tmdbId ?? undefined, tvdb: title.tvdbId ?? undefined };
    const match = {
      provider: title.provider,
      id: title.externalId,
      kind,
      title: title.title,
      year: title.year ?? undefined,
      ids: Object.values(ids).some(Boolean) ? ids : undefined,
    };
    const parsed = parse(path.relative(title.rootFolder, file.path));
    return { path: file.path, fromLibrary: true, input: { parsed, match, episodes, original: path.basename(file.path) } };
  });
}

/** How much a format could say about a file. */
const richness = ({ input }: Candidate) => Object.values(buildValues(input)).filter((v) => v !== undefined && v !== "").length;

/** One with many values, one with few, and for series a file of two episodes, or one in between. */
export function pickExamples(candidates: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  const all = candidates.filter((c) => !seen.has(c.input.original) && seen.add(c.input.original));
  const scored = all.map((c) => ({ c, score: richness(c), title: `${c.input.match?.id}`, double: (c.input.episodes?.length ?? 0) > 1 }));
  if (!scored.length) return [];
  const chosen: typeof scored = [];
  const take = (from: typeof scored) => {
    const open = from.filter((s) => !chosen.includes(s));
    // Another film or show where there is one
    const next = open.find((s) => !chosen.some((c) => c.title === s.title)) ?? open[0];
    if (next) chosen.push(next);
  };
  const double = scored.find((s) => s.double);
  const plain = scored.filter((s) => !s.double);
  const byScore = [...(plain.length ? plain : scored)].sort((a, b) => b.score - a.score);
  take(byScore);
  take([...byScore].reverse());
  if (double && !chosen.includes(double)) chosen.push(double);
  else take([...byScore.slice(Math.floor(byScore.length / 2)), ...byScore]);
  return chosen.map((s) => s.c);
}

/** The details of each title, from the source that named it; what could not be loaded is said, not shown as missing. */
async function withDetails(rt: Runtime, files: Candidate[], recognised: boolean[]): Promise<FormatFile[]> {
  const settings = getSettings(rt.db);
  // Copies: the source's answers are written into them
  const matches = files.map((f) => (f.input.match ? { ...f.input.match } : undefined));
  const sources = new Set(matches.flatMap((m) => (m && m.kind !== "album" ? [m.provider] : [])));
  for (const name of sources) {
    const provider: MetadataProvider | undefined = rt.provider({ series: name as SeriesProvider, movies: name as SeriesProvider });
    if (!provider) continue;
    const own = matches.flatMap((m) =>
      m?.provider === name ? [{ best: m, episodes: [], alternatives: [], confidence: 1, reasons: [] }] : [],
    );
    const options = { language: settings.language, stalledMs: SILENT_AFTER_MS };
    const failed = (err: unknown, title: string) => rt.log.warn({ err, title }, "Metadata source did not give the details of a title");
    await loadDetails(own, provider, { ...options, full: true, onError: failed });
    await loadDetails(own, provider, { ...options, onError: failed });
    for (const [i, m] of matches.entries()) {
      const loaded = own.find((o) => o.best === m || (o.best.id === m?.id && o.best.kind === m.kind))?.best;
      if (m && loaded && m.provider === name) matches[i] = loaded;
    }
  }
  return files.map((f, i) => {
    const match = matches[i];
    // The tracklist and the other names are not needed for a name, and long
    const slim = match && { ...match, tracks: undefined, aliases: undefined };
    return {
      path: f.path,
      input: { ...f.input, match: slim },
      unloaded: match ? unloadedTokens(match, f.input.parsed.ids) : [],
      recognised: recognised[i] ?? true,
    };
  });
}

/** Up to three files of the library for a kind of format; none while the library has none. */
export async function formatFiles(rt: Runtime, kind: FormatKind): Promise<FormatFile[]> {
  let candidates = renamed(rt, kind);
  // A library namarr only scanned has no jobs to ask
  if (kind !== "album" && candidates.length < 3) candidates = [...candidates, ...scanned(rt, kind)];
  const chosen = pickExamples(candidates);
  // What the check of a library never read: the same names, resolution and codec, as a rename would find
  const unread = chosen.filter((c) => c.fromLibrary);
  await probeMissing(
    { probe: prober(rt.env.ffprobe) } as Parameters<typeof probeMissing>[0],
    unread.map((c) => ({ path: c.path }) as Parameters<typeof probeMissing>[1][number]),
    unread.map((c) => c.input.parsed),
  );
  return withDetails(rt, chosen, []);
}

/** A file the user chose, read and matched like a job of the workbench would. */
export async function ownFormatFile(rt: Runtime, kind: FormatKind, file: string): Promise<FormatFile> {
  const settings = getSettings(rt.db);
  const real = await resolveInRoots(file, allowedRoots(settings));
  const extension = path.extname(real).slice(1).toLowerCase();
  const music = kind === "album";
  if (!(music ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS).includes(extension))
    throw new Error(music ? msg("formats_error_notAudio") : msg("formats_infer_notAVideo"));
  const probe = prober(rt.env.ffprobe);
  const parsed = music
    ? parseTrack(real, { probe: await probe(real), loose: true })
    : parse(path.join(path.basename(path.dirname(real)), path.basename(real)));
  if (!music) await probeMissing({ probe } as Parameters<typeof probeMissing>[0], [{ path: real } as never], [parsed]);

  const provider = rt.provider({ media: music ? "music" : "video" });
  let match: MatchResult | undefined;
  if (provider) {
    const input = { key: "0", parsed, file: real };
    const results = await matchAll([input], provider, { language: settings.language, overrides: listOverrides(rt.db) });
    // An .nfo or the title inside the file may know better
    const job = { id: 0, config: { language: settings.language } as JobConfig };
    if (!music)
      await askFiles(
        { db: rt.db, log: rt.log, probe },
        job as Parameters<typeof askFiles>[1],
        [input],
        results,
        provider,
        AbortSignal.timeout(20_000),
      );
    match = results.get("0");
  }
  const best = match?.best;
  const actual = best?.kind ?? (parsed.kind.value === "episode" ? "series" : parsed.kind.value === "track" ? "album" : "movie");
  if (actual !== kind && (best || parsed.kind.value !== "unknown")) throw new Error(NOT_OF_KIND[kind]);
  const input = { parsed, match: best, episodes: match?.episodes, track: match?.track, original: path.basename(real) };
  const [result] = await withDetails(rt, [{ path: real, input }], [Boolean(best)]);
  return result!;
}
