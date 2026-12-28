import { type Parsed, parse, parseTrack, type Quality, qualityOf, type ScannedFile } from "@namarr/core";

import { findDoneItemByTarget, type JobItem } from "@namarr/db";
import type { JobServiceDeps } from "./job-common.server.ts";

// What namarr reads from the files themselves (ffprobe) for a job.

/** What was read from a file stays known: another look at it costs nothing. */
export function probeOnce(probe: JobServiceDeps["probe"]): JobServiceDeps["probe"] {
  const read = new Map<string, ReturnType<NonNullable<typeof probe>>>();
  return (
    probe &&
    ((file) => {
      const known = read.get(file) ?? probe(file);
      read.set(file, known);
      return known;
    })
  );
}

/**
 * Names without resolution or codec ("Severance/Staffel 2/06.mkv"): read them from the
 * container with ffprobe, if installed (it is in the Docker image). Four at a time.
 */
export async function probeMissing(
  deps: JobServiceDeps,
  files: ScannedFile[],
  parsed: Parsed[],
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
) {
  if (!deps.probe) return;
  const todo = files.map((f, i) => ({ f, p: parsed[i]! })).filter(({ p }) => !p.release.resolution || !p.release.videoCodec);
  if (!todo.length) return;
  const already = files.length - todo.length;
  options.onProgress?.(already, files.length);
  for (let i = 0; i < todo.length; i += 4) {
    if (options.signal?.aborted) break;
    // Without ffprobe `probe` answers at once (see `prober`): an unreadable first file no longer
    // stops the rest.
    const batch = todo.slice(i, i + 4);
    const infos = await Promise.all(batch.map(({ f }) => deps.probe?.(f.path)));
    infos.forEach((info, k) => {
      const { p } = batch[k]!;
      // Read once is enough, also when it could not be read or does not say how long it runs
      p.duration = info?.duration ?? 0;
      if (!info) return;
      p.release.resolution ??= info.resolution;
      p.release.videoCodec ??= info.videoCodec;
    });
    options.onProgress?.(already + i + batch.length, files.length);
  }
}

/**
 * Tags and lengths of music files: they decide which album a file is on. Without ffprobe the
 * names have to do (and the match never runs by itself, see the matcher). Four at a time.
 */
export async function probeMusic(
  deps: JobServiceDeps,
  files: ScannedFile[],
  parsed: Parsed[],
  loose: Set<string>,
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
) {
  if (!deps.probe || !files.length) return;
  options.onProgress?.(0, files.length);
  for (let i = 0; i < files.length; i += 4) {
    if (options.signal?.aborted) break;
    const batch = files.slice(i, i + 4);
    const infos = await Promise.all(batch.map((f) => deps.probe?.(f.path)));
    infos.forEach((info, k) => {
      const f = batch[k]!;
      if (info) parsed[i + k] = parseTrack(f.path, { probe: info, loose: loose.has(f.path) });
    });
    options.onProgress?.(i + batch.length, files.length);
  }
}

/**
 * What keep-better knows about a file: the parsed name (for the existing file the name it
 * had before namarr renamed it, since the new name rarely says "BluRay") plus ffprobe.
 */
export async function qualityOfFile(deps: JobServiceDeps, file: string, incoming?: JobItem): Promise<Quality> {
  const release = incoming
    ? (incoming.parsedJson?.release ?? parse(file).release)
    : (findDoneItemByTarget(deps.db, file)?.parsedJson?.release ?? parse(file).release);
  return qualityOf(release, await deps.probe?.(file));
}
