/** The frame of the list view, for titles and albums: a table, and from 1280px up a preview beside it. */
import { cx } from "~/components/ui";

export type Column<S extends string> = { label: string; sort?: S; className?: string };

export function ListTable<S extends string>({
  columns,
  layout,
  sort,
  onSort,
  children,
}: {
  columns: Column<S>[];
  /** The grid of a row, from 640px up. */
  layout: string;
  sort: S;
  onSort: (sort: S) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-[14px] border border-line-2 bg-panel/80">
      <div className={cx("hidden items-center gap-x-3.5 border-b border-line-2 px-4 text-[13px] font-medium text-muted sm:grid", layout)}>
        <span aria-hidden="true" />
        {columns.map((c) =>
          c.sort ? (
            <button
              key={c.label}
              type="button"
              aria-pressed={c.sort === sort}
              onClick={() => onSort(c.sort!)}
              className={cx(
                "min-h-10 cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] text-[13px] pointer-coarse:min-h-11",
                c.sort === sort ? "font-semibold text-strong" : "font-medium text-muted hover:text-strong",
                c.className,
              )}
            >
              {c.label}
              {c.sort === sort && <span aria-hidden="true"> ↓</span>}
            </button>
          ) : (
            <span key={c.label} className={cx("truncate py-2.5", c.className)}>
              {c.label}
            </span>
          ),
        )}
      </div>
      <div className="flex flex-col divide-y divide-row">{children}</div>
    </div>
  );
}

/** A row's link: on a phone the picture and two lines, else the columns. */
export const rowClass =
  "group scroll-mt-4 grid h-16 grid-cols-[2rem_minmax(0,1fr)] content-center items-center gap-x-3.5 px-4 sm:h-12 text-[13px] text-ink no-underline hover:bg-hover focus-visible:bg-hover";

/** Where the list view shows its preview. */
export const PREVIEW_FROM = "(min-width: 80rem)";

export const previewClass =
  "relative sticky top-4 max-h-[calc(100dvh-2rem)] self-start overflow-y-auto rounded-2xl border border-line-2 bg-panel";

export const listSplit = "grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_25rem]";

/** A block of rows (LibraryChunks). */
export const rowsClass = "flex flex-col divide-y divide-row";
