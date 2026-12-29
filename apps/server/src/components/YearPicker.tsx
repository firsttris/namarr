import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, cx } from "~/components/ui";
import { pickYear, type Years } from "~/lib/library-list";
import * as m from "~/paraglide/messages";

const PAGE = 12;

/**
 * Twelve single years at a time, back and forth with the arrows. One click takes a year, a second one makes it a period.
 */
export function YearPicker({ years, value, onChange }: { years: Set<number>; value: Years; onChange: (value: Years) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const oldest = Math.min(...years);
  const newest = Math.max(...years);
  const latest = years.size ? newest - PAGE + 1 : new Date().getFullYear() - PAGE + 1;
  // The page with the chosen year, or the newest one
  const start = from ?? (value.year !== undefined && value.year < latest ? value.year : latest);
  const end = value.until ?? value.year;
  const label =
    value.year === undefined
      ? m.clean_yearAny()
      : end === value.year
        ? String(value.year)
        : m.library_yearSpan({ from: String(value.year), to: String(end) });

  // Under the button, but never past the right edge of the window
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !popup.current || !box.current) return;
    const past = box.current.getBoundingClientRect().left + popup.current.offsetWidth - (document.documentElement.clientWidth - 16);
    popup.current.style.left = `${Math.min(0, -past)}px`;
    // Also not under the tab bar of phones
    popup.current.scrollIntoView({ block: "nearest" });
  }, [open]);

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

  const arrow = "size-11 cursor-pointer rounded-lg border-0 bg-transparent text-lg text-ink disabled:cursor-default disabled:opacity-40";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only notes that the focus left, its buttons are the controls
    <div
      ref={box}
      className="relative"
      // Left with the keyboard
      onBlur={(e) => {
        if (e.relatedTarget && !box.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setFrom(undefined);
          setOpen(!open);
        }}
        className={cx(
          "h-11 min-w-36 cursor-pointer rounded-lg border bg-field px-3 text-[13px]",
          value.year === undefined ? "border-line-3 text-ink" : "border-accent text-accent",
        )}
      >
        {label} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          ref={popup}
          id={id}
          role="group"
          aria-label={m.clean_year()}
          className="absolute top-12 left-0 z-20 scroll-mb-24 w-[276px] max-w-[calc(100vw-32px)] rounded-xl border border-btn-line bg-panel-2 p-2.5 shadow-md"
        >
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label={m.clean_yearsEarlier()}
              disabled={!(start > oldest)}
              onClick={() => setFrom(start - PAGE)}
              className={arrow}
            >
              ‹
            </button>
            <span aria-live="polite" className="text-sm font-semibold text-strong">
              {start} – {start + PAGE - 1}
            </span>
            <button
              type="button"
              aria-label={m.clean_yearsLater()}
              disabled={!(start + PAGE - 1 < newest)}
              onClick={() => setFrom(start + PAGE)}
              className={arrow}
            >
              ›
            </button>
          </div>
          <div className="my-1.5 grid grid-cols-4 gap-1">
            {Array.from({ length: PAGE }, (_, i) => start + i).map((y) => {
              const chosen = value.year !== undefined && y >= value.year && y <= end!;
              return (
                <button
                  key={y}
                  type="button"
                  aria-pressed={chosen}
                  // The end of a period stays clickable, or one year of it could not be taken back
                  disabled={!years.has(y) && !chosen}
                  onClick={() => {
                    setFrom(start);
                    onChange(pickYear(value, y));
                  }}
                  className={cx(
                    "min-h-11 cursor-pointer rounded-lg border p-0 text-sm disabled:cursor-default disabled:opacity-40",
                    chosen ? "border-accent bg-accent/10 text-accent" : "border-transparent bg-chip text-ink",
                  )}
                >
                  {y}
                </button>
              );
            })}
          </div>
          <p className="m-0 px-1 pb-2 text-[13px] text-muted">{m.library_yearHint()}</p>
          <Button
            className="h-11 w-full"
            onClick={() => {
              onChange({});
              setOpen(false);
              button.current?.focus();
            }}
          >
            {m.clean_yearAny()}
          </Button>
        </div>
      )}
    </div>
  );
}
