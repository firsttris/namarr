import type { MatchResult } from "@namarr/core/matcher";
import type { JobItem } from "@namarr/db/types";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
import { diffChars, diffWords, num, pct, splitTarget } from "~/lib/format";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { Arrow } from "./icons";
import { Button, cx, PathName, Poster, tableHeadClass } from "./ui";

type Row =
  | {
      kind: "group";
      key: string;
      match: MatchResult;
      count: number;
      /** Files that can be approved together. */
      waiting: number[];
      /** Why the whole season waits; said here once. */
      doubt?: { reason: string; itemId: number };
    }
  | { kind: "item"; key: string; item: JobItem; index: number /** Its group has a button for all of them. */; shared?: boolean }
  | { kind: "companion"; key: string; item: JobItem; from: string; to: string };

/** Groups consecutive files of the same match under a header, companions as ↳ rows. */
export function buildRows(items: JobItem[]): Row[] {
  const rows: Row[] = [];
  let lastKey: string | undefined;
  items.forEach((item, index) => {
    const match = item.matchJson as MatchResult | null;
    const best = match?.best;
    if (best?.kind === "series") {
      const season = match?.episodes[0]?.season;
      const key = `${best.id}|${season ?? ""}`;
      if (key !== lastKey) {
        rows.push({ kind: "group", key: `g-${key}-${index}`, match: match!, count: 0, waiting: [] });
        lastKey = key;
      }
      const group = rows.findLast((r) => r.kind === "group");
      if (group?.kind === "group") {
        group.count++;
        if (item.state === "needs_review" && item.targetPath) group.waiting.push(item.id);
        const reason = item.state === "needs_review" && item.reasons?.find((r) => /"jobs_doubt_(season|numbered)/.test(r));
        if (reason) group.doubt ??= { reason, itemId: item.id };
      }
    } else lastKey = undefined;
    rows.push({ kind: "item", key: `i-${item.id}`, item, index });
    for (const c of item.companions) {
      rows.push({ kind: "companion", key: `c-${item.id}-${c.from}`, item, from: c.from, to: c.to });
    }
  });
  let shared: number[] = [];
  for (const row of rows) {
    if (row.kind === "group") shared = row.waiting.length > 1 ? row.waiting : [];
    else if (row.kind === "item" && shared.includes(row.item.id)) row.shared = true;
  }
  return rows;
}

type Props = {
  items: JobItem[];
  /** The folders targets lie under (job folder, movie and series library). */
  targetRoots: string[];
  sourceRoot?: string;
  selectedId?: number;
  onSelect: (id: number) => void;
  /** Without these the table only shows (a finished job): no checkboxes, no search, no approve. */
  onToggle?: (item: JobItem) => void;
  onSearch?: (item: JobItem) => void;
  onApprove?: (itemIds: number[]) => void;
  approving?: boolean;
  /** Numbers a season in order, several episodes per file. */
  onNumber?: (itemId: number) => void;
  numbering?: boolean;
  /** Scrolled to when the files are there (a link from the inbox). */
  reveal?: number;
  /** What the list is narrowed down to: another filter starts at its top. */
  filter?: string;
};

/** What a rule took out of the old name and put into the new one; a tint shows changed spaces too. */
const CHANGED_OLD = "rounded-[2px] bg-danger/15 text-danger";
const CHANGED_NEW = "rounded-[2px] bg-accent/20 text-accent-soft";

/** Height of the sticky head row (h-10): the rows scroll beneath it. */
const HEAD = 40;

/** Two lines on a phone (old name, then the new one), four columns from md on. */
const GRID =
  "grid grid-cols-[24px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 md:grid-cols-[28px_minmax(0,1fr)_44px_minmax(0,1fr)] md:gap-y-0";

export function PreviewTable({
  items,
  targetRoots,
  sourceRoot,
  selectedId,
  onSelect,
  onToggle,
  onSearch,
  onApprove,
  approving,
  onNumber,
  numbering,
  reveal,
  filter,
}: Props) {
  const rows = useMemo(() => buildRows(items), [items]);
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (rows[i]!.kind === "group" ? 46 : 41),
    overscan: 20,
    // The list starts below the sticky head row; scrolling to a row keeps it out from under the head.
    scrollMargin: HEAD,
    scrollPaddingStart: HEAD,
  });
  const fileRows = useMemo(() => rows.flatMap((r, i) => (r.kind === "item" ? [i] : [])), [rows]);

  const relative = (p: string) => (sourceRoot && p.startsWith(`${sourceRoot}/`) ? p.slice(sourceRoot.length + 1) : p.split("/").at(-1)!);

  // The file a link points at: brought into view once its row is there.
  const revealed = useRef(false);
  useEffect(() => {
    if (revealed.current || reveal === undefined) return;
    const index = rows.findIndex((r) => r.kind === "item" && r.item.id === reveal);
    if (index < 0) return;
    revealed.current = true;
    virtualizer.scrollToIndex(index, { align: "center" });
  }, [rows, reveal, virtualizer]);

  const lastFilter = useRef(filter);
  useEffect(() => {
    if (lastFilter.current !== filter) parentRef.current?.scrollTo({ top: 0 });
    lastFilter.current = filter;
  }, [filter]);

  // A button that is gone with its row's state (approved) leaves the focus to the list, not to the start of the page
  const focused = useRef<Element | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at after the rows changed
  useEffect(() => {
    if (!focused.current || focused.current.isConnected || document.activeElement !== document.body) return;
    focused.current = null;
    parentRef.current?.focus({ preventScroll: true });
  }, [rows]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!fileRows.length) return;
    // Space and Enter belong to the checkbox or button that has the focus
    if (e.target !== e.currentTarget && (e.key === " " || e.key === "Enter")) return;
    const current = rows.findIndex((r) => r.kind === "item" && r.item.id === selectedId);
    const pos = fileRows.indexOf(current);
    const move = (to: number) => {
      const rowIndex = fileRows[Math.max(0, Math.min(fileRows.length - 1, to))]!;
      const row = rows[rowIndex]!;
      if (row.kind === "item") onSelect(row.item.id);
      virtualizer.scrollToIndex(rowIndex, { align: "auto" });
    };
    const selected = rows[current];
    if (e.key === "ArrowDown") move(pos + 1);
    else if (e.key === "ArrowUp") move(pos < 0 ? 0 : pos - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(fileRows.length - 1);
    else if (e.key === " " && selected?.kind === "item" && onToggle) onToggle(selected.item);
    else if (e.key === "Enter" && selected?.kind === "item" && onSearch) onSearch(selected.item);
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={parentRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        focused.current = e.target;
      }}
      onBlur={(e) => {
        if (e.relatedTarget) focused.current = null;
      }}
      role="grid"
      aria-activedescendant={selectedId ? `row-${selectedId}` : undefined}
      aria-label={onToggle ? m.preview_grid() : m.preview_gridReadOnly()}
      aria-rowcount={rows.length + 1}
      className="relative min-h-0 flex-grow overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <div role="row" aria-rowindex={1} className={cx(GRID, tableHeadClass, "sticky top-0 z-10 h-10 border-b border-line")}>
        <div role="columnheader" aria-label={m.preview_includeColumn()} />
        <div role="columnheader">
          {m.workbench_original({ n: num(items.length), count: items.length })}
          <span className="md:hidden"> → {m.workbench_newName()}</span>
        </div>
        <div role="columnheader" className="max-md:hidden" aria-label={m.preview_stateColumn()} />
        <div role="columnheader" className="max-md:hidden">
          {m.workbench_newName()}
        </div>
      </div>
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((v) => {
          const row = rows[v.index]!;
          const rowIndex = v.index + 2;
          return (
            <div
              key={row.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${v.start - HEAD}px)` }}
            >
              {row.kind === "group" && (
                <GroupRow
                  match={row.match}
                  count={row.count}
                  rowIndex={rowIndex}
                  waiting={row.waiting.length}
                  onApprove={onApprove && row.waiting.length > 1 ? () => onApprove(row.waiting) : undefined}
                  approving={approving}
                  doubt={row.doubt?.reason}
                  onNumber={
                    onNumber && row.doubt?.reason.includes('"jobs_doubt_seasonFits"') ? () => onNumber(row.doubt!.itemId) : undefined
                  }
                  numbering={numbering}
                />
              )}
              {row.kind === "item" && (
                <ItemRow
                  item={row.item}
                  rowIndex={rowIndex}
                  original={relative(row.item.sourcePath)}
                  targetRoots={targetRoots}
                  selected={row.item.id === selectedId}
                  onSelect={() => onSelect(row.item.id)}
                  onToggle={onToggle && (() => onToggle(row.item))}
                  onSearch={onSearch && (() => onSearch(row.item))}
                  // In a group with a button of its own only the selected row offers one
                  onApprove={onApprove && (!row.shared || row.item.id === selectedId) ? () => onApprove([row.item.id]) : undefined}
                />
              )}
              {row.kind === "companion" && (
                <div role="row" aria-rowindex={rowIndex} className={cx(GRID, "border-b border-row py-2 md:py-[11px]")}>
                  <span role="gridcell" className="max-md:row-span-2" />
                  <div role="gridcell" className="truncate pl-4 font-mono text-xs text-muted">
                    ↳ {row.from.split("/").at(-1)}
                  </div>
                  <div role="gridcell" className="flex justify-center max-md:hidden">
                    {row.to && <Arrow />}
                  </div>
                  <div role="gridcell" className="truncate pl-4 font-mono text-xs text-soft">
                    {row.to ? <>↳ {companionLabel(row.to, row.item.targetPath)}</> : "–"}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function companionLabel(to: string, main: string | null) {
  const file = to.split("/").at(-1)!;
  const mainStem = main
    ?.split("/")
    .at(-1)
    ?.replace(/\.[^.]+$/, "");
  if (mainStem && file.startsWith(mainStem)) {
    return (
      <>
        {mainStem}
        <span className="text-accent-soft">{file.slice(mainStem.length)}</span>
      </>
    );
  }
  return file;
}

function GroupRow({
  match,
  count,
  rowIndex,
  waiting,
  onApprove,
  approving,
  doubt,
  onNumber,
  numbering,
}: {
  match: MatchResult;
  count: number;
  rowIndex: number;
  waiting: number;
  onApprove?: () => void;
  approving?: boolean;
  doubt?: string;
  onNumber?: () => void;
  numbering?: boolean;
}) {
  const localize = useLocalize();
  const best = match.best!;
  const season = match.episodes[0]?.season;
  return (
    <div role="row" aria-rowindex={rowIndex} className={cx(GRID, "border-b border-line bg-panel-2 py-1.5")}>
      <div role="gridcell" className="max-md:row-span-2" />
      <div role="gridcell" className="text-xs text-muted">
        {m.preview_seriesFound({ n: count })}
      </div>
      <div role="gridcell" className="max-md:hidden" />
      <div role="gridcell" className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
        <Poster title={best.title} src={best.poster} size="sm" />
        <div className="text-[13px] font-semibold">
          {best.title}
          {best.year ? ` (${best.year})` : ""}
        </div>
        <div className="text-xs text-muted">
          {best.provider.toUpperCase()} {best.id}
          {season !== undefined ? m.preview_season({ n: season }) : ""}
        </div>
        {onApprove && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={approving}
            aria-label={m.preview_approveGroup({ n: waiting, name: best.title })}
            onClick={onApprove}
          >
            {m.inbox_approveN({ n: num(waiting) })}
          </Button>
        )}
      </div>
      {doubt && (
        <div role="gridcell" className="col-start-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 md:col-span-3">
          <p className="m-0 min-w-0 flex-grow basis-64 text-[13px] text-accent-soft">{localize(doubt)}</p>
          {onNumber && (
            <Button size="sm" disabled={numbering} onClick={onNumber}>
              {m.preview_numberInOrder()}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ItemRow({
  item,
  rowIndex,
  original,
  targetRoots,
  selected,
  onSelect,
  onToggle,
  onSearch,
  onApprove,
}: {
  item: JobItem;
  rowIndex: number;
  original: string;
  targetRoots: string[];
  selected: boolean;
  onSelect: () => void;
  onToggle?: () => void;
  onSearch?: () => void;
  onApprove?: () => void;
}) {
  const localize = useLocalize();
  const review = item.state === "needs_review";
  const skipped = item.state === "skipped" || item.excluded;
  const done = item.state === "done";
  const failed = item.state === "failed";
  const target = item.targetPath ? splitTarget(item.targetPath, [...targetRoots, item.sourcePath.replace(/\/[^/]*$/, "")]) : null;
  const fileName = item.sourcePath.split("/").at(-1)!;
  // Renamed by rules only (no match): every character counts, so the diff is exact and keeps spaces
  const exact = target && !item.matchJson ? diffChars(fileName, target.file) : null;
  // Ticked: runs with the next click. Half: included, but waits for an approval or a match first.
  const waits = !skipped && !done && (review || !target);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = waits;
  }, [waits]);
  const arrow = skipped ? (
    <span className="text-base text-faint" aria-hidden="true">
      –
    </span>
  ) : !target ? (
    <span className="text-[15px] font-semibold text-accent" aria-hidden="true">
      ?
    </span>
  ) : (
    <Arrow dashed={review} className={review ? "text-accent" : done ? "text-ok" : "text-info"} />
  );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the grid container handles the keyboard and points at this row via aria-activedescendant
    <div
      id={`row-${item.id}`}
      role="row"
      aria-rowindex={rowIndex}
      aria-selected={selected}
      onClick={onSelect}
      className={cx(
        GRID,
        "cursor-default border-b border-row py-2 md:py-[11px]",
        (review || item.conflict) && !skipped && "bg-accent/[0.07]",
        selected && "bg-active outline-2 -outline-offset-2 outline-accent",
      )}
    >
      <div role="gridcell" className="flex max-md:row-span-2 max-md:self-start max-md:pt-0.5">
        {onToggle && (
          // The label is the area to hit with a finger, 44 px around the box
          // biome-ignore lint/a11y/useKeyWithClickEvents: it only keeps the click from choosing the row
          <label className="flex pointer-coarse:-m-3.5 pointer-coarse:p-3.5" onClick={(e) => e.stopPropagation()}>
            <input
              ref={box}
              type="checkbox"
              checked={!skipped}
              onChange={onToggle}
              disabled={done}
              aria-label={m.preview_include({ file: fileName })}
              title={waits ? (review ? m.preview_waitsApproval() : m.preview_waitsMatch()) : undefined}
            />
          </label>
        )}
      </div>
      <div
        role="gridcell"
        className={cx("truncate font-mono text-xs whitespace-pre", skipped ? "text-faint line-through" : "text-muted")}
        title={item.sourcePath}
      >
        {exact && !skipped && original.endsWith(fileName) ? (
          <>
            {original.slice(0, original.length - fileName.length)}
            {exact.old.map((seg, i) => (
              <span key={i} className={seg.changed ? CHANGED_OLD : undefined}>
                {seg.text}
              </span>
            ))}
          </>
        ) : (
          original
        )}
      </div>
      <div role="gridcell" className="flex justify-center max-md:hidden">
        {arrow}
      </div>
      <div role="gridcell" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex-shrink-0 md:hidden">{arrow}</span>
        {skipped ? (
          <div className="text-xs text-muted">
            {item.excluded ? m.preview_excluded() : item.reasons.length ? localize(item.reasons.at(-1)) : m.preview_skipped()}
          </div>
        ) : !target ? (
          <>
            <div className="min-w-0 flex-grow text-xs text-muted">
              {item.reasons.length ? localize(item.reasons[0]) : m.preview_noMatch()}
            </div>
            {onSearch && (
              <Button
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onSearch();
                }}
              >
                {m.preview_searchManually()}
              </Button>
            )}
          </>
        ) : (
          <>
            <div className="min-w-0 flex-grow basis-40 font-mono text-xs">
              <PathName path={item.targetPath!} dir={target.dir} file={target.file}>
                {exact
                  ? exact.new.map((seg, i) => (
                      <span key={i} className={cx("whitespace-pre-wrap", seg.changed && CHANGED_NEW)}>
                        {seg.text}
                      </span>
                    ))
                  : diffWords(fileName, target.file).map((seg, i) => (
                      <span key={i} className={seg.added ? "text-accent-soft" : undefined}>
                        {seg.text}
                      </span>
                    ))}
              </PathName>
            </div>
            {(review || item.conflict || failed || done) && (
              <span
                className={cx(
                  "flex-shrink-0 rounded-md px-2 py-[3px] text-[11px] font-semibold",
                  done ? "bg-ok/15 text-ok" : failed ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent-soft",
                )}
                title={localize(item.error ?? item.reasons.join(" · "))}
              >
                {done
                  ? m.states_done()
                  : failed
                    ? m.states_failed()
                    : item.conflict
                      ? item.conflict === "duplicate"
                        ? m.preview_duplicate()
                        : m.preview_conflict()
                      : m.preview_review({ pct: pct(item.confidence) })}
              </span>
            )}
            {review && onApprove && (
              <Button
                size="sm"
                aria-label={m.inbox_approveFile({ file: fileName })}
                onClick={(e) => {
                  e.stopPropagation();
                  onApprove();
                }}
              >
                {m.common_approve()}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
