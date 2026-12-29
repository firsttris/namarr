/** The one bar of the overview: search and view, filters, state and sorting, and what is filtered for. */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cx, inputClass, Select, segmentClass, segmentGroupClass } from "~/components/ui";
import { YearPicker } from "~/components/YearPicker";
import type { Kind, Years } from "~/lib/library-list";
import * as m from "~/paraglide/messages";

export type ViewMode = "poster" | "compact" | "list";

export type Choice<T extends string> = { id: T; label: string; count?: number; width?: number };

/** A select that has a choice shows it. */
export const chosen = (on: boolean) => (on ? "border-accent text-accent" : "");

function ViewIcon({ mode }: { mode: ViewMode }) {
  const rects: Record<ViewMode, [number, number, number, number][]> = {
    poster: [1.5, 6.25, 11].flatMap((x) => [
      [x, 1.5, 3.5, 5.5],
      [x, 9, 3.5, 5.5],
    ]),
    compact: [1.5, 8.5].flatMap((x) => [
      [x, 2, 6, 5],
      [x, 9, 6, 5],
    ]),
    list: [2.5, 7, 11.5].map((y) => [1.5, y, 13, 2]),
  };
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      {rects[mode].map(([x, y, width, height]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={width} height={height} rx="0.8" />
      ))}
    </svg>
  );
}

function Segments<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className={cx(segmentGroupClass(), "max-w-full flex-wrap")}>
      {choices.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={value === c.id}
          onClick={() => onChange(c.id)}
          className={segmentClass(value === c.id)}
        >
          {c.label}
          {c.count !== undefined && (
            // Room for the largest number it can get, so that none moves the others
            <span
              className="ml-1.5 inline-block text-left font-mono text-[11px] opacity-75"
              style={{ minWidth: `${String(c.width ?? c.count).length}ch` }}
            >
              {c.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export type Chip = { name: string; remove: () => void };

export function LibraryBar<S extends string, O extends string>({
  placeholder,
  query,
  onQuery,
  onQueryLeft,
  view,
  onView,
  kinds,
  kind,
  onKind,
  genres,
  genre,
  onGenre,
  years,
  period,
  onPeriod,
  fileFilters,
  aside,
  states,
  state,
  onState,
  sorts,
  sort,
  onSort,
  chips,
  result,
  onClear,
}: {
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  onQueryLeft: () => void;
  view: ViewMode;
  onView: (view: ViewMode) => void;
  kinds: Choice<Kind>[];
  kind: Kind;
  onKind: (kind: Kind) => void;
  /** Unset: the kind has no genres. */
  genres?: string[];
  genre?: string;
  onGenre?: (genre: string) => void;
  years: Set<number>;
  period: Years;
  onPeriod: (period: Years) => void;
  /** State and format of the files: series of films have neither. */
  fileFilters?: ReactNode;
  aside?: ReactNode;
  states: Choice<S>[];
  state: S;
  onState: (state: S) => void;
  sorts: Choice<O>[];
  sort: O;
  onSort: (sort: O) => void;
  chips: Chip[];
  /** How many are listed, in words. */
  result: string;
  onClear: () => void;
}) {
  const sortId = useId();
  // A removed filter takes its button along: the focus goes to the one that moved up, or to the search
  const searchField = useRef<HTMLInputElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  const removed = useRef<number>(undefined);
  const names = chips.map((c) => c.name).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the chips are others
  useEffect(() => {
    if (removed.current === undefined) return;
    const left = chipRow.current?.querySelectorAll<HTMLButtonElement>("[data-chip]");
    const next = removed.current < 0 ? undefined : left?.[Math.min(removed.current, left.length - 1)];
    (next ?? searchField.current)?.focus();
    removed.current = undefined;
  }, [names]);
  // Left with the keyboard, the year picker closes: a new one is a closed one
  const [left, setLeft] = useState(0);
  const views: Choice<ViewMode>[] = [
    { id: "poster", label: m.library_viewPoster() },
    { id: "compact", label: m.library_viewCompact() },
    { id: "list", label: m.library_viewList() },
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative block min-w-0 flex-1 basis-72">
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted"
          >
            <circle cx="8" cy="8" r="5.5" />
            <path d="M12.2 12.2 16 16" />
          </svg>
          <input
            ref={searchField}
            type="search"
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onBlur={onQueryLeft}
            className={cx(inputClass, "h-12 w-full pl-11 text-base")}
          />
        </label>
        <div role="group" aria-label={m.library_viewMode()} className={segmentGroupClass()}>
          {views.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              onClick={() => onView(v.id)}
              className={cx(segmentClass(view === v.id), "inline-flex items-center gap-1.5")}
            >
              <ViewIcon mode={v.id} />
              {v.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Segments label={m.library_kindLabel()} choices={kinds} value={kind} onChange={onKind} />
        {genres && (
          <Select
            aria-label={m.library_genre()}
            className={cx("w-36 flex-grow sm:flex-grow-0", chosen(Boolean(genre)))}
            value={genre ?? ""}
            onChange={(e) => onGenre?.(e.target.value)}
          >
            <option value="">{m.library_genreAny()}</option>
            {genres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Select>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: only notes that the focus left, its buttons are the controls */}
        <div
          // As wide whatever is chosen; on phones a row of its own, so that the years open right below it
          className="relative w-36 max-sm:w-full [&>div>button]:w-full"
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setLeft(left + 1);
          }}
        >
          <YearPicker
            key={left}
            years={years}
            value={period.year === undefined ? undefined : [period.year, period.until ?? period.year]}
            onChange={(next) => onPeriod({ year: next?.[0], until: next && next[1] !== next[0] ? next[1] : undefined })}
          />
        </div>
        {fileFilters}
        {aside}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Segments label={m.library_status()} choices={states} value={state} onChange={onState} />
        <div className="flex items-center gap-2 text-[13px] text-muted sm:ml-auto">
          <label htmlFor={sortId}>{m.library_sortBy()}</label>
          <Select id={sortId} className="w-56" value={sort} onChange={(e) => onSort(e.target.value as O)}>
            {sorts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {chips.length > 0 && (
        <div ref={chipRow} className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <span role="status" className="mr-1 text-sm font-semibold text-strong">
            {result}
          </span>
          {chips.map((c, i) => (
            <button
              key={c.name}
              type="button"
              aria-label={m.library_chipRemove({ name: c.name })}
              data-chip
              onClick={() => {
                removed.current = i;
                c.remove();
              }}
              className="min-h-9 max-w-full cursor-pointer truncate rounded-full border border-accent bg-accent/10 px-3 text-[13px] text-accent pointer-coarse:min-h-11"
            >
              {c.name} <span aria-hidden="true">✕</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              removed.current = -1;
              onClear();
            }}
            className="min-h-9 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-accent hover:underline pointer-coarse:min-h-11"
          >
            {m.library_chipsClear()}
          </button>
        </div>
      )}
    </>
  );
}
