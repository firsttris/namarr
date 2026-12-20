import type { NamarrEvent } from "./events.server.ts";

/** How often a running copy reports its bytes: often enough for a smooth bar, rare enough for SSE. */
export const BYTES_INTERVAL_MS = 500;

/**
 * Byte progress of a job that moves or copies files, for the UI (`job.bytes`). `done` and
 * `total` count the whole job; `file` is the file being written. Reports at most every
 * {@link BYTES_INTERVAL_MS}, but always when forced (a file starts or is finished).
 */
export function byteReporter(
  emit: (event: NamarrEvent) => void,
  jobId: number,
  total: number,
  now: () => number = Date.now,
): (file: string, done: number, force?: boolean) => void {
  let last = Number.NEGATIVE_INFINITY;
  return (file, done, force = false) => {
    const t = now();
    if (!force && t - last < BYTES_INTERVAL_MS) return;
    last = t;
    emit({ type: "job.bytes", jobId, file, done: Math.min(done, total), total });
  };
}
