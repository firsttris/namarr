import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  askEvidence,
  folderOf,
  imdbOfNfo,
  isOpen,
  type MatchResult,
  type MetadataProvider,
  mapLimit,
  normalizeTitle,
  type Parsed,
  packedIn,
  parseName,
  SUGGEST_THRESHOLD,
  splitExtension,
  VIDEO_EXTENSIONS,
} from "@namarr/core";
import { allItems, type Db, getSettings, type Job, wroteNfo } from "@namarr/db";
import { movieHash } from "@namarr/providers";
import type { JobServiceDeps } from "./job-common.server.ts";
import { nfoDigest } from "./nfo.server.ts";

// What speaks of a video besides its name: the NFO next to it, the title inside it, its checksum at OpenSubtitles.

/** Files looked at together, like for ffprobe. */
const TOGETHER = 4;
/** OpenSubtitles answers one question a second, and someone waits for the preview. */
const MAX_LOOKUPS = 100;
/** An NFO is text; its picture of letters and the links fit in here. */
const NFO_BYTES = 256 * 1024;
/** A folder with more of them is a collection, and none speaks for all. */
const MAX_NFOS = 20;
const ARCHIVES = ["rar", "zip", "7z", "001"];

type Input = { key: string; parsed: Parsed; file: string };
type Folder = {
  /** Videos without samples and trailers; archives that can hold one more. */
  videos: number;
  archives: number;
  /** By their names without the ending. */
  nfos: Map<string, string>;
  /** Those not called like one of the videos. */
  loose: string[];
};

/** Neither is another movie; "Trailer Park Boys" is one. */
const isPreview = (file: string) => {
  const name = path.basename(file);
  return parseName(name).sample === true || /(?:^|[ ._-])(?:sample|trailer)$/i.test(splitExtension(name).stem);
};
/** "movie.subs.rar", not "Movie.German.Subs.1080p.rar" */
const SUBTITLES = /(?:^|[ ._-])(?:vob)?subs?\.[a-z0-9]+$/i;

const extensionOf = (name: string) => path.extname(name).slice(1).toLowerCase();
const stemOf = (name: string) => splitExtension(name).stem.toLowerCase();

