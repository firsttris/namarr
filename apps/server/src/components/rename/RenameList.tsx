import type { ConflictPolicy } from "@namarr/core/fileops";
import type { MediaCandidate, Parsed } from "@namarr/core/types";
import type { JobItem } from "@namarr/db/types";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { diffChars, diffWords, num, pct } from "~/lib/format";
import { tokenClass } from "~/lib/format-tokens";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { dirOf, fileOf, type Group, isSeasonReason, matchOf, type RowState, stateOf, testNote, type Way } from "~/lib/rename-view";
import * as m from "~/paraglide/messages";
import { Button, cx, Poster } from "../ui";
import { AlbumFiles } from "./AlbumFiles";
import { explanationOf, FileDetails } from "./FileDetails";
import { TitleSearch } from "./TitleSearch";
import { Tick } from "./ui";

/** A block of files that are not part of the run: photos beside films. */
export type Leftover = { folder: string; count: number; names: string[] };

type Row =
  | { type: "album"; key: string; group: Group; cover: boolean }
  | { type: "group"; key: string; group: Group }
  | { type: "file"; key: string; group: Group; item: JobItem; dir: string; last: boolean }
  | { type: "left"; key: string; left: Leftover };

export type ListProps = {
  groups: Group[];
  leftovers: Leftover[];
  way: Way;
  jobId: number;
  /** Folders whose names need not be repeated in the group line. */
  template: (item: JobItem) => string | undefined;
  conflictPolicy: ConflictPolicy;
  /** Undefined: the list only shows (running, done). */
  onToggle?: (item: JobItem) => void;
  onApprove?: (itemIds: number[]) => void;
  onMatch?: (itemIds: number[], candidate: MediaCandidate, remember: boolean) => Promise<unknown>;
  onChange?: (item: JobItem, change: { targetPath?: string | null; episodes?: { season: number; episode: number }[] }) => void;
  busy?: boolean;
  /** While a run goes (and after it): signs instead of ticks. */
  signs?: boolean;
  /** The file that is being copied right now. */
  writing?: string;
  /** Opened and scrolled to (a link from the inbox). */
  reveal?: number;
  /** What the list is narrowed down to: another filter starts at its top. */
  filter: string;
  /** Music: a run would write tags; the files of the albums a cover would be fetched for. */
  tags?: boolean;
  coverDue?: ReadonlySet<number>;
  /** The files whose names are fixed while a group of them is open. */
  searchFor?: number;
};

const SIGNS: Record<RowState | "writing", { icon: string; tone: string; label: () => string }> = {
  done: { icon: "✓", tone: "text-ok", label: m.states_done },
  writing: { icon: "…", tone: "text-accent", label: m.rename_writing },
  ready: { icon: "·", tone: "text-muted", label: m.rename_waitsTurn },
  exists: { icon: "·", tone: "text-muted", label: m.rename_waitsTurn },
  waiting: { icon: "–", tone: "text-muted", label: m.rename_stays },
  skipped: { icon: "–", tone: "text-muted", label: m.rename_stays },
  failed: { icon: "!", tone: "text-danger", label: m.states_failed },
};

