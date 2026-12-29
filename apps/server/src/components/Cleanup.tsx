/**
 * The tab "Clean up": every film of the library in one table. The column headers sort, several at once; ticking changes
 * no file, deleting goes through the preview.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CleanupConversions } from "~/components/CleanupConversions";
import { Deleted } from "~/components/CleanupDelete";
import { CleanupSeriesView } from "~/components/CleanupSeries";
import { ConvertDialog } from "~/components/ConvertDialog";
import { Button, buttonClass, Chip, cx, ErrorNote, Panel, Select } from "~/components/ui";
import { YearPicker } from "~/components/YearPicker";
import { getCleanup, keepFilms, unkeepFilms } from "~/functions/cleanup.functions";
import {
  type CleanupFilm,
  type CleanupSearch,
  type CleanupVersion,
  type Column,
  filmSize,
  filterFilms,
  hiddenFrom,
  leftOut,
  NOTES,
  type Note,
  nextSort,
  REMOVE_AT_ONCE,
  removeBatch,
  SHRINK_AT_ONCE,
  type Sorting,
  selectable,
  selection,
  shrinkBatch,
  sortFilms,
  sortingOf,
  sortParam,
  yearParam,
  yearsOf,
} from "~/lib/cleanup";
import { forget, type Parked, park, peek } from "~/lib/cleanup-return";
import { leftOutText } from "~/lib/cleanup-text";
import { localeOf } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { CleanupOverview } from "~/server/cleanup.server";

type Address = {
  /** Filters and sorting, as they stand in the address. */
  search: CleanupSearch;
  onSearch: (next: CleanupSearch) => void;
};

export function Cleanup(address: Address) {
  // For the one request the button asks for, not for every one after it
  const fresh = useRef(false);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ["cleanup"],
    queryFn: () => {
      const asked = fresh.current;
      fresh.current = false;
      return getCleanup({ data: { fresh: asked } });
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data?.busy ? 15_000 : false),
  });
  if (error) return <ErrorNote error={error} onRetry={() => void refetch()} />;
  if (!data) return <p className="m-0 text-sm text-muted">{m.gone_asking()}</p>;
  const askAgain = () => {
    fresh.current = true;
    void refetch();
  };
  return <Loaded data={data} {...address} onAskAgain={askAgain} asking={isFetching} />;
}

function warningText(warning: NonNullable<CleanupOverview["warning"]>): string {
  if (warning.kind === "newUsers") return m.clean_warnNewUsers({ names: warning.names.join(", ") });
  if (warning.kind === "unreachable") return m.clean_warnUnreachable();
  return warning.kind === "stale" ? m.clean_warnStale() : m.clean_warnUnconfirmed();
}

/** A row of the table: a film, or in "Duplicates" one of its versions under it. */
type Row = { key: string; film: CleanupFilm; version?: CleanupVersion; index?: number };