/** The IMDb title an NFO links to. One that namarr wrote itself says only what namarr thought: it confirms nothing. */
export async function nfoEvidence(db: Db, file: string): Promise<string | undefined> {
  const handle = await fs.open(file, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buffer = Buffer.alloc(NFO_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, NFO_BYTES, 0);
    if (wroteNfo(db, nfoDigest(buffer.subarray(0, bytesRead)))) return undefined;
    return imdbOfNfo(buffer.toString("latin1", 0, bytesRead));
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

async function lookInto(dir: string): Promise<Folder> {
  const entries: Dirent[] = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = entries.filter((e) => e.isFile()).map((e) => e.name);
  const videos = names.filter((n) => VIDEO_EXTENSIONS.includes(extensionOf(n)) && !isPreview(n));
  const nfos = new Map(names.filter((n) => extensionOf(n) === "nfo").map((n) => [stemOf(n), n]));
  const taken = new Set(videos.map(stemOf));
  return {
    videos: videos.length,
    archives: names.filter((n) => ARCHIVES.includes(extensionOf(n)) && !SUBTITLES.test(n)).length,
    nfos,
    loose: [...nfos].flatMap(([stem, name]) => (taken.has(stem) ? [] : [name])),
  };
}

/** "info", "movie", "grp-abc": says nothing about what it is for. */
const GENERIC = /^(?:info|infos|release|movie|film|readme|nfo|tvshow|season|[a-z0-9]{2,12}-[a-z0-9._-]+)$/i;

/** Whether an NFO that is called like none of the videos can speak of this one. */
function mayMean(nfo: string, parsed: Parsed, { best, confidence }: MatchResult, alone: boolean): boolean {
  const { stem } = splitExtension(nfo);
  const named = parseName(`${stem}.mkv`);
  const season = parsed.season ?? parsed.folder?.season;
  // That of another episode or season
  if (named.episodes.length && parsed.episodes.length && !named.episodes.some((e) => parsed.episodes.includes(e))) return false;
  if (named.season !== undefined && season !== undefined && named.season !== season) return false;
  if (GENERIC.test(stem) && named.year === undefined) return true;
  const found = best && confidence >= SUGGEST_THRESHOLD ? best : undefined;
  // Nothing better is known, and one alone only suggests
  if (!found && alone) return true;
  const titles = [parsed.title, parsed.folder?.title, ...(parsed.altTitles ?? []), found?.title, found?.originalTitle];
  return titles.some((t) => t && named.title && normalizeTitle(t) === normalizeTitle(named.title));
}

/** Replaces the matches in `results` that would wait and that something else confirms or finds. */
export async function askFiles(
  deps: Pick<JobServiceDeps, "db" | "log" | "probe" | "identify">,
  job: Job,
  inputs: Input[],
  results: Map<string, MatchResult>,
  provider: MetadataProvider,
  signal: AbortSignal,
): Promise<void> {
  const auto = job.config.autoThreshold;
  const open = inputs.filter(({ key, parsed }) => isOpen(parsed, results.get(key)!, auto));
  if (!open.length) return;
  const settings = getSettings(deps.db);
  const { subtitles } = settings;
  const source = subtitles.identify && subtitles.apiKey ? deps.identify?.(subtitles) : undefined;
  let lookups = 0;
  let refused = false;

  const inJob = new Map<string, number>();
  // All of the job, not only those asked about now
  for (const file of new Set([...inputs.map((i) => i.file), ...allItems(deps.db, job.id).map((i) => i.sourcePath)])) {
    if (isPreview(file)) continue;
    inJob.set(folderOf(file), (inJob.get(folderOf(file)) ?? 0) + 1);
  }
  const folders = new Map<string, Promise<Folder>>();
  const folderAt = (dir: string) => {
    const folder = folders.get(dir) ?? lookInto(dir);
    folders.set(dir, folder);
    return folder;
  };
  const ids = new Map<string, Promise<string | undefined>>();
  const idIn = (file: string) => {
    const id = ids.get(file) ?? nfoEvidence(deps.db, file);
    ids.set(file, id);
    return id;
  };

  await mapLimit(open, TOGETHER, async ({ key, parsed, file }) => {
    if (signal.aborted) return;
    const dir = folderOf(file);
    const { videos, archives, nfos, loose } = await folderAt(dir);
    const packed = packedIn(file) !== undefined;
    const alone = inJob.get(dir) === 1 && (packed ? videos === 0 : videos === 1 && archives === 0);
    const nfo = async () => {
      const own = packed ? undefined : nfos.get(stemOf(path.basename(file)));
      // Of several movies in one folder nobody knows which one it means; the episodes of a folder are of one show
      const usable = own
        ? [own]
        : alone || parsed.kind.value === "episode"
          ? loose.filter((n) => mayMean(n, parsed, results.get(key)!, alone))
          : [];
      if (usable.length > MAX_NFOS) return undefined;
      const found = new Set((await Promise.all(usable.map((n) => idIn(path.join(dir, n))))).filter((id) => id !== undefined));
      return found.size === 1 ? { imdb: [...found][0]!, named: own !== undefined } : undefined;
    };
    const fingerprint = async () => {
      if (!source || packed || refused || lookups >= MAX_LOOKUPS || signal.aborted) return undefined;
      if (++lookups === MAX_LOOKUPS)
        deps.log.info({ jobId: job.id, files: lookups }, "No more files of this job are looked up at OpenSubtitles");
      const hash = await movieHash(file).catch(() => undefined);
      if (!hash) return undefined;
      return source.identify(hash).catch((err) => {
        // Limit, key or service: the next file would hear the same
        if (!refused) deps.log.error({ err, jobId: job.id }, "OpenSubtitles did not say what a file is");
        refused = true;
        return undefined;
      });
    };
    const match = await askEvidence(
      parsed,
      results.get(key)!,
      { nfo, innerTitle: async () => (await deps.probe?.(file))?.tags?.title, fingerprint, alone },
      provider,
      {
        language: job.config.language ?? settings.language,
        order: job.config.order,
        auto,
        onError: (err, title) => deps.log.error({ err, jobId: job.id, title }, "What else speaks of a file could not be asked"),
      },
    );
    results.set(key, match);
  });
}
