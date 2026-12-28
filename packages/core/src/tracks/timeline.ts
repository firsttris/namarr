import { execFile } from "node:child_process";
import * as path from "node:path";

/**
 * A file's clock need not start at zero (a recording cut out, `mkvmerge --sync`). Players and ffmpeg's `-ss` count from
 * the start of the file, chapters count as the blocks do.
 */

/** `start`: what the clock says at the beginning; `length`: how long it plays, undefined where the file says nothing. */
export type Timeline = { start: number; length?: number };

/** Below this it is the priming of a codec, not a clock of its own. */
const SAME = 0.5;

/** Where the last packet ends, on the file's clock. */
function lastEnd(file: string, ffprobe: string, signal?: AbortSignal): Promise<number | undefined> {
  const args = [
    ...["-v", "error", "-read_intervals", "99999999%", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0"],
    ...["-protocol_whitelist", "file", "-f", "matroska", "-i", `file:${path.resolve(file)}`],
  ];
  return new Promise((resolve) => {
    execFile(ffprobe, args, { timeout: 120_000, maxBuffer: 64 * 1024 * 1024, signal }, (err, stdout) => {
      let end: number | undefined;
      if (!err)
        for (const line of stdout.split("\n")) {
          const [at, long] = line.split(",");
          const until = Number.parseFloat(at!) + (Number.parseFloat(long ?? "") || 0);
          if (until > (end ?? 0)) end = until;
        }
      resolve(end);
    });
  });
}

export async function timeline(
  file: string,
  stated: { start_time?: string; duration?: string },
  ffprobe = "ffprobe",
  signal?: AbortSignal,
): Promise<Timeline> {
  const duration = Number(stated.duration) > 0 ? Number(stated.duration) : undefined;
  const start = Number(stated.start_time) || 0;
  if (Math.abs(start) < SAME || !duration) return { start: 0, length: duration };
  // ffmpeg writes the end as the duration, mkvmerge the running time: the last packet tells which
  const end = await lastEnd(file, ffprobe, signal);
  return { start, length: end === undefined ? undefined : end - start };
}
