/** The window of the nightly file check, in the time of whoever computes it (the server). */
export type Window = { from: string; to: string };

const minutesOf = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h! * 60 + m!;
};

/** How long the window is, in seconds; the same start and end is the whole day. */
export const windowSeconds = ({ from, to }: Window): number => ((minutesOf(to) - minutesOf(from) + 1440) % 1440 || 1440) * 60;

/** `time` of the day `days` after `day`, by the clock: a day of the change to summer time is an hour shorter. */
const clockAt = (day: Date, days: number, time: string) => {
  const at = new Date(day);
  at.setDate(at.getDate() + days);
  at.setHours(0, minutesOf(time), 0, 0);
  return at;
};

/** The window that began last, and whether it is still open. */
export function windowAt(now: Date, { from, to }: Window): { start: Date; open: boolean } {
  const day = clockAt(now, 0, from) > now ? -1 : 0;
  const start = clockAt(now, day, from);
  // The same start and end, or an end before it, is on the next day
  const end = clockAt(now, day + (minutesOf(to) > minutesOf(from) ? 0 : 1), to);
  return { start, open: now < end };
}

/**
 * What a round means: bytes per night, and how many days one round really takes when the window is too short for
 * that at `rate` bytes a second (unset: nobody knows yet).
 */
export function roundPlan(totalBytes: number, days: number, window: Window, rate?: number) {
  const perNight = Math.ceil(totalBytes / days);
  const capacity = rate ? rate * windowSeconds(window) : undefined;
  return {
    perNight,
    seconds: rate ? perNight / rate : undefined,
    realDays: capacity !== undefined && capacity < perNight ? Math.ceil(totalBytes / capacity) : undefined,
  };
}
