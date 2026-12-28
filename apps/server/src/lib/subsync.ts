import * as m from "~/paraglide/messages";

const seconds = (ms: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(Math.abs(ms) / 1000);

/** `2.4 s later`; a file with another frame rate says so as well. */
export function shiftText({ offsetMs, scale }: { offsetMs: number; scale: number }, locale: string): string {
  const moved = offsetMs > 0 ? m.subsync_later({ s: seconds(offsetMs, locale) }) : m.subsync_earlier({ s: seconds(offsetMs, locale) });
  if (scale === 1) return moved;
  // A stretched file moves by more and more: the number only holds where it begins
  return Math.abs(offsetMs) < 50 ? m.subsync_stretched() : `${m.subsync_stretched()}, ${m.subsync_atStart({ shift: moved })}`;
}

/** What the check says about a file, in one sentence. */
export function verdictText(row: { verdict?: string; offsetMs: number; scale: number; changeAtMs?: number }, locale: string): string {
  switch (row.verdict) {
    case "fits":
      return m.subsync_fits();
    case "offset":
      return row.offsetMs > 0
        ? m.subsync_early({ s: seconds(row.offsetMs, locale) })
        : m.subsync_late({ s: seconds(row.offsetMs, locale) });
    case "drift":
      return m.subsync_drift();
    case "varies":
      return m.subsync_varies({ time: clockOf(row.changeAtMs ?? 0) });
    case "different":
      return m.subsync_different();
    default:
      return m.subsync_unknown();
  }
}

/** 3 675 000 ms → "1:01:15". */
export function clockOf(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** New time of a line, never before the start. */
export const moved = (ms: number, offsetMs: number, scale: number) => Math.max(0, Math.round(ms * scale + offsetMs));
