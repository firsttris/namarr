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
  type Parsed,
  packedIn,
  splitExtension,
  VIDEO_EXTENSIONS,
} from "@namarr/core";
import { getSettings, type Job } from "@namarr/db";
import { movieHash } from "@namarr/providers";
import type { JobServiceDeps } from "./job-common.server.ts";

// What speaks of a video besides its name: the NFO next to it, the title inside it, its checksum at OpenSubtitles.

/** Files looked at together, like for ffprobe. */
const TOGETHER = 4;
/** OpenSubtitles answers one question a second, and someone waits for the preview. */
const MAX_LOOKUPS = 100;
/** An NFO is text; its picture of letters and the links fit in here. */
const NFO_BYTES = 256 * 1024;

type Input = { key: string; parsed: Parsed; file: string };
type Folder = { videos: number; nfos: string[] };

const extensionOf = (name: string) => path.extname(name).slice(1).toLowerCase();
const stemOf = (name: string) => splitExtension(name).stem.toLowerCase();

async function readNfo(file: string): Promise<string | undefined> {
  const handle = await fs.open(file, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buffer = Buffer.alloc(NFO_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, NFO_BYTES, 0);
    return imdbOfNfo(buffer.toString("latin1", 0, bytesRead));
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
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
  for (const { file } of inputs) inJob.set(folderOf(file), (inJob.get(folderOf(file)) ?? 0) + 1);
  const folders = new Map<string, Promise<Folder>>();
  const folderAt = (dir: string) => {
    let folder = folders.get(dir);
    if (!folder) {
      folder = fs.readdir(dir, { withFileTypes: true }).then(
        (entries: Dirent[]) => {
          const names = entries.filter((e) => e.isFile()).map((e) => e.name);
          return {
            videos: names.filter((n) => VIDEO_EXTENSIONS.includes(extensionOf(n))).length,
            nfos: names.filter((n) => extensionOf(n) === "nfo"),
          };
        },
        () => ({ videos: 0, nfos: [] }),
      );
      folders.set(dir, folder);
    }
    return folder;
  };

  await mapLimit(open, TOGETHER, async ({ key, parsed, file }) => {
    if (signal.aborted) return;
    const dir = folderOf(file);
    const { videos, nfos } = await folderAt(dir);
    const alone = Math.max(videos, inJob.get(dir)!) === 1;
    const packed = packedIn(file) !== undefined;
    const nfo = async () => {
      const own = packed ? undefined : nfos.find((n) => stemOf(n) === stemOf(path.basename(file)));
      // Of several movies in one folder nobody knows which one it means; the episodes of a folder are of one show
      const usable = own ? [own] : alone || parsed.kind.value === "episode" ? nfos.slice(0, 5) : [];
      const ids = new Set((await Promise.all(usable.map((n) => readNfo(path.join(dir, n))))).filter((id) => id !== undefined));
      return ids.size === 1 ? { imdb: [...ids][0]!, named: own !== undefined } : undefined;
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
        onError: (err, title) => deps.log.error({ err, jobId: job.id, title }, "Metadata source did not answer"),
      },
    );
    results.set(key, match);
  });
}
