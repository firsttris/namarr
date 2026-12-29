import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { currentLang, localeOf } from "~/lib/i18n";
import { addDays, dateOf, dayOf, hasPeriod, type Period, pickDay, RANGES } from "~/lib/period";
import * as m from "~/paraglide/messages";
import { Button, buttonClass, cx, Select } from "./ui";

const RANGE_NAMES = { today: m.period_today, "7d": m.period_7d, "30d": m.period_30d };

/** "28.12." in German, "12/28" in English; with the year when it is not this one. */
function shortDay(day: string): string {
  const year = dateOf(day).getFullYear() !== new Date().getFullYear();
  return new Intl.DateTimeFormat(localeOf(), { day: "2-digit", month: "2-digit", year: year ? "numeric" : undefined }).format(dateOf(day));
}

/** The choice in words, as the button and the questions say it. */
export function periodName(p: Period): string {
  if (p.range) return RANGE_NAMES[p.range]();
  if (!p.from) return m.period_all();
  const hour = p.hour ? String(p.hour).padStart(2, "0") : undefined;
  const from = shortDay(p.from);
  if (!p.to) return hour ? m.period_sinceHour({ day: from, hour }) : m.period_since({ day: from });
  if (p.to === p.from) return hour ? m.period_fromHour({ day: from, hour }) : from;
  return `${hour ? m.period_atHour({ day: from, hour }) : from} – ${shortDay(p.to)}`;
}

/** A month as weeks of seven; the days of other months are holes. */
function weeksOf(month: string, firstDay: number): (string | null)[][] {
  const first = dateOf(month);
  const lead = (first.getDay() - firstDay + 7) % 7;
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length }, (_, i) => addDays(month, i))];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
const shiftMonth = (month: string, by: number) => {
  const d = dateOf(month);
  return dayOf(new Date(d.getFullYear(), d.getMonth() + by, 1));
};

