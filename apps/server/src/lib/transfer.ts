/** A running copy as the UI sees it, from the `job.bytes` events of one execution. */
export type Transfer = {
  file: string;
  done: number;
  total: number;
  /** When the last event arrived (ms). */
  at: number;
  /** The first event of this execution: the rate counts from here. */
  start: { done: number; at: number };
};

/** Takes the next `job.bytes` event; fewer bytes than before means a new execution of the job. */
export function nextTransfer(previous: Transfer | undefined, e: { file: string; done: number; total: number }, at: number): Transfer {
  const continues = previous && e.done >= previous.done && e.total === previous.total;
  return { file: e.file, done: e.done, total: e.total, at, start: continues ? previous.start : { done: e.done, at } };
}

/** Share done, bytes per second since the start, seconds left. Rate and time need a second of data. */
export function transferStats(t: Transfer): { fraction: number; rate: number | null; secondsLeft: number | null } {
  const fraction = t.total > 0 ? Math.min(1, t.done / t.total) : 0;
  const seconds = (t.at - t.start.at) / 1000;
  const moved = t.done - t.start.done;
  if (seconds < 1 || moved <= 0) return { fraction, rate: null, secondsLeft: null };
  const rate = moved / seconds;
  return { fraction, rate, secondsLeft: Math.ceil((t.total - t.done) / rate) };
}

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** 18006447304 → "16,8 GB" (binary steps, as file managers on Linux show sizes). */
export function formatBytes(bytes: number, locale = "de-DE"): string {
  const step = Math.min(UNITS.length - 1, bytes > 0 ? Math.floor(Math.log(bytes) / Math.log(1024)) : 0);
  const value = bytes / 1024 ** step;
  const digits = step === 0 || value >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)} ${UNITS[step]}`;
}
