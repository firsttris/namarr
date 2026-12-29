import type { Range } from "@namarr/core/convert/options";
import { formatBytes } from "~/lib/transfer";

/** From what was tried on a few seconds: rounded, so that it does not look more exact than it is. */

const unitOf = (text: string) => text.slice(text.lastIndexOf(" ") + 1);

/** Two significant figures, in the unit the number reads best in. */
export function roughBytes(bytes: number, locale: string): string {
  const step = 1024 ** Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024));
  const value = bytes / step;
  const digits = 10 ** (Math.floor(Math.log10(value || 1)) - 1);
  return formatBytes(Math.round(value / digits) * digits * step, locale).replace(/[.,]0(?= )/, "");
}

export function sizeRange({ low, high }: Range, locale: string): string {
  const [from, to] = [roughBytes(low, locale), roughBytes(high, locale)];
  if (from === to) return from;
  return unitOf(from) === unitOf(to) ? `${from.slice(0, from.lastIndexOf(" "))}–${to}` : `${from}–${to}`;
}

export type Rough = { unit: "min" | "h"; value: number };

export function rough(seconds: number): Rough {
  const minutes = seconds / 60;
  if (minutes < 10) return { unit: "min", value: Math.max(1, Math.round(minutes)) };
  if (minutes < 90) return { unit: "min", value: Math.round(minutes / 5) * 5 };
  const hours = seconds / 3600;
  return { unit: "h", value: hours < 5 ? Math.round(hours * 2) / 2 : Math.round(hours) };
}

export const timeRange = ({ low, high }: Range): [Rough, Rough] => [rough(low), rough(high)];

/** 75 → "1:15", 3675 → "1:01:15". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const min = Math.floor(s / 60) % 60;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(min)}:${two(s % 60)}` : `${min}:${two(s % 60)}`;
}
