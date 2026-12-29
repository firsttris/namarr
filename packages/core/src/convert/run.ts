import { execFile, spawn } from "node:child_process";
import { msg } from "../i18n.ts";

/** ffmpeg gives way to everything else on the machine. */
const NICENESS = "10";
/** A drive that hangs: ffmpeg that says nothing for this long is stopped. */
const STALL_MS = 10 * 60_000;

export class ConvertError extends Error {
  override name = "ConvertError";
}

let niceFound: Promise<boolean> | undefined;
const hasNice = () => {
  niceFound ??= new Promise<boolean>((resolve) => execFile("nice", [], { timeout: 10_000 }, (err) => resolve(!err)));
  return niceFound;
};

export type RunOptions = {
  ffmpeg: string;
  signal?: AbortSignal;
  stallMs?: number;
  /** Seconds of output written so far. */
  onTime?: (seconds: number) => void;
  /** Stops and continues ffmpeg where it is, without losing what was done. */
  pause?: Pause;
  /** Anything it complains about is a failure: ffmpeg decodes past damaged pictures and still ends well. */
  strict?: boolean;
};

/** Says whether ffmpeg is to wait, and tells when that changes. */
export class Pause {
  private held = false;
  private readonly listeners = new Set<(held: boolean) => void>();

  get paused(): boolean {
    return this.held;
  }

  set(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    for (const listener of this.listeners) listener(held);
  }

  watch(listener: (held: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * One run of ffmpeg, with low priority. It gets a process group of its own, so that cancelling also ends whatever it
 * started. Arguments are handed over as they are, never through a shell.
 */
export async function runFfmpeg(args: string[], { ffmpeg, signal, stallMs = STALL_MS, onTime, pause, strict }: RunOptions): Promise<void> {
  const nice = await hasNice();
  signal?.throwIfAborted();
  const all = ["-nostdin", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(nice ? "nice" : ffmpeg, nice ? ["-n", NICENESS, ffmpeg, ...all] : all, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
      // SVT-AV1 writes its settings to stderr otherwise
      env: { ...process.env, SVT_LOG: "1" },
    });
    let errors = "";
    let failed: Error | undefined;
    const stop = (why: Error) => {
      failed ??= why;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const stalled = () => stop(new ConvertError(msg("sample_error_stalled")));
    let timer = setTimeout(stalled, stallMs);
    const alive = () => {
      clearTimeout(timer);
      // Waiting on purpose is no stall
      if (!pause?.paused) timer = setTimeout(stalled, stallMs);
    };
    const hold = (held: boolean) => {
      // Windows knows no such signals: there it runs on
      try {
        process.kill(-child.pid!, held ? "SIGSTOP" : "SIGCONT");
      } catch {
        // gone already
      }
      alive();
    };
    const unwatch = pause?.watch(hold);
    if (pause?.paused) hold(true);
    const abort = () => stop(signal!.reason as Error);
    signal?.addEventListener("abort", abort, { once: true });
    let line = "";
    child.stdout.on("data", (chunk: Buffer) => {
      alive();
      const lines = (line + chunk.toString()).split("\n");
      line = lines.pop()!;
      for (const found of lines) {
        const time = /^out_time_us=(\d+)/.exec(found);
        if (time) onTime?.(Number(time[1]) / 1e6);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      alive();
      errors = (errors + chunk.toString()).slice(-2000);
    });
    const done = (code: number | null, error?: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      unwatch?.();
      if (failed) return reject(failed);
      // `nice` answers 127 where the program it should start is not there
      if (error?.code === "ENOENT" || (nice && code === 127)) return reject(new ConvertError(msg("sample_error_noFfmpeg")));
      if (error || code !== 0 || (strict && errors.trim())) {
        const why = error?.message ?? errors.trim().split("\n").slice(-3).join(" · ");
        return reject(new ConvertError(msg("sample_error_ffmpeg", { why })));
      }
      resolve();
    };
    child.once("error", (e) => done(null, e));
    child.once("close", (code) => done(code));
  });
}
