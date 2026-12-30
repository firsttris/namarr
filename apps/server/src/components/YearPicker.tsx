/**
 * Release years: twelve single years at a time, back and forth with the arrows. A second click makes a period. Knows
 * nothing of the page it is on.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Button, cx } from "~/components/ui";
import * as m from "~/paraglide/messages";

export function YearPicker({
  years,
  value,
  onChange,
  field,
}: {
  years: Set<number>;
  value: [number, number] | undefined;
  onChange: (years: [number, number] | undefined) => void;
  /** Stands among selects and looks like one: the text at the left, their arrow at the right. */
  field?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const oldest = Math.min(...years);
  const newest = Math.max(...years);
  const [from, setFrom] = useState<number>();
  const start = from ?? (years.size ? newest - 11 : new Date().getFullYear() - 11);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  // A second year makes a period of the one chosen; the next click starts anew
  const click = (year: number) => {
    if (!value || value[0] !== value[1]) onChange([year, year]);
    else if (year === value[0]) onChange(undefined);
    else onChange([Math.min(year, value[0]), Math.max(year, value[0])]);
  };
  const clear = () => {
    onChange(undefined);
    setOpen(false);
    button.current?.focus();
  };
  const inside = (y: number) => Boolean(value && y >= value[0] && y <= value[1]);
  const label = !value ? m.clean_yearAny() : value[0] === value[1] ? String(value[0]) : m.clean_yearSpan({ from: value[0], to: value[1] });
  const arrow = "size-11 cursor-pointer rounded-lg border-0 bg-transparent text-lg text-ink disabled:cursor-default disabled:opacity-40";
  return (
    <div ref={box} className="relative max-sm:static">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cx(
          "h-11 cursor-pointer rounded-lg border bg-field px-3 text-[13px]",
          field && "bg-[image:var(--select-arrow)] bg-[length:0.75rem] bg-[position:right_0.7rem_center] bg-no-repeat pr-8 text-left",
          value ? "border-accent text-accent" : "border-line-3 text-ink",
        )}
      >
        {label}
        {!field && <span aria-hidden="true"> ▾</span>}
      </button>
      {open && (
        <div
          id={id}
          role="group"
          aria-label={m.clean_year()}
          className="absolute top-12 right-0 z-20 w-[276px] max-w-[calc(100vw-32px)] rounded-xl border border-btn-line bg-panel-2 p-2.5 shadow-md max-sm:top-full max-sm:right-auto max-sm:left-0"
        >
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label={m.clean_yearsEarlier()}
              disabled={!(start > oldest)}
              onClick={() => setFrom(start - 12)}
              className={arrow}
            >
              ‹
            </button>
            <span aria-live="polite" className="text-sm font-semibold text-strong">
              {start} – {start + 11}
            </span>
            <button
              type="button"
              aria-label={m.clean_yearsLater()}
              disabled={!(start + 11 < newest)}
              onClick={() => setFrom(start + 12)}
              className={arrow}
            >
              ›
            </button>
          </div>
          <div className="my-1.5 grid grid-cols-4 gap-1">
            {Array.from({ length: 12 }, (_, i) => start + i).map((y) => (
              <button
                key={y}
                type="button"
                aria-pressed={inside(y)}
                disabled={!years.has(y)}
                onClick={() => click(y)}
                className={cx(
                  "min-h-11 cursor-pointer rounded-lg border p-0 text-sm disabled:cursor-default disabled:opacity-40",
                  inside(y) ? "border-accent bg-accent/10 text-accent" : "border-transparent bg-chip text-ink",
                )}
              >
                {y}
              </button>
            ))}
          </div>
          <p className="m-0 px-1 pb-2 text-[13px] text-muted">{m.clean_yearHint()}</p>
          <Button className="h-11 w-full" onClick={clear}>
            {m.clean_yearAny()}
          </Button>
        </div>
      )}
    </div>
  );
}