/** The folder most targets of the group go to. */
function commonDir(items: JobItem[]): string {
  const count = new Map<string, number>();
  for (const i of items) if (i.targetPath) count.set(dirOf(i.targetPath), (count.get(dirOf(i.targetPath)) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export function RenameList({
  groups,
  leftovers,
  way,
  jobId,
  template,
  conflictPolicy,
  onToggle,
  onApprove,
  onMatch,
  onChange,
  busy,
  signs,
  writing,
  reveal,
  filter,
  tags,
  coverDue,
}: ListProps) {
  const [open, setOpen] = useState<number | undefined>(reveal);
  const [selected, setSelected] = useState<number | undefined>(reveal);
  /** Whose search for another title is open: a group by its key, or one file by "i<id>". */
  const [searching, setSearching] = useState<string>();
  const rows = useMemo(() => {
    const rows: Row[] = [];
    for (const group of groups) {
      const dir = commonDir(group.items);
      rows.push({ type: "group", key: group.key, group });
      const cover = group.items.some((i) => coverDue?.has(i.id));
      // An album that has files of its own, or gets one, ends with their rows
      const files = group.match?.best?.kind === "album" && (cover || group.items.some((i) => i.companions.some((c) => c.album)));
      for (const [i, item] of group.items.entries())
        rows.push({ type: "file", key: `i${item.id}`, group, item, dir, last: !files && i === group.items.length - 1 });
      if (files) rows.push({ type: "album", key: `a:${group.key}`, group, cover });
    }
    for (const left of leftovers) rows.push({ type: "left", key: `l:${left.folder}`, left });
    return rows;
  }, [groups, leftovers, coverDue]);
  const fileRows = useMemo(() => rows.flatMap((r, i) => (r.type === "file" ? [i] : [])), [rows]);

  const list = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  // The list starts below the fields, whose height changes: its place in the page is read again when the page does
  useLayoutEffect(() => {
    const measure = () => setMargin(list.current ? list.current.getBoundingClientRect().top + window.scrollY : 0);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);
  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: (i) => (rows[i]!.type === "group" ? 104 : 46),
    overscan: 12,
    scrollMargin: margin,
    getItemKey: (i) => rows[i]!.key,
    // Above the bar that sticks to the bottom
    scrollPaddingEnd: 140,
  });

  const revealed = useRef(false);
  useEffect(() => {
    if (revealed.current || reveal === undefined || !margin) return;
    const index = rows.findIndex((r) => r.type === "file" && r.item.id === reveal);
    if (index < 0) return;
    revealed.current = true;
    virtualizer.scrollToIndex(index, { align: "center" });
  }, [rows, reveal, virtualizer, margin]);

  const lastFilter = useRef(filter);
  useEffect(() => {
    if (lastFilter.current !== filter && window.scrollY > margin) window.scrollTo({ top: margin - 8 });
    lastFilter.current = filter;
  }, [filter, margin]);

  // A button that is gone with its row's state (approved) leaves the focus to the list, not to the start of the page
  const focused = useRef<Element | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at after the rows changed
  useEffect(() => {
    if (!focused.current || focused.current.isConnected || document.activeElement !== document.body) return;
    focused.current = null;
    list.current?.focus({ preventScroll: true });
  }, [rows]);

  const rowOf = (id: number | undefined) => rows.findIndex((r) => r.type === "file" && r.item.id === id);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Space and Enter belong to the control that has the focus
    if (e.target !== e.currentTarget || !fileRows.length) return;
    const current = rowOf(selected);
    const pos = fileRows.indexOf(current);
    const move = (to: number) => {
      const index = fileRows[Math.max(0, Math.min(fileRows.length - 1, to))]!;
      const row = rows[index]!;
      if (row.type === "file") setSelected(row.item.id);
      virtualizer.scrollToIndex(index, { align: "auto" });
    };
    const row = rows[current];
    if (e.key === "ArrowDown") move(pos + 1);
    else if (e.key === "ArrowUp") move(pos < 0 ? 0 : pos - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(fileRows.length - 1);
    else if (e.key === " " && row?.type === "file" && onToggle && row.item.state !== "done") onToggle(row.item);
    else if (e.key === "Enter" && row?.type === "file" && onMatch && way === "media" && row.item.state !== "done")
      setSearching(`i${row.item.id}`);
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={list}
      role="grid"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        focused.current = e.target;
      }}
      onBlur={(e) => {
        if (e.relatedTarget) focused.current = null;
      }}
      aria-label={onToggle ? m.preview_grid() : m.preview_gridReadOnly()}
      aria-rowcount={rows.length + 1}
      aria-activedescendant={selected ? `row-${selected}` : undefined}
      className="min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-accent"
    >
      <div role="row" aria-rowindex={1} className="flex gap-3 pr-4 pb-1.5 pl-[52px] text-sm font-semibold max-sm:sr-only">
        <span role="columnheader" className="flex-1">
          {m.rename_original()}
        </span>
        <span aria-hidden="true" className="w-[7px]" />
        <span role="columnheader" className="flex-1">
          {m.rename_newName()}
        </span>
      </div>
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((v) => {
          const row = rows[v.index]!;
          return (
            <div
              key={row.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${v.start - margin}px)` }}
            >
              {row.type === "group" && (
                <GroupHead
                  group={row.group}
                  way={way}
                  rowIndex={v.index + 2}
                  onApprove={onApprove}
                  searching={searching === row.group.key}
                  onSearch={
                    onMatch && way === "media" && row.group.items.some((i) => i.state !== "done")
                      ? () => setSearching(searching === row.group.key ? undefined : row.group.key)
                      : undefined
                  }
                  busy={busy}
                >
                  {searching === row.group.key && onMatch && (
                    <div className="border-t border-line bg-panel-2/50 px-4 py-3.5 sm:px-5">
                      <TitleSearch
                        jobId={jobId}
                        parsed={row.group.items[0]!.parsedJson as Parsed}
                        current={row.group.match?.best}
                        alternatives={row.group.match?.alternatives.map((a) => a.candidate)}
                        autoFocus
                        onPick={async (c, remember) => {
                          await onMatch(
                            row.group.items.filter((i) => i.state !== "done").map((i) => i.id),
                            c,
                            remember,
                          );
                          // Only its own search: another group's may be open by now
                          setSearching((open) => (open === row.group.key ? undefined : open));
                        }}
                      />
                    </div>
                  )}
                </GroupHead>
              )}
              {row.type === "file" && (
                <FileRow
                  row={row}
                  rowIndex={v.index + 2}
                  way={way}
                  template={template}
                  conflictPolicy={conflictPolicy}
                  selected={selected === row.item.id}
                  open={open === row.item.id}
                  onOpen={() => {
                    setSelected(row.item.id);
                    setOpen(open === row.item.id ? undefined : row.item.id);
                  }}
                  onToggle={onToggle}
                  onApprove={onApprove}
                  // One file alone: the others of its group keep their title
                  onSearch={
                    onMatch && way === "media" && row.item.state !== "done"
                      ? () => setSearching(searching === `i${row.item.id}` ? undefined : `i${row.item.id}`)
                      : undefined
                  }
                  search={
                    searching === `i${row.item.id}` && onMatch ? (
                      <div className="border-t border-row px-4 py-3.5 sm:pl-14">
                        <TitleSearch
                          jobId={jobId}
                          parsed={row.item.parsedJson as Parsed}
                          current={matchOf(row.item)?.best}
                          alternatives={matchOf(row.item)?.alternatives.map((a) => a.candidate)}
                          autoFocus
                          onPick={async (c, remember) => {
                            await onMatch([row.item.id], c, remember);
                            setSearching((open) => (open === `i${row.item.id}` ? undefined : open));
                          }}
                        />
                      </div>
                    ) : undefined
                  }
                  onChange={onChange}
                  busy={busy}
                  signs={signs}
                  writing={writing !== undefined && fileOf(row.item.sourcePath) === writing}
                  tags={tags}
                />
              )}
              {row.type === "album" && <AlbumFiles items={row.group.items} cover={row.cover} rowIndex={v.index + 2} />}
              {row.type === "left" && <LeftoverCard left={row.left} rowIndex={v.index + 2} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GroupHead({
  group,
  way,
  rowIndex,
  onApprove,
  searching,
  onSearch,
  busy,
  children,
}: {
  group: Group;
  way: Way;
  rowIndex: number;
  onApprove?: (itemIds: number[]) => void;
  searching: boolean;
  onSearch?: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  const best = way === "media" ? group.match?.best : undefined;
  const n = group.items.length;
  const dir = commonDir(group.items);
  const source = dirOf(group.items[0]!.sourcePath);
  const subtitles = group.items.some((i) => i.companions.length);
  const files = m.rename_files({ n: num(n, localeOf()), count: n });
  const title =
    group.kind === "open"
      ? m.rename_noTitle()
      : group.kind === "folder"
        ? (source.split("/").filter(Boolean).at(-1) ?? source)
        : `${best!.title}${best!.year ? ` (${best!.year})` : ""}`;
  const what =
    best?.kind === "series"
      ? [group.season !== undefined ? m.rename_season({ n: group.season }) : "", m.rename_episodes({ n: num(n, localeOf()), count: n })]
      : best?.kind === "movie"
        ? [m.common_movieOne(), n > 1 ? files : ""]
        : best?.kind === "album"
          ? [m.common_albumOne(), m.rename_songs({ n: num(n, localeOf()), count: n })]
          : [files];
  const sub = [
    ...what,
    subtitles ? m.rename_withCompanions() : "",
    best ? (best.provider === "musicbrainz" ? "MusicBrainz" : pickMsg(msgGroup.providers, best.provider)) : "",
  ]
    .filter(Boolean)
    .join(", ");
  // Waiting for an answer no other card asks: approved together
  const waiting = group.items.filter((i) => stateOf(i) === "waiting" && i.targetPath).map((i) => i.id);
  return (
    <div role="row" aria-rowindex={rowIndex} className="pt-4">
      <div role="gridcell" className="overflow-hidden rounded-t-xl border border-line bg-panel">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3.5 sm:px-5">
          {best && <Poster title={best.title} src={best.poster} />}
          <div className="min-w-0 flex-[1_1_14rem]">
            <h2 className="m-0 text-[17px] font-semibold [overflow-wrap:anywhere]">{title}</h2>
            <div className="text-[13px] text-muted">{sub}</div>
            {dir && (
              <div className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">
                {dir === source ? m.rename_staysIn() : m.rename_goesTo()} {dir}
              </div>
            )}
          </div>
          {onApprove && waiting.length > 1 && (
            <Button
              disabled={busy}
              aria-label={m.preview_approveGroup({ n: waiting.length, name: best?.title ?? title })}
              onClick={() => onApprove(waiting)}
            >
              {m.inbox_approveN({ n: num(waiting.length) })}
            </Button>
          )}
          {onSearch && group.kind === "title" && (
            <Button aria-expanded={searching} onClick={onSearch}>
              {m.rename_otherMatch()}
            </Button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

const MARK_OLD = "rounded-[2px] bg-danger/15 text-danger";
const MARK_NEW = "rounded-[2px] bg-accent/20 text-accent-soft";

/** The old and the new name with what changed marked: by rules to the character, else by words and tokens. */
function names(item: JobItem, way: Way, dir: string, template: string | undefined): [ReactNode, ReactNode] {
  const old = fileOf(item.sourcePath);
  if (!item.targetPath) return [old, undefined];
  // Folders the group line does not name, a file's own target above all
  const shown = dir && item.targetPath.startsWith(dir) ? item.targetPath.slice(dir.length) : item.targetPath;
  if (way === "rules") {
    const folders = shown.slice(0, shown.length - fileOf(shown).length);
    const diff = diffChars(old, fileOf(shown));
    const mark = (segments: typeof diff.old, tone: string) =>
      segments.map((s, i) => (
        <span key={i} className={cx("whitespace-pre-wrap", s.changed && tone)}>
          {s.text}
        </span>
      ));
    return [
      mark(diff.old, MARK_OLD),
      <>
        {folders && <span className="text-muted">{folders}</span>}
        {mark(diff.new, MARK_NEW)}
      </>,
    ];
  }
  const explanation = explanationOf(item, template);
  // Only where the format gives exactly this name; a chosen target or a number added by namarr reads by words
  if (explanation && item.targetPath.endsWith(explanation.pieces.map((p) => p.text).join(""))) {
    let skip = explanation.pieces.map((p) => p.text).join("").length - shown.length;
    return [
      old,
      explanation.pieces.map((p, i) => {
        const text = p.text.slice(Math.max(0, skip));
        skip -= p.text.length;
        return text ? (
          <span key={i} className={tokenClass(p.token, "")}>
            {text}
          </span>
        ) : null;
      }),
    ];
  }
  return [
    old,
    diffWords(old, shown).map((s, i) => (
      <span key={i} className={s.added ? "text-accent-soft" : undefined}>
        {s.text}
      </span>
    )),
  ];
}

const EXISTS_NOTE: Record<ConflictPolicy, () => string> = {
  skip: m.rename_existsSkip,
  overwrite: m.rename_existsOverwrite,
  suffix: m.rename_existsSuffix,
  "keep-better": m.rename_existsBetter,
};

function FileRow({
  row,
  rowIndex,
  way,
  template,
  conflictPolicy,
  selected,
  open,
  onOpen,
  onToggle,
  onApprove,
  onSearch,
  search,
  onChange,
  busy,
  signs,
  writing,
  tags,
}: {
  row: Extract<Row, { type: "file" }>;
  rowIndex: number;
  way: Way;
  template: (item: JobItem) => string | undefined;
  conflictPolicy: ConflictPolicy;
  selected: boolean;
  open: boolean;
  onOpen: () => void;
  onSearch?: () => void;
  search?: ReactNode;
  signs?: boolean;
  writing: boolean;
  tags?: boolean;
} & Pick<ListProps, "onToggle" | "onApprove" | "onChange" | "busy">) {
  const localize = useLocalize();
  const { item, dir } = row;
  const state = stateOf(item);
  const file = fileOf(item.sourcePath);
  const [old, next] = names(item, way, dir, template(item));
  const sign = SIGNS[writing ? "writing" : state === "done" && item.error ? "failed" : state];
  const last = item.reasons.at(-1);
  // What goes with a moved file and stayed behind is said at the file
  const note =
    state === "failed"
      ? [localize(item.error ?? ""), item.error?.includes('"jobs_error_sourceGone"') ? "" : m.rename_originalStays()].join(" ")
      : state === "done" && item.error
        ? m.rename_notAlong({ error: localize(item.error) })
        : state === "exists"
          ? EXISTS_NOTE[conflictPolicy]()
          : item.conflict === "duplicate" && state !== "skipped"
            ? m.rename_duplicate()
            : state === "waiting" && item.targetPath
              ? [m.preview_review({ pct: pct(item.confidence) }), localize(item.reasons.filter((r) => !isSeasonReason(r)).join(" · "))]
                  .filter(Boolean)
                  .join(": ")
              : localize(testNote(item) ?? "");
  return (
    <div
      id={`row-${item.id}`}
      role="row"
      aria-rowindex={rowIndex}
      aria-selected={selected}
      className={cx(
        "border-x border-t border-line border-t-row bg-panel",
        row.last && "rounded-b-xl border-b border-b-line",
        (state === "waiting" || state === "exists") && "bg-[linear-gradient(var(--color-selected),var(--color-selected))]",
        (open || selected) && "border-l-[3px] border-l-accent",
      )}
    >
      <div className="flex items-center">
        {signs ? (
          <span role="gridcell" className="flex w-[52px] flex-none">
            <span
              role="img"
              aria-label={sign.label()}
              className={cx("grid min-h-11 flex-1 place-items-center text-[15px] font-bold", sign.tone)}
            >
              {sign.icon}
            </span>
          </span>
        ) : (
          <span role="gridcell" className="flex w-[52px] flex-none justify-center">
            <button
              type="button"
              role="checkbox"
              aria-checked={state === "skipped" ? false : state === "waiting" ? "mixed" : true}
              aria-label={m.preview_include({ file })}
              title={
                state === "failed"
                  ? m.states_failed()
                  : state === "waiting"
                    ? item.targetPath
                      ? m.preview_waitsApproval()
                      : m.preview_waitsMatch()
                    : undefined
              }
              aria-invalid={state === "failed" || undefined}
              disabled={state === "done" || !onToggle}
              onClick={() => onToggle?.(item)}
              className="grid h-11 w-11 cursor-pointer place-items-center border-0 bg-transparent p-0 disabled:cursor-default disabled:opacity-50"
            >
              <Tick state={state === "skipped" ? false : state === "waiting" ? "mixed" : state === "failed" ? "failed" : true} />
            </button>
          </span>
        )}
        {/* The cell around the button: what is inside a button is no cell to a screen reader */}
        <div role="gridcell" className="flex min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            onClick={onOpen}
            className={cx(
              "flex min-h-11 min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-3 gap-y-0.5 border-0 bg-transparent py-1.5 pr-4 pl-1 text-left font-mono text-[13px] leading-[1.55] text-ink hover:bg-hover",
              state === "skipped" && "opacity-60",
            )}
          >
            <span className="min-w-0 flex-[1_1_15rem] text-muted [overflow-wrap:anywhere]">{old}</span>
            <span aria-hidden="true" className="flex-none text-faint">
              →
            </span>
            <span className="min-w-0 flex-[1_1_15rem] text-strong [overflow-wrap:anywhere]">
              {next ?? (
                <span className="text-muted">
                  {state === "skipped" && item.excluded
                    ? m.preview_excluded()
                    : last
                      ? localize(state === "skipped" ? last : item.reasons[0]!)
                      : m.preview_noMatch()}
                </span>
              )}
            </span>
          </button>
        </div>
      </div>
      {(note || (state === "skipped" && next)) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pr-4 pb-2 pl-14 text-[13px]">
          <span className={cx("min-w-0 [overflow-wrap:anywhere]", state === "failed" ? "text-danger" : "text-accent-soft")}>
            {note || (item.excluded ? m.preview_excluded() : localize(last ?? ""))}
          </span>
          {state === "waiting" && item.targetPath && onApprove && (
            <Button size="sm" disabled={busy} aria-label={m.inbox_approveFile({ file })} onClick={() => onApprove([item.id])}>
              {m.common_approve()}
            </Button>
          )}
        </div>
      )}
      {state === "waiting" && !item.targetPath && onSearch && item.parsedJson != null && (
        <div className="pr-4 pb-2 pl-14">
          <Button size="sm" onClick={onSearch}>
            {m.preview_searchManually()}
          </Button>
        </div>
      )}
      {search}
      {open && (
        <FileDetails
          item={item}
          media={way === "media"}
          template={template(item)}
          busy={busy}
          onSearch={onSearch}
          onChange={onChange && state !== "done" ? (change) => onChange(item, change) : undefined}
          tags={tags}
          skipsTaken={conflictPolicy === "skip" && (state === "ready" || state === "waiting" || state === "exists")}
        />
      )}
    </div>
  );
}

function LeftoverCard({ left, rowIndex }: { left: Leftover; rowIndex: number }) {
  const more = left.count - left.names.length;
  return (
    <div role="row" aria-rowindex={rowIndex} className="pt-4">
      <div role="gridcell" className="overflow-hidden rounded-xl border border-line bg-panel">
        <div className="px-4 py-3.5 sm:px-5">
          <h2 className="m-0 text-[17px] font-semibold [overflow-wrap:anywhere]">{left.folder.split("/").filter(Boolean).at(-1)}</h2>
          <div className="text-[13px] text-muted">{m.rename_leftover({ n: num(left.count, localeOf()), count: left.count })}</div>
          <div className="mt-0.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">
            {m.rename_staysIn()} {left.folder}/
          </div>
        </div>
        <ul className="m-0 list-none p-0">
          {left.names.map((name) => (
            <li key={name} className="flex flex-wrap gap-x-3 border-t border-row px-4 py-2 font-mono text-[13px] sm:pl-14">
              <span className="min-w-0 flex-[1_1_15rem] text-muted [overflow-wrap:anywhere]">{name}</span>
              <span className="min-w-0 flex-[1_1_15rem] text-muted">{m.rename_notFoundStays()}</span>
            </li>
          ))}
        </ul>
        {more > 0 && (
          <p className="m-0 border-t border-row px-4 py-2.5 text-[13px] text-muted sm:pl-14">
            {m.rename_andMore({ n: num(more, localeOf()) })}
          </p>
        )}
      </div>
    </div>
  );
}
