/**
 * "Clean up", series: one row per series, its seasons under it. Ticking changes no file, deleting goes through the
 * question and preview.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { type Dispatch, type SetStateAction, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Asked, Deleted, seasonName } from "~/components/CleanupDelete";
import { ConvertDialog } from "~/components/ConvertDialog";
import { Button, Chip, cx, ErrorNote, Panel, Select } from "~/components/ui";
import { YearPicker } from "~/components/YearPicker";
import { keepSeasons, unkeepSeasons } from "~/functions/cleanup.functions";
import { type CleanupSearch, REMOVE_AT_ONCE, SHRINK_AT_ONCE, yearParam, yearsOf } from "~/lib/cleanup";
import { type Parked, park } from "~/lib/cleanup-return";
import {
  type ChosenSeason,
  type CleanupSeason,
  type CleanupSeries,
  filterSeries,
  type Lock,
  lastSeenOf,
  leftOutSeasons,
  mainSeason,
  nextSeriesSort,
  SERIES_NOTES,
  type SeriesColumn,
  type SeriesNote,
  type SeriesSort,
  type ShownSeries,
  seasonKey,
  seasonSelection,
  seasonsSize,
  selectableSeasons,
  seriesSortOf,
  seriesSortParam,
  sortSeries,
  tickable,
} from "~/lib/cleanup-series";
import { leftOutText } from "~/lib/cleanup-text";
import { localeOf } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { CleanupOverview } from "~/server/cleanup.server";

const LOCKED: Record<Lock, () => string> = {
  favorite: m.clean_lockFavorite,
  started: m.clean_lockStarted,
  partial: m.clean_lockPartial,
  running: m.clean_lockRunning,
  shared: m.clean_lockShared,
};

/** A row of the table: a series, or one of its seasons under it. */
type Row = { key: string; shown: ShownSeries; season?: CleanupSeason };

type Props = {
  data: CleanupOverview;
  search: CleanupSearch;
  onSearch: (next: CleanupSearch) => void;
  back: Parked | undefined;
  ticks: ReadonlyMap<string, string>;
  setTicks: Dispatch<SetStateAction<ReadonlyMap<string, string>>>;
  toggled: ReadonlySet<number>;
  setToggled: Dispatch<SetStateAction<ReadonlySet<number>>>;
  /** What the films' table holds, to be kept on the way to a title page. */
  filmTicks: ReadonlyMap<number, string>;
};