function Loaded({
  data,
  search,
  onSearch,
  onAskAgain,
  asking,
}: { data: CleanupOverview; onAskAgain: () => void; asking: boolean } & Address) {
  const locale = localeOf();
  const qc = useQueryClient();
  const { note } = search;
  const chosenYears = useMemo(() => yearsOf(search.year), [search.year]);
  const genre = search.genre ?? "";
  const sorting = useMemo(() => sortingOf(search.sort), [search.sort]);
  const series = search.kind === "series";
  const change = (next: CleanupSearch) => onSearch({ ...search, ...next });
  /** Set when coming back from a title page. */
  const [back] = useState(peek);
  useEffect(forget, []);
  /** Ticked versions, each with what the list said about its film when it was ticked. */
  const [ticks, setTicks] = useState<ReadonlyMap<number, string>>(() => back?.ticks ?? new Map());
  // Held here, so that looking at the films in between forgets nothing
  const [seasonTicks, setSeasonTicks] = useState<ReadonlyMap<string, string>>(() => back?.seasons ?? new Map());
  const [toggled, setToggled] = useState<ReadonlySet<number>>(() => back?.toggled ?? new Set());
  const [reviewing, setReviewing] = useState<{ id: number; versions: number[]; mark: string }[]>();
  /** The files the dialog for shrinking is open for. */
  const [converting, setConverting] = useState<{ fileIds: number[]; name: string }>();

  const hasKept = data.films.some((f) => f.kept);
  const notes = NOTES.filter((n) => (n === "kept" ? hasKept : n === "never" || n === "long" ? data.watchKnown : true));
  // What is no option (any more) does not stay chosen
  const chosenNote = note && notes.includes(note) ? note : undefined;
  const duplicates = chosenNote === "duplicate";
  const kept = chosenNote === "kept";

  const listed = useMemo(
    () => sortFilms(filterFilms(data.films, { genre: genre || undefined, years: chosenYears, note: chosenNote }), sorting, locale),
    [data.films, genre, chosenYears, chosenNote, sorting, locale],
  );
  const rows = useMemo(
    () =>
      listed.flatMap((film): Row[] => {
        const head = { key: String(film.id), film };
        if (!duplicates) return [head];
        return [head, ...film.versions.map((version, index) => ({ key: `${film.id}:${version.id}`, film, version, index }))];
      }),
    [listed, duplicates],
  );
  const genres = useMemo(
    () => [...new Set(data.films.flatMap((f) => f.genres))].sort((a, b) => a.localeCompare(b, locale)),
    [data.films, locale],
  );
  const years = useMemo(() => new Set(data.films.flatMap((f) => (f.year === null ? [] : [f.year]))), [data.films]);
  const largest = useMemo(() => data.films.reduce((max, f) => Math.max(max, filmSize(f)), 1), [data.films]);

  // Every ticked film counts, also those a filter hides right now; the listed ones first
  const pickable = useMemo(() => {
    const shown = new Set(listed.map((f) => f.id));
    return [...listed, ...data.films.filter((f) => !shown.has(f.id) && Boolean(f.kept) === kept)];
  }, [data.films, listed, kept]);
  const picked = selection(pickable, new Set(ticks.keys()));
  const hidden = hiddenFrom(picked.films, listed);
  const all = selectable(listed);
  /** Set once "select all" was asked for: what it left out is said then. */
  const [askedAll, setAskedAll] = useState(false);
  const skipped = askedAll ? leftOut(listed) : [];
  const allOn = all.length > 0 && all.every((f) => f.versions.every((v) => ticks.has(v.id)));
  const tick = (films: { film: CleanupFilm; versions: CleanupVersion[] }[], on: boolean) =>
    setTicks((before) => {
      const next = new Map(before);
      for (const { film, versions } of films)
        for (const v of versions)
          if (on) next.set(v.id, film.mark);
          else next.delete(v.id);
      return next;
    });
  const asked = () =>
    removing.films.map(({ film, versions }) => ({
      id: film.id,
      versions: versions.map((v) => v.id),
      mark: ticks.get(versions[0]!.id)!,
    }));
  const removing = removeBatch(picked.chosen);
  const shrinking = shrinkBatch(picked.chosen);
  const done = () => {
    setTicks(new Map());
    return qc.invalidateQueries({ queryKey: ["cleanup"] });
  };
  const keep = useMutation({ mutationFn: (ids: number[]) => keepFilms({ data: { ids } }), onSuccess: done });
  const unkeep = useMutation({ mutationFn: (ids: number[]) => unkeepFilms({ data: { ids } }), onSuccess: done });

  const size = (bytes: number) => formatBytes(bytes, locale);
  const num = (n: number) => n.toLocaleString(locale);
  const WORDS: Record<Column, Record<"asc" | "desc", () => string>> = {
    name: { asc: m.clean_orderNameAsc, desc: m.clean_orderNameDesc },
    rating: { asc: m.clean_orderRatingAsc, desc: m.clean_orderRatingDesc },
    meta: { asc: m.clean_orderMetaAsc, desc: m.clean_orderMetaDesc },
    quality: { asc: m.clean_orderQualityAsc, desc: m.clean_orderQualityDesc },
    size: { asc: m.clean_orderSizeAsc, desc: m.clean_orderSizeDesc },
  };
  const on = Object.entries(sorting) as [Column, "asc" | "desc"][];
  const words = on.map(([column, direction]) => WORDS[column][direction]()).join(" + ");
  const order = !on.length ? m.clean_orderNone() : sorting.name ? words : m.clean_orderTop({ words });

  const NOTE_NAMES: Record<Note, string> = {
    weak: m.clean_noteWeak(),
    duplicate: m.clean_noteDuplicate(),
    foreign: m.clean_noteForeign(),
    old: m.clean_noteOld(),
    never: m.clean_noteNever(),
    long: m.clean_noteLong(),
    kept: m.clean_noteKept(),
  };

  const summary = !picked.versions
    ? m.clean_nothing()
    : duplicates
      ? picked.whole.length
        ? picked.whole.length === 1
          ? m.clean_noneLeftOne({ name: picked.whole[0]!.title })
          : m.clean_noneLeft({ n: picked.whole.length })
        : picked.halves.length
          ? picked.halves.length === 1
            ? m.clean_noneWholeOne({ name: picked.halves[0]!.title })
            : m.clean_noneWhole({ n: picked.halves.length })
          : picked.chosen.some((c) => c.film.versions.length - c.versions.length > 1) || picked.chosen.length > 1
            ? m.clean_versionsOthers({ n: picked.versions })
            : m.clean_versionsOther({ n: picked.versions })
      : m.clean_selected({ count: picked.films.length, n: num(picked.films.length), size: size(picked.size) });
  const said = hidden ? `${summary}, ${m.clean_hidden({ n: num(hidden) })}` : summary;

  return (
    <div className="flex flex-col gap-4">
      {data.warning && (
        <Panel className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] text-accent sm:px-5">
          <span className="min-w-0 flex-grow basis-64">{warningText(data.warning)}</span>
          {data.warning.kind === "unreachable" && (
            <Button size="sm" disabled={asking} onClick={onAskAgain}>
              {m.clean_askAgain()}
            </Button>
          )}
          <Link to="/settings" search={{ tab: "refresh" }} className={buttonClass({ size: "sm" })}>
            {m.clean_toSettings()}
          </Link>
        </Panel>
      )}
      {!series && data.unmatched > 0 && <p className="m-0 text-[13px] text-accent">{m.clean_unmatched({ n: data.unmatched })}</p>}
      {series && data.unmatchedSeasons > 0 && (
        <p className="m-0 text-[13px] text-accent">{m.clean_unmatchedSeasons({ n: data.unmatchedSeasons })}</p>
      )}
      {!data.ratings && (
        <Panel className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] text-muted sm:px-5">
          <span className="min-w-0 flex-grow basis-64">{m.clean_noRatings()}</span>
          <Link to="/settings" className={buttonClass({ size: "sm" })}>
            {m.clean_toSettings()}
          </Link>
        </Panel>
      )}

      <CleanupConversions data={data} search={search} />

      <fieldset className="m-0 flex w-fit flex-wrap gap-1 rounded-[10px] border border-line-2 bg-panel p-1">
        <legend className="sr-only">{m.clean_kind()}</legend>
        {(
          [
            [undefined, m.clean_kindFilms(), data.films.filter((f) => !f.kept).length],
            ["series", m.clean_kindSeries(), data.series.filter((s) => s.seasons.some((x) => !x.kept)).length],
          ] as const
        ).map(([kind, label, n]) => (
          <button
            key={label}
            type="button"
            aria-pressed={search.kind === kind}
            // Notes and columns are the other table's own
            onClick={() =>
              search.kind !== kind && onSearch({ kind, genre: search.genre, year: search.year, note: undefined, sort: undefined })
            }
            className={cx(
              "min-h-11 cursor-pointer rounded-lg border px-3.5 text-[13px] font-medium",
              search.kind === kind ? "border-muted bg-chip text-strong" : "border-transparent bg-transparent text-muted hover:text-strong",
            )}
          >
            {label} <span className="opacity-75">{num(n)}</span>
          </button>
        ))}
      </fieldset>
      {series ? (
        <CleanupSeriesView
          data={data}
          search={search}
          onSearch={onSearch}
          back={back}
          ticks={seasonTicks}
          setTicks={setSeasonTicks}
          toggled={toggled}
          setToggled={setToggled}
          filmTicks={ticks}
        />
      ) : (
        <>
          <Deleted
            reviewing={reviewing}
            onClose={() => setReviewing(undefined)}
            listed={new Set(listed.map((f) => String(f.id)))}
            onDone={(keys) =>
              setTicks((before) => {
                const next = new Map(before);
                for (const f of data.films) if (keys.has(String(f.id))) for (const v of f.versions) next.delete(v.id);
                return next;
              })
            }
          />

          <Panel className="flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3 sm:px-5">
              <h2 aria-live="polite" className="m-0 text-lg font-semibold">
                {m.clean_head({ count: listed.length, n: num(listed.length), size: size(listed.reduce((n, f) => n + filmSize(f), 0)) })}
              </h2>
              <div className="flex-1 basis-60 text-[13px] text-soft">{order}</div>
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
                  value={chosenNote ?? ""}
                  onChange={(e) => {
                    const next = (e.target.value || undefined) as Note | undefined;
                    // Versions and whole films are ticked differently
                    if ((next === "duplicate") !== duplicates) setTicks(new Map());
                    change({ note: next });
                  }}
                  className="h-11"
                >
                  <option value="">{m.clean_noteAny()}</option>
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
              sorting={sorting}
              onSort={(column) => change({ sort: sortParam(nextSort(sorting, column)) })}
              search={search}
              back={back}
              others={{ seasons: seasonTicks, toggled }}
              ticks={ticks}
              largest={largest}
              duplicates={duplicates}
              note={chosenNote}
              allOn={allOn}
              onAll={(on) => {
                setAskedAll(on);
                tick(
                  (on ? all : listed).map((film) => ({ film, versions: film.versions })),
                  on,
                );
              }}
              onTick={(film, versions, on) => tick([{ film, versions }], on)}
            />
            {listed.length === 0 && <p className="m-0 border-t border-row px-4 py-4 text-[13px] text-muted sm:px-5">{m.clean_empty()}</p>}
          </Panel>

          <section
            aria-label={m.clean_selection()}
            // On a phone an empty bar would cover the list
            className={cx(
              "sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-btn-line bg-panel-2 px-4 py-3 shadow-md max-md:bottom-20",
              !picked.versions && "max-md:hidden",
            )}
          >
            <div aria-live="polite" className="min-w-0 text-[15px] font-semibold text-strong">
              {said}
              {skipped.length > 0 && (
                <div className="text-xs font-normal text-muted">{m.clean_leftOut({ list: leftOutText(skipped, locale) })}</div>
              )}
              {!kept && removing.more && (
                <div className="text-xs font-normal text-muted">{m.clean_firstRemove({ n: num(REMOVE_AT_ONCE) })}</div>
              )}
              {!kept && shrinking.more && (
                <div className="text-xs font-normal text-muted">{m.clean_firstShrink({ n: num(SHRINK_AT_ONCE) })}</div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {kept ? (
                <Button
                  className="h-11"
                  disabled={!picked.films.length || unkeep.isPending}
                  onClick={() => unkeep.mutate(picked.films.map((f) => f.id))}
                >
                  {m.clean_unkeep()}
                </Button>
              ) : (
                <>
                  {!duplicates && (
                    <Button
                      className="h-11"
                      disabled={!picked.films.length || keep.isPending}
                      onClick={() => keep.mutate(picked.films.map((f) => f.id))}
                    >
                      {m.gone_keep()}
                    </Button>
                  )}
                  <Button
                    className="h-11"
                    disabled={!shrinking.fileIds.length}
                    onClick={() =>
                      setConverting({
                        fileIds: shrinking.fileIds,
                        name: shrinking.films === 1 ? shrinking.name! : m.clean_films({ n: shrinking.films }),
                      })
                    }
                  >
                    {shrinking.savings ? m.clean_shrinkSize({ size: size(shrinking.savings) }) : m.clean_shrink()}
                  </Button>
                  <Button variant="accent" className="h-11" disabled={!picked.versions} onClick={() => setReviewing(asked())}>
                    {picked.versions ? m.clean_removeSize({ size: size(removing.size) }) : m.clean_remove()}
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
                // What waits now is left out the next time
                void qc.invalidateQueries({ queryKey: ["cleanup"] });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

const ESTIMATE = { film: 66, version: 52 };

function Table({
  search,
  back,
  others,
  rows,
  sorting,
  onSort,
  ticks,
  largest,
  duplicates,
  note,
  allOn,
  onAll,
  onTick,
}: {
  search: CleanupSearch;
  back: Parked | undefined;
  /** What the series view holds, to be kept on the way to a title page. */
  others: Pick<Parked, "seasons" | "toggled">;
  rows: Row[];
  sorting: Sorting;
  onSort: (column: Column) => void;
  ticks: ReadonlyMap<number, string>;
  largest: number;
  duplicates: boolean;
  note: Note | undefined;
  allOn: boolean;
  onAll: (on: boolean) => void;
  onTick: (film: CleanupFilm, versions: CleanupVersion[], on: boolean) => void;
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
    estimateSize: (i) => (rows[i]!.version ? ESTIMATE.version : ESTIMATE.film),
    getItemKey: (i) => rows[i]!.key,
    overscan: 12,
    scrollMargin: top,
  });
  const router = useRouter();
  // The film that was clicked stands where it stood
  const restored = useRef(!back);
  useEffect(() => {
    if (restored.current || !top || !rows.length) return;
    restored.current = true;
    const index = rows.findIndex((r) => r.film.id === back!.film);
    if (index < 0) return;
    virtual.scrollToIndex(index, { align: "start" });
    // Once the rows around it are drawn and measured
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const row = body.current?.querySelector(`[data-film="${back!.film}"]`);
        if (row) window.scrollBy(0, row.getBoundingClientRect().top - back!.top);
      }),
    );
  }, [back, top, rows, virtual]);
  const leave = (film: number, row: Element | null) => park({ ...others, ticks, film, top: row?.getBoundingClientRect().top ?? 0 }, router);
  const items = virtual.getVirtualItems();
  const before = items.length ? items[0]!.start - top : 0;
  const after = items.length ? virtual.getTotalSize() - (items.at(-1)!.end - top) : 0;
  const head = (column: Column, label: string, right = true) => {
    const direction = sorting[column];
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
        className="w-full min-w-[660px] table-fixed border-separate border-spacing-0 text-sm sm:min-w-[860px]"
        aria-rowcount={rows.length + 1}
      >
        <colgroup>
          <col className="w-14" />
          <col />
          <col className="w-[70px] sm:w-20" />
          <col className="w-[104px] sm:w-28" />
          <col className="w-24 sm:w-28" />
          <col className="w-24 sm:w-32" />
        </colgroup>
        <thead>
          <tr aria-rowindex={1}>
            <th scope="col" className="border-b border-line-2 p-0 pl-2 text-left">
              {!duplicates && (
                <label className="grid size-11 place-items-center">
                  <input type="checkbox" aria-label={m.clean_selectAll()} checked={allOn} onChange={(e) => onAll(e.target.checked)} />
                </label>
              )}
            </th>
            {head("name", m.clean_film(), false)}
            {head("rating", "IMDb")}
            {head("meta", "Metacritic")}
            {head("quality", m.clean_quality())}
            {head("size", m.clean_size())}
          </tr>
        </thead>
        <tbody ref={body}>
          {before > 0 && <Space height={before} />}
          {items.map((v) => {
            const row = rows[v.index]!;
            return (
              <TableRow
                key={row.key}
                row={row}
                measure={virtual.measureElement}
                index={v.index}
                ticks={ticks}
                largest={largest}
                duplicates={duplicates}
                note={note}
                onTick={onTick}
                search={search}
                onLeave={leave}
              />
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

function TableRow({
  row: { film, version, index: nth },
  measure,
  index,
  ticks,
  largest,
  duplicates,
  note,
  onTick,
  search,
  onLeave,
}: {
  search: CleanupSearch;
  onLeave: (film: number, row: Element | null) => void;
  row: Row;
  measure: (node: Element | null) => void;
  index: number;
  ticks: ReadonlyMap<number, string>;
  largest: number;
  duplicates: boolean;
  note: Note | undefined;
  onTick: (film: CleanupFilm, versions: CleanupVersion[], on: boolean) => void;
}) {
  const locale = localeOf();
  const name = film.year ? `${film.title} (${film.year})` : film.title;
  const own = version ? [version] : film.versions;
  const ticked = own.every((v) => ticks.has(v.id));
  const box = version ? true : !duplicates;
  const best = version ?? (duplicates ? undefined : film.versions[0]);
  const bytes = version ? version.size : filmSize(film);

  const hints = [
    film.weakFor && m.clean_hintWeak({ genre: film.weakFor }),
    film.duplicate && m.clean_hintDuplicate({ n: film.versions.length }),
    film.foreign && m.clean_hintForeign({ languages: film.foreign.map((l) => languageName(l, locale)).join(", ") }),
    note === "never" && m.clean_noteNever(),
    note === "long" && film.lastYear && m.clean_hintLong({ year: film.lastYear }),
    // The best there is: every version of it is
    !duplicates && film.versions[0]?.damaged && m.clean_damaged(),
    !duplicates && film.versions[0]?.incomplete && m.clean_incomplete(),
  ].filter(Boolean);
  // What protects a film, or speaks against ticking it blindly: set apart by a frame, not by colour alone
  const guards = [
    film.favorite && m.clean_hintFavorite(),
    film.recent && m.clean_hintRecent(),
    film.unsure && m.clean_hintUnsure(),
    film.undated && m.clean_hintUndated(),
    film.fresh && m.clean_hintFresh(),
    film.coming && m.clean_hintComing(),
  ].filter(Boolean) as string[];
  const sub = [
    film.genres[0],
    film.runtime ? m.clean_minutes({ n: film.runtime }) : undefined,
    film.part ? m.clean_part(film.part) : undefined,
  ].filter(Boolean);

  return (
    <tr
      ref={measure}
      data-index={index}
      data-film={version ? undefined : film.id}
      aria-rowindex={index + 2}
      className={cx(box && ticked && "bg-accent/10")}
    >
      <td className="border-b border-row py-1.5 pl-2">
        {box && (
          <label className="grid size-11 place-items-center">
            <input
              type="checkbox"
              aria-label={version ? m.clean_tickVersion({ name, n: nth! + 1 }) : m.clean_tick({ name })}
              checked={ticked}
              onChange={(e) => onTick(film, own, e.target.checked)}
            />
          </label>
        )}
      </td>
      <th scope="row" className={cx(CELL, "text-left font-normal")}>
        {version ? (
          <span className="block min-w-0 pl-12">
            <span className="block text-[15px] font-medium text-strong">{m.clean_version({ n: nth! + 1 })}</span>
            <span className="block text-[13px] text-muted">
              {[
                m.clean_sound({
                  languages: version.audio.length
                    ? version.audio.map((l) => (l === "und" ? m.clean_unknown() : languageName(l, locale))).join(", ")
                    : m.clean_unknown(),
                }),
                version.edition,
              ]
                .filter(Boolean)
                .join(" · ")}
              {version.damaged && <span className="text-accent"> · {m.clean_damaged()}</span>}
              {version.incomplete && <span className="text-accent"> · {m.clean_incomplete()}</span>}
            </span>
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-3">
            {film.poster ? (
              <img
                src={film.poster}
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
                params={{ titleId: String(film.id) }}
                // The way back leads here as it was
                search={{ from: "cleanup", ...search }}
                onClick={(e) => {
                  // A new tab leaves this page as it is
                  if (!(e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) onLeave(film.id, e.currentTarget.closest("tr"));
                }}
                className="inline-flex items-center text-[15px] leading-snug font-medium text-strong no-underline pointer-coarse:min-h-11"
              >
                {name}
              </Link>
              <span className="block text-[13px] text-muted">
                {sub.join(" · ")}
                {hints.length > 0 && (
                  <span className="text-accent">
                    {sub.length > 0 && " · "}
                    {hints.join(" · ")}
                  </span>
                )}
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
          </span>
        )}
      </th>
      <td className={cx(CELL, "text-right")}>
        {!version && (film.few ? <FewVotes {...film.few} /> : <Rating value={film.rating} digits={1} low={5} high={7} />)}
      </td>
      <td className={cx(CELL, "text-right")}>
        {!version && (film.critic ? <StoredRating {...film.critic} /> : <Rating value={film.meta} digits={0} low={40} high={61} />)}
      </td>
      <td className={cx(CELL, "text-right text-soft")}>
        {best && (
          <>
            <span className="block">{best.quality ?? "–"}</span>
            <span className="block text-xs text-muted">{best.codec}</span>
          </>
        )}
      </td>
      <td className={cx(CELL, "text-right")}>
        <span className="block font-semibold text-strong">{formatBytes(bytes, locale)}</span>
        <span aria-hidden="true" className="mt-1.5 block h-[5px] overflow-hidden rounded-[3px] bg-line-2">
          <span className="block h-full rounded-[3px] bg-info" style={{ width: `${Math.max(3, (bytes / largest) * 100)}%` }} />
        </span>
      </td>
    </tr>
  );
}

function Rating({ value, digits, low, high }: { value: number | undefined; digits: number; low: number; high: number }) {
  if (value === undefined) return <span className="text-muted">–</span>;
  return (
    <span
      className={cx(
        "inline-block min-w-11 rounded-[7px] py-1 text-center font-semibold",
        value < low ? "bg-danger/15 text-danger" : value >= high ? "bg-ok/15 text-ok" : "bg-chip text-chip-ink",
      )}
    >
      {value.toLocaleString(localeOf(), { minimumFractionDigits: digits, maximumFractionDigits: digits })}
    </span>
  );
}

/** A handful of votes: the number in plain grey, never as good or bad. */
function FewVotes({ rating, votes }: { rating: number; votes: number }) {
  const why = m.clean_fewVotes({ count: votes, n: votes.toLocaleString(localeOf()) });
  return (
    <span title={why} className="inline-block min-w-11 rounded-[7px] bg-chip py-1 text-center font-semibold text-chip-ink">
      {rating.toLocaleString(localeOf(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
      <span className="sr-only">, {why}</span>
    </span>
  );
}

const SERVERS = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" };

/** No Metascore: what the media server has stored, named as what it is. */
function StoredRating({ percent, server }: NonNullable<CleanupFilm["critic"]>) {
  const what = server === "plex" ? m.clean_criticTomatoes({ n: percent }) : m.clean_criticStored({ n: percent, source: SERVERS[server] });
  return (
    <span title={what} className="inline-block">
      <Rating value={percent} digits={0} low={40} high={61} />
      <span aria-hidden="true" className="block text-[11px] text-muted">
        {SERVERS[server]}
      </span>
      <span className="sr-only">{what}</span>
    </span>
  );
}