/** The button with the chosen period, and the panel to choose it: presets and a calendar. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = (back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only notices the focus leaving its button and panel
    <div
      ref={root}
      className="relative"
      // Left with the keyboard: it would hide what has the focus, which stays where it went
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={buttonClass({ variant: hasPeriod(value) ? "marked" : "ghost" })}
        onClick={() => setOpen(!open)}
      >
        {periodName(value)} <span aria-hidden="true">▾</span>
      </button>
      {open && <Panel id={panelId} value={value} onChange={onChange} onClose={() => close(true)} />}
    </div>
  );
}

function Panel({ id, value, onChange, onClose }: { id: string; value: Period; onChange: (p: Period) => void; onClose: () => void }) {
  const today = dayOf(new Date());
  const firstDay = currentLang() === "de" ? 1 : 0;
  const [focus, setFocus] = useState(value.from && value.from <= today ? value.from : today);
  const [month, setMonth] = useState(monthOf(focus));
  const panel = useRef<HTMLDivElement>(null);
  const hourId = useId();
  /** The keys moved on: the focus follows after the new days are there. */
  const follow = useRef(true);
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    panel.current?.querySelector<HTMLElement>(`[data-day="${focus}"]`)?.focus();
  });
  const show = (by: number) => {
    const next = shiftMonth(month, by);
    if (next > monthOf(today)) return;
    setMonth(next);
    setFocus(monthOf(today) === next ? today : next);
  };
  const move = (to: string) => {
    const day = to > today ? today : to;
    follow.current = true;
    setFocus(day);
    setMonth(monthOf(day));
  };
  const keys = (e: KeyboardEvent<HTMLButtonElement>, day: string) => {
    const inWeek = (dateOf(day).getDay() - firstDay + 7) % 7;
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -inWeek,
      End: 6 - inWeek,
    };
    const step = steps[e.key];
    const page = e.key === "PageUp" ? -1 : e.key === "PageDown" ? 1 : 0;
    if (step === undefined && !page) return;
    e.preventDefault();
    move(page ? shiftMonth(monthOf(day), page) : addDays(day, step!));
  };
  const locale = localeOf();
  const title = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(dateOf(month));
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const weekday = (width: "short" | "long", i: number) =>
    // 4.1.2026 is a Sunday
    new Intl.DateTimeFormat(locale, { weekday: width }).format(new Date(2026, 0, 4 + ((i + firstDay) % 7)));
  const end = value.to ?? (value.from ? today : undefined);
  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-label={m.period_label()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        onClose();
      }}
      className="absolute top-[calc(100%+8px)] left-0 z-30 flex w-[340px] flex-col gap-3 rounded-xl border border-btn-line bg-panel p-4 shadow-lg phone:fixed phone:inset-x-2 phone:top-auto phone:bottom-[calc(72px+env(safe-area-inset-bottom))] phone:max-h-[calc(100dvh-88px-env(safe-area-inset-bottom))] phone:w-auto phone:overflow-y-auto phone:p-3"
    >
      <div className="flex flex-wrap gap-2">
        {[undefined, ...RANGES].map((r) => {
          const on = !value.from && value.range === r;
          return (
            <Button
              key={r ?? "all"}
              size="sm"
              variant={on ? "marked" : "ghost"}
              aria-pressed={on}
              onClick={() => onChange(r ? { range: r } : {})}
            >
              {r ? RANGE_NAMES[r]() : m.period_all()}
            </Button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" aria-label={m.period_prevMonth()} onClick={() => show(-1)} className="min-w-11">
          ‹
        </Button>
        <span className="text-sm font-semibold" aria-live="polite">
          {title}
        </span>
        <Button
          size="sm"
          aria-label={m.period_nextMonth()}
          onClick={() => show(1)} // Not `disabled`: it keeps the focus it has, and the panel its keys
          aria-disabled={month >= monthOf(today)}
          className="min-w-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          ›
        </Button>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the date picker grid pattern, arrow keys move in it */}
      <table role="grid" aria-label={title} className="w-full table-fixed border-collapse">
        <thead>
          <tr>
            {Array.from({ length: 7 }, (_, i) => (
              <th key={i} scope="col" abbr={weekday("long", i)} className="pb-1 text-xs font-medium text-dim">
                {weekday("short", i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeksOf(month, firstDay).map((week, w) => (
            <tr key={w}>
              {week.map((day, i) => {
                if (!day) return <td key={i} />;
                const later = day > today;
                const edge = day === value.from || day === value.to;
                const inside = Boolean(value.from && end && day > value.from && day <= end && !edge);
                return (
                  // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a cell of that grid
                  <td key={day} role="gridcell" aria-selected={edge || inside} className="p-0 text-center">
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focus ? 0 : -1}
                      disabled={later}
                      aria-label={full.format(dateOf(day))}
                      aria-pressed={edge || inside}
                      aria-current={day === today ? "date" : undefined}
                      onKeyDown={(e) => keys(e, day)}
                      onClick={() => {
                        setFocus(day);
                        onChange(pickDay(value, day));
                      }}
                      className={cx(
                        "h-9 w-full cursor-pointer border-0 font-mono text-[13px] disabled:cursor-default disabled:text-faint pointer-coarse:h-11",
                        edge
                          ? "rounded-lg bg-accent-fill font-semibold text-accent-ink"
                          : inside
                            ? "bg-accent/15 text-accent"
                            : "rounded-lg bg-transparent text-ink enabled:hover:bg-hover",
                      )}
                    >
                      {dateOf(day).getDate()}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 text-xs text-dim">{m.period_hint()}</p>
      {value.from && (
        <label htmlFor={hourId} className="flex items-center justify-between gap-3 text-[13px] text-muted">
          {m.period_firstDayFrom()}
          <Select id={hourId} value={value.hour ?? 0} onChange={(e) => onChange({ ...value, hour: Number(e.target.value) || undefined })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </Select>
        </label>
      )}
      <Button variant="accent" onClick={onClose}>
        {m.period_done()}
      </Button>
    </div>
  );
}
