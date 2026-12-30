/**
 * The head of the overview in one row: the heading, the kinds, search, filters, sorting and view. The filters are in a
 * panel behind one button; below the row only what is filtered for.
 */
import { type CSSProperties, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, cx, inputClass, Select, segmentClass, segmentGroupClass } from "~/components/ui";
import { YearPicker } from "~/components/YearPicker";
import type { Kind, Years } from "~/lib/library-list";
import * as m from "~/paraglide/messages";

export type ViewMode = "poster" | "compact" | "list";

export type Choice<T extends string> = { id: T; label: string; count?: number };

/** What the page puts into the row before the kinds, and below what is filtered for. */
export type LibraryHead = { title: ReactNode; notice: ReactNode };

/** A select that has a choice shows it. */
export const chosen = (on: boolean) => (on ? "border-accent text-accent" : "");

/** A select of the panel with its name above it. */
export function FilterField({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is what is passed in
    <label className={cx("flex min-w-0 flex-col gap-2 [&>select]:h-10 phone:[&>select]:h-11", className)}>
      <span className="text-[13px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function Icon({ size = 17, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="flex-shrink-0"
    >
      {children}
    </svg>
  );
}

const VIEW_ICONS: Record<ViewMode, ReactNode> = {
  poster: (
    <>
      <rect x="4" y="4" width="7" height="16" rx="1.5" />
      <rect x="14" y="4" width="7" height="16" rx="1.5" />
    </>
  ),
  compact: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="14" width="18" height="7" rx="1.5" />
    </>
  ),
  list: <path d="M4 6h16M4 12h16M4 18h16" />,
};

export type Chip = { name: string; count?: number; remove: () => void };

/** How wide the panel is where it hangs below its button. */
const PANEL = 470;

/**
 * Below its button on a wide screen, a sheet from the bottom on a phone. A modal dialog: it lies above everything, the
 * bar at the bottom of a phone too, Escape closes it and the focus goes back to the button.
 */
function FilterPanel({ button, onClose, children }: { button: HTMLButtonElement; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  // Escape first closes the years, where they are open
  const inner = useRef(false);
  useLayoutEffect(() => {
    const move = () => {
      const from = button.getBoundingClientRect();
      const width = Math.min(PANEL, window.innerWidth - 16);
      setPlace({
        "--panel-top": `${Math.round(from.bottom + 8)}px`,
        "--panel-left": `${Math.round(Math.max(8, Math.min(from.right - width, window.innerWidth - width - 8)))}px`,
      } as CSSProperties);
    };
    move();
    dialog.current?.showModal();
    window.addEventListener("resize", move);
    return () => window.removeEventListener("resize", move);
  }, [button]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a dialog, and there is a button
    <dialog
      ref={dialog}
      aria-label={m.library_filterButton()}
      style={place}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape") inner.current = Boolean(dialog.current?.querySelector("[aria-expanded=true]"));
      }}
      onCancel={(e) => {
        if (inner.current) e.preventDefault();
        inner.current = false;
      }}
      onClose={onClose}
      // A click beside it closes it
      onClick={(e) => e.target === dialog.current && dialog.current.close()}
      className="fixed inset-auto top-(--panel-top) left-(--panel-left) m-0 max-h-[calc(100dvh-var(--panel-top)-8px)] w-[470px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-btn-line bg-panel p-0 text-ink backdrop:bg-transparent phone:inset-x-0 phone:top-auto phone:bottom-0 phone:left-0 phone:max-h-[88dvh] phone:w-full phone:max-w-none phone:rounded-b-none phone:backdrop:bg-backdrop"
    >
      {children}
    </dialog>
  );
}

