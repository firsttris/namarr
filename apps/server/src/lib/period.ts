/**
 * The period of the history, as the address holds it: a preset that moves with the days, or days of the calendar.
 * Days are the browser's own, so only the browser turns them into instants.
 */
import { type Search, searchEnum, searchNumber } from "./search";

export const RANGES = ["today", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];
export type Period = { range?: Range; from?: string; to?: string; hour?: number };

const range = searchEnum(RANGES);
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The date of a day of this browser ("2026-12-28"). */
export const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Midnight of that day, or `hour`, `add` days later. A time the clock skips moves forward. */
export function dateOf(day: string, add = 0, hour = 0): Date {
  const [, y, m, d] = DAY.exec(day)!;
  return new Date(Number(y), Number(m) - 1, Number(d) + add, hour);
}

export const addDays = (day: string, add: number) => dayOf(dateOf(day, add, 12));

const searchDay = (v: unknown): string | undefined => (typeof v === "string" && DAY.test(v) && dayOf(dateOf(v)) === v ? v : undefined);

export function periodSearch(s: Search): Period {
  const from = searchDay(s.from);
  // Every key every time: the router keeps the address's own value of a key that is left out
  if (!from) return { range: range(s.range), from: undefined, to: undefined, hour: undefined };
  const to = searchDay(s.to);
  const hour = searchNumber(s.hour);
  const full = hour && Number.isInteger(hour) && hour > 0 && hour < 24 ? hour : undefined;
  return { range: undefined, from, to: to && to >= from ? to : undefined, hour: full };
}

export const hasPeriod = (p: Period) => Boolean(p.range || p.from);

/** From the first instant of the period to before the first after it. */
export function periodBounds(p: Period, now = new Date()): { from?: string; to?: string } {
  if (p.range) {
    const back = { today: 0, "7d": 6, "30d": 29 }[p.range];
    return { from: dateOf(dayOf(now), -back).toISOString() };
  }
  if (!p.from) return {};
  return { from: dateOf(p.from, 0, p.hour).toISOString(), to: p.to ? dateOf(p.to, 1).toISOString() : undefined };
}

/**
 * A click on a day: the first means "since then", the second "until then", the same day twice only that day; a day
 * before the start begins anew, and so does one after a whole period.
 */
export function pickDay(p: Period, day: string): Period {
  if (p.from && !p.to && day >= p.from) return { from: p.from, to: day, hour: p.hour };
  return { from: day };
}