export function CleanupSeriesView({ data, search, onSearch, back, ticks, setTicks, toggled, setToggled, filmTicks }: Props) {
  const locale = localeOf();
  const qc = useQueryClient();
  const chosenYears = useMemo(() => yearsOf(search.year), [search.year]);
  const genre = search.genre ?? "";
  const sorting = useMemo(() => seriesSortOf(search.sort), [search.sort]);
  const change = (next: CleanupSearch) => onSearch({ ...search, ...next });
  const [reviewing, setReviewing] = useState<Asked>();
  const [converting, setConverting] = useState<{ fileIds: number[]; name: string }>();
  /** Set once "select all" was asked for: what it left out is said then. */
  const [askedAll, setAskedAll] = useState(false);

  const hasKept = data.series.some((s) => s.seasons.some((x) => x.kept));
  const notes = SERIES_NOTES.filter((n) => (n === "kept" ? hasKept : n === "never" || n === "long" ? data.watchKnown : true));
  const note = notes.find((n) => n === search.note);
  const kept = note === "kept";

  const listed = useMemo(
    () => sortSeries(filterSeries(data.series, { genre: genre || undefined, years: chosenYears, note }), sorting, locale),
    [data.series, genre, chosenYears, note, sorting, locale],
  );
  // With a note the matching seasons are what one came for: unfolded
  const isOpen = (id: number) => Boolean(note) !== toggled.has(id);
  const rows = listed.flatMap((shown): Row[] => {
    const head = { key: String(shown.series.id), shown };
    if (!isOpen(shown.series.id)) return [head];
    return [head, ...shown.seasons.map((season) => ({ key: seasonKey(shown.series.id, season.season), shown, season }))];
  });
  const genres = useMemo(
    () => [...new Set(data.series.flatMap((s) => s.genres))].sort((a, b) => a.localeCompare(b, locale)),
    [data.series, locale],
  );
  const years = useMemo(() => new Set(data.series.flatMap((s) => (s.year === null ? [] : [s.year]))), [data.series]);

  const shownSeasons = listed.flatMap((s) => s.seasons);
  const inList = listed.flatMap((s) => s.seasons.map((season) => ({ series: s.series, season })));
  const keyOf = (c: ChosenSeason) => seasonKey(c.series.id, c.season.season);
  const shownKeys = new Set(inList.map(keyOf));
  // Every ticked season counts, also those a filter hides right now; the listed ones first
  const all = seasonSelection(data.series, ticks).filter((c) => Boolean(c.season.kept) === kept);
  const picked = [...all.filter((c) => shownKeys.has(keyOf(c))), ...all.filter((c) => !shownKeys.has(keyOf(c)))];
  const hidden = picked.filter((c) => !shownKeys.has(keyOf(c))).length;
  const selectable = listed.flatMap((s) => selectableSeasons(s.seasons).map((season) => ({ series: s.series, season })));
  const allOn = selectable.length > 0 && selectable.every((c) => ticks.has(keyOf(c)));
  const skipped = askedAll ? leftOutSeasons(shownSeasons) : [];

  const tick = (list: ChosenSeason[], on: boolean) =>
    setTicks((before) => {
      const next = new Map(before);
      for (const c of list)
        if (on) next.set(keyOf(c), c.season.mark);
        else next.delete(keyOf(c));
      return next;
    });

  const removing = picked.slice(0, REMOVE_AT_ONCE);
  // Whole seasons up to what the dialog for converting takes; none that already waits for it
  const shrinking = { fileIds: [] as number[], series: new Set<CleanupSeries>(), savings: 0, more: false };
  for (const { series, season } of picked) {
    if (!season.shrink.length) continue;
    if (shrinking.fileIds.length + season.shrink.length > SHRINK_AT_ONCE) {
      shrinking.more = true;
      continue;
    }
    shrinking.fileIds.push(...season.shrink);
    shrinking.series.add(series);
    shrinking.savings += season.savings ?? 0;
  }
  const chosen = () => picked.map((c) => ({ id: c.series.id, season: c.season.season }));
  const done = () => {
    setTicks(new Map());
    return qc.invalidateQueries({ queryKey: ["cleanup"] });
  };
  const keep = useMutation({ mutationFn: () => keepSeasons({ data: { seasons: chosen() } }), onSuccess: done });
  const unkeep = useMutation({ mutationFn: () => unkeepSeasons({ data: { seasons: chosen() } }), onSuccess: done });

  const size = (bytes: number) => formatBytes(bytes, locale);
  const num = (n: number) => n.toLocaleString(locale);
  const WORDS: Record<SeriesColumn, Record<SeriesSort["direction"], () => string>> = {
    name: { asc: m.clean_orderNameAsc, desc: m.clean_orderNameDesc },
    seen: { asc: m.clean_orderSeenAsc, desc: m.clean_orderSeenDesc },
    rating: { asc: m.clean_orderRatingAsc, desc: m.clean_orderRatingDesc },
    quality: { asc: m.clean_orderQualityAsc, desc: m.clean_orderQualityDesc },
    size: { asc: m.clean_orderSizeAsc, desc: m.clean_orderSizeDesc },
  };
  const words = WORDS[sorting.column][sorting.direction]();
  const NOTE_NAMES: Record<SeriesNote, string> = {
    never: m.clean_noteNever(),
    long: m.clean_noteLong(),
    old: m.clean_noteOld(),
    kept: m.clean_noteKept(),
  };
  const headSize = size(seasonsSize(shownSeasons));
  const head = note
    ? m.clean_seriesHeadSeasons({
        series: m.clean_seriesCount({ n: listed.length }),
        seasons: m.clean_seasons({ count: shownSeasons.length, n: num(shownSeasons.length) }),
        size: headSize,
      })
    : m.clean_seriesHead({ count: listed.length, n: num(listed.length), size: headSize });
  const summary = picked.length
    ? m.clean_selectedSeasons({ count: picked.length, n: num(picked.length), size: size(seasonsSize(picked.map((c) => c.season))) })
    : m.clean_nothing();

  return (
    <>
      <Deleted
        reviewing={reviewing}
        onClose={() => setReviewing(undefined)}
        listed={shownKeys}
        onDone={(keys) =>
          setTicks((before) => {
            const next = new Map(before);
            for (const key of keys) next.delete(key);
            return next;
          })
        }
      />

      <Panel className="flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3 sm:px-5">
          <h2 aria-live="polite" className="m-0 text-lg font-semibold">
            {head}
          </h2>
          <div className="flex-1 basis-60 text-[13px] text-soft">{sorting.column === "name" ? words : m.clean_orderTop({ words })}</div>
          <div className="relative flex flex-wrap gap-2">
            <Select
              aria-label={m.clean_genre()}
              value={genre}
              onChange={(e) => change({ genre: e.target.value || undefined })}
              className="h-11"
            >
              <option value="">{m.clean_genreAny()}</option>
              {genres.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </Select>
            <YearPicker years={years} value={chosenYears} onChange={(next) => change({ year: next && yearParam(next) })} />
            <Select
              aria-label={m.clean_note()}
              value={note ?? ""}
              onChange={(e) => {
                setToggled(new Set());
                change({ note: (e.target.value || undefined) as SeriesNote | undefined });
              }}
              className="h-11"
            >
              <option value="">{m.clean_noteAnySeries()}</option>
              {notes.map((n) => (
                <option key={n} value={n}>
                  {NOTE_NAMES[n]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <ErrorNote error={keep.error ?? unkeep.error} />
        <Table
          rows={rows}
          configured={data.configured}
          sorting={sorting}
          onSort={(column) => change({ sort: seriesSortParam(nextSeriesSort(sorting, column)) })}
          search={search}
          back={back}
          filmTicks={filmTicks}
          ticks={ticks}
          toggled={toggled}
          largest={Math.max(1, ...listed.map((s) => seasonsSize(s.seasons)))}
          isOpen={isOpen}
          onToggle={(id) =>
            setToggled((before) => {
              const next = new Set(before);
              if (!next.delete(id)) next.add(id);
              return next;
            })
          }
          allOn={allOn}
          onAll={(on) => {
            setAskedAll(on);
            tick(on ? selectable : inList, on);
          }}
          onTick={tick}
        />
        {listed.length === 0 && <p className="m-0 border-t border-row px-4 py-4 text-[13px] text-muted sm:px-5">{m.clean_seriesEmpty()}</p>}
      </Panel>

      <section
        aria-label={m.clean_selection()}
        // On a phone an empty bar would cover the list
        className={cx(
          "sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-btn-line bg-panel-2 px-4 py-3 shadow-md max-md:bottom-20",
          !picked.length && "max-md:hidden",
        )}
      >
        <div aria-live="polite" className="min-w-0 text-[15px] font-semibold text-strong">
          {hidden ? `${summary}, ${m.clean_hidden({ n: num(hidden) })}` : summary}
          {skipped.length > 0 && (
            <div className="text-xs font-normal text-muted">{m.clean_leftOut({ list: leftOutText(skipped, locale, true) })}</div>
          )}
          {!kept && picked.length > removing.length && (
            <div className="text-xs font-normal text-muted">{m.clean_firstRemoveSeasons({ n: num(REMOVE_AT_ONCE) })}</div>
          )}
          {!kept && shrinking.more && (
            <div className="text-xs font-normal text-muted">{m.clean_firstShrink({ n: num(SHRINK_AT_ONCE) })}</div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {kept ? (
            <Button className="h-11" disabled={!picked.length || unkeep.isPending} onClick={() => unkeep.mutate()}>
              {m.clean_unkeep()}
            </Button>
          ) : (
            <>
              <Button className="h-11" disabled={!picked.length || keep.isPending} onClick={() => keep.mutate()}>
                {m.gone_keep()}
              </Button>
              <Button
                className="h-11"
                disabled={!shrinking.fileIds.length}
                onClick={() => {
                  const [first] = shrinking.series;
                  setConverting({
                    fileIds: shrinking.fileIds,
                    name: shrinking.series.size === 1 ? first!.title : m.clean_seriesCount({ n: shrinking.series.size }),
                  });
                }}
              >
                {shrinking.savings ? m.clean_shrinkSize({ size: size(shrinking.savings) }) : m.clean_shrink()}
              </Button>
              <Button
                variant="accent"
                className="h-11"
                disabled={!picked.length}
                onClick={() =>
                  setReviewing(removing.map((c) => ({ id: c.series.id, season: c.season.season, mark: ticks.get(keyOf(c))! })))
                }
              >
                {picked.length ? m.clean_removeSize({ size: size(seasonsSize(removing.map((c) => c.season))) }) : m.clean_remove()}
              </Button>
            </>
          )}
        </div>
      </section>
      {converting && (
        <ConvertDialog
          fileIds={converting.fileIds}
          name={converting.name}
          onClose={() => {
            setConverting(undefined);
            void qc.invalidateQueries({ queryKey: ["cleanup"] });
          }}
        />
      )}
    </>
  );
}

const ESTIMATE = { series: 68, season: 52 };

function Table({
  rows,
  configured,
  sorting,
  onSort,
  search,
  back,
  filmTicks,
  ticks,
  toggled,
  largest,
  isOpen,
  onToggle,
  allOn,
  onAll,
  onTick,
}: {
  rows: Row[];
  configured: boolean;
  sorting: SeriesSort;
  onSort: (column: SeriesColumn) => void;
  search: CleanupSearch;
  back: Parked | undefined;
  filmTicks: ReadonlyMap<number, string>;
  ticks: ReadonlyMap<string, string>;
  toggled: ReadonlySet<number>;
  largest: number;
  isOpen: (id: number) => boolean;
  onToggle: (id: number) => void;
  allOn: boolean;
  onAll: (on: boolean) => void;
  onTick: (list: ChosenSeason[], on: boolean) => void;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const [top, setTop] = useState(0);
  // Where the rows begin on the page: what stands above them can change its height
  useLayoutEffect(() => {
    const next = body.current ? Math.round(body.current.getBoundingClientRect().top + window.scrollY) : 0;
    if (Math.abs(next - top) > 1) setTop(next);
  });
  const virtual = useWindowVirtualizer({
    count: rows.length,
    estimateSize: (i) => (rows[i]!.season ? ESTIMATE.season : ESTIMATE.series),
    getItemKey: (i) => rows[i]!.key,
    overscan: 12,
    scrollMargin: top,
  });
  const router = useRouter();
  // The series that was clicked stands where it stood
  const restored = useRef(!back);
  useEffect(() => {
    if (restored.current || !top || !rows.length) return;
    restored.current = true;
    const index = rows.findIndex((r) => r.shown.series.id === back!.film);
    if (index < 0) return;
    virtual.scrollToIndex(index, { align: "start" });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const row = body.current?.querySelector(`[data-series="${back!.film}"]`);
        if (row) window.scrollBy(0, row.getBoundingClientRect().top - back!.top);
      }),
    );
  }, [back, top, rows, virtual]);
  const leave = (film: number, row: Element | null) =>
    park({ ticks: filmTicks, seasons: ticks, toggled, film, top: row?.getBoundingClientRect().top ?? 0 }, router);
  const items = virtual.getVirtualItems();
  const before = items.length ? items[0]!.start - top : 0;
  const after = items.length ? virtual.getTotalSize() - (items.at(-1)!.end - top) : 0;
  const head = (column: SeriesColumn, label: string, right = true) => {
    const direction = sorting.column === column ? sorting.direction : undefined;
    return (
      <th
        scope="col"
        aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}
        className="border-b border-line-2 p-0"
      >
        <button
          type="button"
          onClick={() => onSort(column)}
          className={cx(
            "min-h-11 w-full cursor-pointer rounded-t-lg border-0 px-2 text-[13px] font-medium sm:px-3",
            right ? "text-right" : "text-left",
            direction ? "bg-accent/10 text-accent" : "bg-transparent text-muted hover:text-strong",
          )}
        >
          {label} <span aria-hidden="true">{direction === "asc" ? "↑" : direction === "desc" ? "↓" : "↕"}</span>
        </button>
      </th>
    );
  };
  return (
    // Too wide for a phone: it scrolls sideways in here, the page does not
    <div className="relative overflow-x-auto rounded-b-xl">
      <table
        aria-label={m.clean_seriesTable()}
        className="w-full min-w-[700px] table-fixed border-separate border-spacing-0 text-sm sm:min-w-[860px]"
        aria-rowcount={rows.length + 1}
      >
        <colgroup>
          <col className="w-14" />
          <col />
          <col className="w-32 sm:w-44" />
          <col className="w-[70px] sm:w-20" />
          <col className="w-24 sm:w-28" />
          <col className="w-24 sm:w-32" />
        </colgroup>
        <thead>
          <tr aria-rowindex={1}>
            <th scope="col" className="border-b border-line-2 p-0 pl-2 text-left">
              <label className="grid size-11 place-items-center">
                <input type="checkbox" aria-label={m.clean_selectAll()} checked={allOn} onChange={(e) => onAll(e.target.checked)} />
              </label>
            </th>
            {head("name", m.clean_series(), false)}
            {head("seen", m.clean_lastSeen(), false)}
            {head("rating", "IMDb")}
            {head("quality", m.clean_quality())}
            {head("size", m.clean_size())}
          </tr>
        </thead>
        <tbody ref={body}>
          {before > 0 && <Space height={before} />}
          {items.map((v) => {
            const row = rows[v.index]!;
            const props = { row, measure: virtual.measureElement, index: v.index, ticks, configured, largest, onTick };
            return row.season ? (
              <SeasonRow key={row.key} {...props} season={row.season} />
            ) : (
              <SeriesRow key={row.key} {...props} open={isOpen(row.shown.series.id)} onToggle={onToggle} search={search} onLeave={leave} />
            );
          })}
          {after > 0 && <Space height={after} />}
        </tbody>
      </table>
    </div>
  );
}

/** The rows that are not drawn. */
const Space = ({ height }: { height: number }) => (
  <tr>
    <td colSpan={6} className="border-0 p-0" style={{ height }} />
  </tr>
);

const CELL = "border-b border-row px-2 py-1.5 sm:px-3";

type RowProps = {
  row: Row;
  measure: (node: Element | null) => void;
  index: number;
  ticks: ReadonlyMap<string, string>;
  configured: boolean;
  largest: number;
  onTick: (list: ChosenSeason[], on: boolean) => void;
};

const nameOf = (series: CleanupSeries) => (series.year ? `${series.title} (${series.year})` : series.title);

function SeriesRow({
  row: { shown },
  measure,
  index,
  ticks,
  configured,
  largest,
  onTick,
  open,
  onToggle,
  search,
  onLeave,
}: RowProps & {
  open: boolean;
  onToggle: (id: number) => void;
  search: CleanupSearch;
  onLeave: (id: number, row: Element | null) => void;
}) {
  const { series, seasons, of } = shown;
  const name = nameOf(series);
  const free = tickable(seasons).map((season) => ({ series, season }));
  const on = free.filter((c) => ticks.has(seasonKey(series.id, c.season.season))).length;
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = on > 0 && on < free.length;
  }, [on, free.length]);
  const count = { count: seasons.length, n: seasons.length.toLocaleString(localeOf()) };
  const sub = [series.genres[0], seasons.length < of ? m.clean_seasonsOf({ ...count, total: of }) : m.clean_seasons(count)];
  return (
    <tr ref={measure} data-index={index} data-series={series.id} aria-rowindex={index + 2} className={cx(on > 0 && "bg-accent/10")}>
      <td className="border-b border-row py-1.5 pl-2">
        <label className="grid size-11 place-items-center">
          <input
            ref={box}
            type="checkbox"
            aria-label={m.clean_allSeasons({ name })}
            checked={free.length > 0 && on === free.length}
            disabled={!free.length}
            onChange={(e) => onTick(free, e.target.checked)}
          />
        </label>
      </td>
      <th scope="row" className={cx(CELL, "text-left font-normal")}>
        <span className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            aria-expanded={open}
            aria-label={m.clean_unfold({ name })}
            onClick={() => onToggle(series.id)}
            className="h-11 w-8 flex-shrink-0 cursor-pointer rounded-lg border-0 bg-transparent text-base text-muted hover:text-strong"
          >
            {open ? "▾" : "▸"}
          </button>
          {series.poster ? (
            <img
              src={series.poster}
              alt=""
              width={38}
              height={56}
              loading="lazy"
              className="h-14 w-[38px] flex-shrink-0 rounded-md object-cover"
            />
          ) : (
            <span aria-hidden="true" className="h-14 w-[38px] flex-shrink-0 rounded-md bg-chip" />
          )}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <Link
              to="/library/$titleId"
              params={{ titleId: String(series.id) }}
              // The way back leads here as it was
              search={{ from: "cleanup", ...search }}
              onClick={(e) => {
                // A new tab leaves this page as it is
                if (!(e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) onLeave(series.id, e.currentTarget.closest("tr"));
              }}
              className="inline-flex items-center text-[15px] leading-snug font-medium text-strong no-underline pointer-coarse:min-h-11"
            >
              {name}
            </Link>
            <span className="block text-[13px] text-muted">{sub.filter(Boolean).join(" · ")}</span>
          </span>
        </span>
      </th>
      <LastSeen
        value={lastSeenOf(seasons)}
        played={seasons.some((s) => s.played)}
        configured={configured}
        stale={seasons.every((s) => s.watch)}
      />
      <td className={cx(CELL, "text-right")}>
        <Rating value={series.rating} />
      </td>
      <Quality season={mainSeason(seasons)} />
      <Size bytes={seasonsSize(seasons)} largest={largest} />
    </tr>
  );
}

function SeasonRow({
  row: {
    shown: { series },
  },
  season,
  measure,
  index,
  ticks,
  configured,
  largest,
  onTick,
}: RowProps & { season: CleanupSeason }) {
  const ticked = !season.lock && ticks.has(seasonKey(series.id, season.season));
  const guards = [
    season.recent && m.clean_hintRecent(),
    season.unsure && m.clean_hintUnsure(),
    season.undated && m.clean_hintUndated(),
    season.fresh && m.clean_hintFresh(),
    season.coming && m.clean_hintComing(),
  ].filter(Boolean) as string[];
  return (
    <tr ref={measure} data-index={index} aria-rowindex={index + 2} className={cx(ticked && "bg-accent/10")}>
      <td className="border-b border-row py-1.5 pl-2">
        <label className="grid size-11 place-items-center">
          <input
            type="checkbox"
            aria-label={`${nameOf(series)}, ${seasonName(season.season)}`}
            checked={ticked}
            disabled={Boolean(season.lock)}
            onChange={(e) => onTick([{ series, season }], e.target.checked)}
          />
        </label>
      </td>
      <th scope="row" className={cx(CELL, "text-left font-normal")}>
        <span className="block min-w-0 pl-11 sm:pl-[94px]">
          <span className="block text-[15px] font-medium text-strong">{seasonName(season.season)}</span>
          <span className="block text-[13px] text-muted">
            {m.clean_episodes({ n: season.episodes })}
            {season.lock && <span className="text-accent"> · {LOCKED[season.lock]()}</span>}
          </span>
          {guards.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {guards.map((g) => (
                <Chip key={g} tone="muted">
                  {g}
                </Chip>
              ))}
            </span>
          )}
        </span>
      </th>
      <LastSeen value={lastSeenOf([season])} played={Boolean(season.played)} configured={configured} stale={Boolean(season.watch)} />
      <td className={CELL} />
      <Quality season={season} />
      <Size bytes={season.size} largest={largest} />
    </tr>
  );
}

/** `played` without a time: watched, nobody noted when. `stale`: never or long not watched, as the notes count it. */
function LastSeen({
  value,
  played,
  configured,
  stale,
}: {
  value: number | undefined;
  played: boolean;
  configured: boolean;
  stale: boolean;
}) {
  const text = !configured
    ? m.clean_noServer()
    : value === undefined
      ? played
        ? m.clean_dateUnknown()
        : m.clean_unknown()
      : value === 0
        ? m.clean_never()
        : String(new Date(value).getUTCFullYear());
  return <td className={cx(CELL, !configured ? "text-xs text-muted" : stale ? "text-accent" : "text-soft")}>{text}</td>;
}

function Rating({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="text-muted">–</span>;
  return (
    <span
      className={cx(
        "inline-block min-w-11 rounded-[7px] py-1 text-center font-semibold",
        value < 5 ? "bg-danger/15 text-danger" : value >= 7 ? "bg-ok/15 text-ok" : "bg-chip text-chip-ink",
      )}
    >
      {value.toLocaleString(localeOf(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
    </span>
  );
}

const Quality = ({ season }: { season: CleanupSeason }) => (
  <td className={cx(CELL, "text-right text-soft")}>
    <span className="block">{season.quality ?? "–"}</span>
    <span className="block text-xs text-muted">{season.codec}</span>
  </td>
);

const Size = ({ bytes, largest }: { bytes: number; largest: number }) => (
  <td className={cx(CELL, "text-right")}>
    <span className="block font-semibold text-strong">{formatBytes(bytes, localeOf())}</span>
    <span aria-hidden="true" className="mt-1.5 block h-[5px] overflow-hidden rounded-[3px] bg-line-2">
      <span className="block h-full rounded-[3px] bg-info" style={{ width: `${Math.max(3, (bytes / largest) * 100)}%` }} />
    </span>
  </td>
);