export function LibraryBar<S extends string, O extends string>({
  head,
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
  states,
  state,
  stateCounted = true,
  onState,
  sorts,
  sort,
  onSort,
  chips: others,
  result,
  onClear,
}: {
  head: LibraryHead;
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
  /** State and format of the files, each in a FilterField: series of films have neither. */
  fileFilters?: ReactNode;
  /** The first one lists all; any other that is chosen is a filter. */
  states: Choice<S>[];
  state: S;
  /** Whether the number of the chosen state says something yet. */
  stateCounted?: boolean;
  onState: (state: S) => void;
  sorts: Choice<O>[];
  sort: O;
  onSort: (sort: O) => void;
  /** What is filtered for, besides the state. */
  chips: Chip[];
  /** How many are listed, in words. */
  result: string;
  onClear: () => void;
}) {
  const panelLabel = useId();
  const all = states[0]!.id;
  const current = states.find((s) => s.id === state);
  const chips: Chip[] = [
    ...(state !== all && current
      ? [{ name: current.label, count: stateCounted ? current.count : undefined, remove: () => onState(all) }]
      : []),
    ...others,
  ];
  // A removed filter takes its button along: the focus goes to the one that moved up, or to the search
  const searchField = useRef<HTMLInputElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  const removed = useRef<number>(undefined);
  const names = chips.map((c) => c.name).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the chips are others
  useEffect(() => {
    if (removed.current === undefined) return;
    const left = chipRow.current?.querySelectorAll<HTMLButtonElement>("[data-chip]");
    (left?.[Math.min(removed.current, left.length - 1)] ?? searchField.current)?.focus();
    removed.current = undefined;
  }, [names]);
  const [open, setOpen] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  // Left with the keyboard, the year picker closes: a new one is a closed one
  const [left, setLeft] = useState(0);
  const views: Choice<ViewMode>[] = [
    { id: "poster", label: m.library_viewPoster() },
    { id: "compact", label: m.library_viewCompact() },
    { id: "list", label: m.library_viewList() },
  ];
  const sortSelect = (className: string) => (
    <Select aria-label={m.library_sortBy()} className={className} value={sort} onChange={(e) => onSort(e.target.value as O)}>
      {sorts.map((s) => (
        <option key={s.id} value={s.id}>
          {s.label}
        </option>
      ))}
    </Select>
  );
  return (
    <>
      {/* The widths are those of the page, not of the window: the menu takes its part of that */}
      <div className="@container/bar">
        <div className="flex items-center gap-x-2 @max-[660px]/bar:relative @max-[660px]/bar:flex-wrap @max-[660px]/bar:gap-y-2.5 @min-[1100px]/bar:gap-x-3.5">
          {head.title}
          <div
            role="group"
            aria-label={m.library_kindLabel()}
            className="flex min-w-0 flex-shrink-0 @max-[660px]/bar:order-1 @max-[660px]/bar:basis-full @max-[660px]/bar:flex-shrink @max-[660px]/bar:overflow-x-auto @min-[1100px]/bar:ml-1.5 @min-[1100px]/bar:gap-0.5"
          >
            {kinds.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                title={k.count === undefined ? undefined : `${k.label}: ${k.count}`}
                onClick={() => onKind(k.id)}
                className={cx(
                  "min-h-10 flex-shrink-0 cursor-pointer border-0 bg-transparent px-1.5 text-[13px] whitespace-nowrap pointer-coarse:min-h-11 @min-[940px]/bar:px-2 @min-[940px]/bar:text-sm @min-[1100px]/bar:px-2.5 @min-[1100px]/bar:text-[15px]",
                  kind === k.id
                    ? "font-semibold text-strong shadow-[inset_0_-2px_var(--color-accent)] forced-colors:text-[Highlight] forced-colors:underline"
                    : "rounded-lg font-medium text-muted hover:bg-hover hover:text-strong",
                )}
              >
                {k.label}
                {k.count !== undefined && (
                  <span className={cx(kind === k.id ? "ml-1.5 text-[13px] font-medium text-muted" : "sr-only")}> {k.count}</span>
                )}
              </button>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 @max-[660px]/bar:order-2 @max-[660px]/bar:basis-full @min-[1100px]/bar:gap-2.5">
            <label className="relative block min-w-0 flex-[0_1_200px] @max-[660px]/bar:flex-1 @min-[1250px]/bar:flex-[0_1_330px]">
              <svg
                aria-hidden="true"
                width="17"
                height="17"
                viewBox="0 0 18 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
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
                className={cx(inputClass, "h-10 w-full truncate pr-2 pl-9 pointer-coarse:h-11")}
              />
            </label>
            <button
              ref={filterButton}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              title={m.library_filterButton()}
              onClick={() => setOpen(true)}
              className="relative flex h-10 flex-shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line-3 bg-field px-3 text-[13px] font-medium text-ink hover:border-line-hover aria-expanded:bg-active pointer-coarse:h-11 @max-[940px]/bar:w-10 @max-[940px]/bar:px-0 @max-[660px]/bar:w-11"
            >
              <Icon>
                <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
                <circle cx="16" cy="7" r="2" />
                <circle cx="8" cy="17" r="2" />
              </Icon>
              <span className="@max-[940px]/bar:sr-only">{m.library_filterButton()}</span>
              {chips.length > 0 && (
                <span className="grid h-[19px] min-w-[19px] place-items-center rounded-full bg-accent-fill px-1 text-xs font-semibold text-accent-ink @max-[940px]/bar:absolute @max-[940px]/bar:-top-1.5 @max-[940px]/bar:-right-1.5">
                  {chips.length}
                  <span className="sr-only"> {m.library_filtersActive()}</span>
                </span>
              )}
            </button>
            {sortSelect("w-28 flex-shrink-0 h-10 @max-[940px]/bar:hidden")}
            <div role="group" aria-label={m.library_viewMode()} className={cx(segmentGroupClass("sm"), "flex-shrink-0 self-auto")}>
              {views.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={view === v.id}
                  aria-label={v.label}
                  title={v.label}
                  onClick={() => onView(v.id)}
                  className={cx(
                    segmentClass(view === v.id, "sm"),
                    "h-[34px] w-8 pointer-coarse:h-10 @min-[660px]/bar:@max-[940px]/bar:w-7 @min-[940px]/bar:pointer-coarse:w-10",
                  )}
                >
                  <Icon size={18}>{VIEW_ICONS[v.id]}</Icon>
                </button>
              ))}
            </div>
          </div>
        </div>
        {open && filterButton.current && (
          <FilterPanel
            button={filterButton.current}
            onClose={() => {
              setOpen(false);
              filterButton.current?.focus();
            }}
          >
            <div className="flex flex-col gap-5 p-5 pb-0 phone:px-4">
              <div className="flex flex-col gap-2">
                <span id={panelLabel} className="text-[13px] text-muted">
                  {m.library_show()}
                </span>
                <div role="group" aria-labelledby={panelLabel} className="flex flex-wrap gap-2">
                  {states.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={state === s.id}
                      onClick={() => onState(s.id)}
                      className={cx(
                        "min-h-9 cursor-pointer rounded-full border px-3.5 text-[13px] font-medium phone:min-h-11",
                        state === s.id
                          ? "border-strong bg-strong text-bg forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none"
                          : "border-btn-line bg-transparent text-ink hover:bg-hover",
                      )}
                    >
                      {s.label}
                      {s.count !== undefined && <span className="ml-2 text-xs opacity-75"> {s.count}</span>}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-4">
                {genres && (
                  <FilterField label={m.library_genre()}>
                    <Select
                      aria-label={m.library_genre()}
                      className={cx("w-full", chosen(Boolean(genre)))}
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
                  </FilterField>
                )}
                <div className="flex min-w-0 flex-col gap-2">
                  <span className="text-[13px] text-muted">{m.library_fieldYear()}</span>
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: only notes that the focus left, its buttons are the controls */}
                  <div
                    // The years open in the panel, below their button, and it grows with them
                    className="[&>div>button]:h-10 [&>div>button]:w-full phone:[&>div>button]:h-11 [&>div>[role=group]]:static [&>div>[role=group]]:mt-2 [&>div>[role=group]]:w-full [&>div>[role=group]]:max-w-none"
                    onBlur={(e) => {
                      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setLeft(left + 1);
                    }}
                  >
                    <YearPicker
                      field
                      key={left}
                      years={years}
                      value={period.year === undefined ? undefined : [period.year, period.until ?? period.year]}
                      onChange={(next) => onPeriod({ year: next?.[0], until: next && next[1] !== next[0] ? next[1] : undefined })}
                    />
                  </div>
                </div>
                {fileFilters}
                {/* Where the row has no room for it */}
                <FilterField label={m.library_sortBy()} className="col-span-2 hidden @max-[940px]/bar:flex">
                  {sortSelect("w-full")}
                </FilterField>
              </div>
            </div>
            <div className="sticky bottom-0 flex justify-between gap-3 bg-panel p-5 phone:px-4 phone:pb-[calc(20px+env(safe-area-inset-bottom))]">
              <Button size="lg" onClick={onClear}>
                {m.library_filterReset()}
              </Button>
              <Button size="lg" variant="accent" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>
                {m.library_filterDone()}
              </Button>
            </div>
          </FilterPanel>
        )}
      </div>

      {/* Always there, so that a new number is read out; seen only with something filtered */}
      <div ref={chipRow} className={chips.length > 0 ? "flex flex-wrap items-center gap-2" : "sr-only"}>
        {chips.map((c, i) => (
          <button
            key={c.name}
            type="button"
            aria-label={m.library_chipRemove({ name: c.name })}
            title={c.name}
            data-chip
            onClick={() => {
              removed.current = i;
              c.remove();
            }}
            className="flex min-h-9 max-w-full cursor-pointer items-center gap-2 rounded-full border-0 bg-strong px-3.5 text-[13px] font-medium text-bg pointer-coarse:min-h-11"
          >
            <span className="truncate">{c.name}</span>
            {c.count !== undefined && <span className="text-xs opacity-70">{c.count}</span>}
            <Icon size={13}>
              <path d="M6 6l12 12M18 6L6 18" />
            </Icon>
          </button>
        ))}
        <span role="status" className="ml-1 text-sm font-semibold text-strong">
          {result}
        </span>
      </div>
      {head.notice}
    </>
  );
}
