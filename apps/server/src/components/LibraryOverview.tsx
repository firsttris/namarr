/** The overview of the library: the bar, and below it films and series, or the series of films. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Chip, chosen, LibraryBar, type ViewMode } from "~/components/LibraryBar";
import { LibraryFilmSeries } from "~/components/LibraryFilmSeries";
import { LetterColumn, LetterStrip, letterId } from "~/components/LibraryLetters";
import { LibraryTitles, type OverviewTitle } from "~/components/LibraryTitles";
import { Button, buttonClass, cx, ErrorNote, Panel, Select } from "~/components/ui";
import { checkLibrary } from "~/functions/check.functions";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import {
  affected,
  countsAreTelling,
  type Filtered,
  filteredSearch,
  HEALTH_FILTERS,
  type HealthFilter,
  languageName,
  OVERVIEW_FILTERS,
  type OverviewFilter,
} from "~/lib/library-health";
import {
  COLLECTION_SORTS,
  COLLECTION_STATES,
  type CollectionSort,
  type CollectionState,
  countTitles,
  type Kind,
  letterOf,
  narrowCollections,
  narrowTitles,
  sortCollections,
  sortTitles,
  stateOf,
  TITLE_SORTS,
  type TitleSort,
  withStatus,
} from "~/lib/library-list";
import { formatName } from "~/lib/library-savings";
import * as m from "~/paraglide/messages";

type Overview = Awaited<ReturnType<typeof getLibraryOverview>>;

const VIEW_STORAGE_KEY = "namarr.library.view";
const URL_AFTER_MS = 300;
const readViewMode = (): ViewMode => {
  try {
    const v = typeof window !== "undefined" ? window.localStorage.getItem(VIEW_STORAGE_KEY) : null;
    if (v === "poster" || v === "compact" || v === "list") return v;
  } catch {
    // ignore storage errors
  }
  return "poster";
};

/** Where the list stood when a title was opened from it; the way back through the title's page scrolls there. */
let parked: { list: string; top: number } | undefined;
const listKey = (search: Filtered) =>
  JSON.stringify(
    Object.entries(filteredSearch(search))
      .filter(([, v]) => v !== undefined)
      .sort(),
  );

export function LibraryOverview({
  titles,
  filmSeries,
  canSearch,
  inspection,
  titleLanguage,
  search,
  onChange: change,
  folders,
  scanning,
  checkJobId,
  autoScan,
  onOpenCheck,
}: {
  titles: OverviewTitle[];
  filmSeries: Overview["filmSeries"];
  canSearch: boolean;
  inspection: Overview["inspection"];
  /** What the titles are in: the language looked for first. */
  titleLanguage: string;
  /** In the address, so that it is still there after a look at one of the titles. */
  search: Filtered;
  onChange: (next: Partial<Filtered>) => void;
  folders: { path: string; check?: { status: string } | null }[];
  scanning: boolean;
  checkJobId?: number;
  autoScan: boolean;
  onOpenCheck: () => void;
}) {
  const { health, language = titleLanguage, format, genre, year, until } = search;
  const kind: Kind = search.kind ?? "all";
  const collections = kind === "collections";
  const [view, setView] = useState<ViewMode>(readViewMode);
  const rated = useMemo(() => titles.some((t) => t.rating !== undefined), [titles]);

  // Typing is ahead of the address, which follows after a moment: every card is a link that follows it
  const [query, setQuery] = useState(search.q ?? "");
  const sent = useRef(search.q ?? "");
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const commit = (next: string) => {
    clearTimeout(pending.current);
    pending.current = undefined;
    if (next === sent.current) return;
    sent.current = next;
    change({ q: next || undefined });
  };
  useEffect(() => {
    if ((search.q ?? "") === sent.current) return;
    clearTimeout(pending.current);
    sent.current = search.q ?? "";
    setQuery(sent.current);
  }, [search.q]);
  useEffect(() => () => clearTimeout(pending.current), []);
  const type = (next: string) => {
    setQuery(next);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => commit(next), URL_AFTER_MS);
  };
  const q = useDeferredValue(query);

  const changeView = (next: ViewMode) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const titleSorts = TITLE_SORTS.filter((s) => s !== "rating" || rated);
  const titleSort: TitleSort = titleSorts.find((s) => s === search.sort) ?? "az";
  const collectionSort: CollectionSort = COLLECTION_SORTS.find((s) => s === search.sort) ?? "az";
  const status: OverviewFilter = OVERVIEW_FILTERS.find((s) => s === search.filter) ?? "all";
  const state: CollectionState = COLLECTION_STATES.find((s) => s === search.filter) ?? "incomplete";

  const genresByTitle = useMemo(() => new Map(titles.flatMap((t) => (t.genres ? [[t.id, t.genres] as const] : []))), [titles]);
  const narrowed = useMemo(
    () =>
      narrowTitles(titles, {
        q,
        kind,
        genre,
        year,
        until,
        format,
        affects: health ? (t) => affected(t.health, health, language) > 0 : undefined,
        language: titleLanguage,
      }),
    [titles, q, kind, genre, year, until, format, health, language, titleLanguage],
  );
  const listed = useMemo(
    () => sortTitles(withStatus(narrowed, status, Boolean(format)), titleSort, titleLanguage),
    [narrowed, status, format, titleSort, titleLanguage],
  );
  const series = useMemo(
    () => narrowCollections(filmSeries, { q, genre, year, until }, genresByTitle),
    [filmSeries, q, genre, year, until, genresByTitle],
  );
  const listedSeries = useMemo(
    () =>
      sortCollections(
        series.filter((s) => stateOf(s) === state),
        collectionSort,
        titleLanguage,
      ),
    [series, state, collectionSort, titleLanguage],
  );

  // What a letter leads to: the first of each, in the order shown
  const firstByLetter = useMemo(() => {
    const first = new Map<string, number>();
    listed.forEach((t) => {
      const letter = letterOf(t.title, titleLanguage);
      if (!first.has(letter)) first.set(letter, t.id);
    });
    return first;
  }, [listed, titleLanguage]);
  const firstSeriesByLetter = useMemo(() => {
    const first = new Map<string, string>();
    for (const s of listedSeries) {
      const letter = letterOf(s.name, titleLanguage);
      if (!first.has(letter)) first.set(letter, s.id);
    }
    return first;
  }, [listedSeries, titleLanguage]);
  const letters = useMemo(
    () => new Set((collections ? firstSeriesByLetter : firstByLetter).keys()),
    [collections, firstByLetter, firstSeriesByLetter],
  );

  // Letters only stand together in their own order: sort first, then jump
  const [jump, setJump] = useState<string>();
  const sortedByName = (collections ? collectionSort : titleSort) === "az";
  useEffect(() => {
    if (!jump || !sortedByName) return;
    document.getElementById(letterId(jump))?.scrollIntoView({ behavior: "smooth", block: "start" });
    setJump(undefined);
  }, [jump, sortedByName]);
  const pickLetter = (letter: string) => {
    setJump(letter);
    if (!sortedByName) change({ sort: undefined });
  };

  // With what is typed, and new only when something else of it is: each card is drawn anew with it
  const { q: _typed, ...others } = filteredSearch(search);
  const linkKey = JSON.stringify({ ...others, q: q || undefined });
  const link = useMemo(() => JSON.parse(linkKey) as Filtered, [linkKey]);
  const linkRef = useRef(link);
  linkRef.current = link;
  const park = useRef(() => {
    parked = { list: listKey(linkRef.current), top: window.scrollY };
  }).current;
  useLayoutEffect(() => {
    if (parked && parked.list === listKey(linkRef.current)) window.scrollTo(0, parked.top);
    parked = undefined;
  }, []);

  const locale = localeOf();
  const nameOf = (code: string) => languageName(code, locale);

  const qc = useQueryClient();
  const rescan = useMutation({
    mutationFn: async () => {
      const busy = (status: string) => ["pending", "scanning", "matching", "previewing"].includes(status);
      for (const f of folders.filter((f) => !busy(f.check?.status ?? ""))) await checkLibrary({ data: { path: f.path } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["library"] });
      qc.invalidateQueries({ queryKey: ["library", "overview"] });
    },
  });

  if (titles.length === 0) {
    return (
      <Panel className="flex flex-wrap items-center gap-3 px-5 py-5 text-sm text-muted">
        <span className="flex-grow">{m.library_overviewEmpty()}</span>
        <Button onClick={onOpenCheck}>{m.library_tabCheck()}</Button>
      </Panel>
    );
  }

  const HEALTH_NAMES: Record<HealthFilter, string> = {
    audio: m.library_healthAudio({ language: nameOf(language) }),
    subtitles: m.library_healthSubtitles({ language: nameOf(language) }),
    untagged: m.library_healthUntagged(),
    lowres: m.library_healthLowRes(),
    damaged: m.library_healthDamaged(),
  };
  // Before the files were looked into a number, above all a 0, would say too much. The resolution is in the name, too.
  const checked = countsAreTelling(inspection, titles);
  const partly = !inspection.running && titles.some((t) => t.health.inspected < t.fileCount);
  const own = titles.filter((t) => t.ignored === (status === "ignored") && (kind === "all" || t.kind === kind));
  const healthLabel = (id: HealthFilter): string =>
    !checked && id !== "lowres"
      ? HEALTH_NAMES[id]
      : `${HEALTH_NAMES[id]} (${own.filter((t) => affected(t.health, id, language) > 0).length})`;

  const languages = () =>
    [
      ...new Set([
        titleLanguage,
        language,
        ...titles.flatMap((t) => [...t.health.audio, ...t.health.subtitles]).flatMap((s) => s.languages),
      ]),
    ]
      .filter((l) => l !== "und")
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
  const formats = [...new Set([...titles.flatMap((t) => t.health.formats.map((f) => f.codec)), ...(format ? [format] : [])])]
    .filter(Boolean)
    .sort((a, b) => formatName(a).localeCompare(formatName(b), locale));

  const ofKind = titles.filter((t) => kind === "all" || kind === "collections" || t.kind === kind);
  // Only what occurs, and what is chosen
  const genres = [
    ...new Set([
      ...(collections
        ? filmSeries.flatMap((s) => s.films.flatMap((f) => (f.titleId ? (genresByTitle.get(f.titleId) ?? []) : [])))
        : ofKind.flatMap((t) => t.genres ?? [])),
      ...(genre ? [genre] : []),
    ]),
  ].sort((a, b) => a.localeCompare(b, locale));
  const years = new Set(
    (collections ? filmSeries.flatMap((s) => s.films.map((f) => f.year)) : ofKind.map((t) => t.year)).flatMap((y) => (y ? [y] : [])),
  );

  const kinds = [
    { id: "all" as const, label: m.library_kindAll(), count: titles.length },
    { id: "movie" as const, label: m.library_kindMovies(), count: titles.filter((t) => t.kind === "movie").length },
    { id: "series" as const, label: m.library_kindSeries(), count: titles.filter((t) => t.kind === "series").length },
    { id: "collections" as const, label: m.library_kindCollections(), count: filmSeries.length },
  ];
  const changeKind = (next: Kind) => {
    const crosses = (next === "collections") !== collections;
    change({ kind: next === "all" ? undefined : next, ...(crosses ? { filter: undefined, sort: undefined } : {}) });
  };

  const counts = countTitles(narrowed, Boolean(format));
  // Room for the largest number each can get, so that none moves the others
  const most = { ...countTitles(titles, Boolean(format)), all: titles.length };
  const STATUS_NAMES: Record<OverviewFilter, string> = {
    all: m.library_filterAll(),
    incomplete: m.library_filterIncomplete(),
    duplicates: m.library_filterDuplicates(),
    wrong: m.library_filterWrong(),
    ignored: m.library_filterIgnored(),
  };
  const STATE_NAMES: Record<CollectionState, string> = {
    incomplete: m.library_filterIncomplete(),
    complete: m.library_collectionComplete(),
    ignored: m.library_filterIgnored(),
  };
  const states = collections
    ? COLLECTION_STATES.map((id) => ({
        id,
        label: STATE_NAMES[id],
        count: series.filter((s) => stateOf(s) === id).length,
        width: filmSeries.length,
      }))
    : OVERVIEW_FILTERS.map((id) => ({ id, label: STATUS_NAMES[id], count: most[id] > 0 ? counts[id] : undefined, width: most[id] }));

  const SORT_NAMES: Record<TitleSort | CollectionSort, string> = {
    az: m.library_sortAlpha(),
    year: m.library_sortYear(),
    added: m.library_sortAdded(),
    rating: m.library_sortRating(),
    issues: m.library_sortIssues(),
    near: m.library_sortNear(),
    newest: m.library_sortNewest(),
  };
  const sorts = (collections ? COLLECTION_SORTS : titleSorts).map((id) => ({ id, label: SORT_NAMES[id] }));

  const chips: Chip[] = [
    ...(query.trim()
      ? [
          {
            name: m.library_chipSearch({ query: query.trim() }),
            remove: () => {
              setQuery("");
              commit("");
            },
          },
        ]
      : []),
    ...(genre ? [{ name: genre, remove: () => change({ genre: undefined }) }] : []),
    ...(year === undefined
      ? []
      : [
          {
            name: until && until !== year ? m.library_yearSpan({ from: String(year), to: String(until) }) : String(year),
            remove: () => change({ year: undefined, until: undefined }),
          },
        ]),
    ...(health && !collections ? [{ name: HEALTH_NAMES[health], remove: () => change({ health: undefined, language: undefined }) }] : []),
    ...(format && !collections ? [{ name: formatName(format), remove: () => change({ format: undefined }) }] : []),
  ];
  const clear = () => {
    clearTimeout(pending.current);
    setQuery("");
    sent.current = "";
    const all = { q: undefined, genre: undefined, year: undefined, until: undefined };
    change(collections ? all : { ...all, health: undefined, language: undefined, format: undefined });
  };
  const shown = collections ? listedSeries.length : listed.length;

  return (
    <div className="flex flex-col gap-4">
      <LibraryBar
        placeholder={collections ? m.library_searchCollections() : m.library_searchTitles()}
        query={query}
        onQuery={type}
        // Before a title is opened from the list, the address is up to date
        onQueryLeft={() => pending.current && commit(query)}
        view={view}
        onView={changeView}
        kinds={kinds}
        kind={kind}
        onKind={changeKind}
        genres={genres}
        genre={genre ?? ""}
        onGenre={(next) => change({ genre: next || undefined })}
        years={years}
        period={{ year, until }}
        onPeriod={(next) => change({ year: next.year, until: next.until })}
        fileFilters={
          collections ? undefined : (
            <>
              <Select
                aria-label={m.library_healthFilter()}
                title={health && healthLabel(health)}
                className={cx("w-40 flex-grow sm:w-48 sm:flex-grow-0", chosen(Boolean(health)))}
                value={health ?? ""}
                onChange={(e) => change({ health: (e.target.value || undefined) as HealthFilter | undefined })}
              >
                <option value="">{m.library_healthAny()}</option>
                {HEALTH_FILTERS.map((id) => (
                  <option key={id} value={id}>
                    {healthLabel(id)}
                  </option>
                ))}
              </Select>
              {(health === "audio" || health === "subtitles") && (
                <Select aria-label={m.library_healthLanguage()} value={language} onChange={(e) => change({ language: e.target.value })}>
                  {languages().map((l) => (
                    <option key={l} value={l}>
                      {nameOf(l)}
                    </option>
                  ))}
                </Select>
              )}
              {formats.length > 0 && (
                <Select
                  aria-label={m.library_filterFormat()}
                  className={cx("w-36 flex-grow sm:flex-grow-0", chosen(Boolean(format)))}
                  value={format ?? ""}
                  onChange={(e) => change({ format: e.target.value || undefined })}
                >
                  <option value="">{m.library_formatAny()}</option>
                  {formats.map((f) => (
                    <option key={f} value={f}>
                      {formatName(f)}
                    </option>
                  ))}
                </Select>
              )}
            </>
          )
        }
        aside={
          folders.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:ml-auto">
              {!autoScan && (
                <p className="m-0 text-xs text-muted">
                  {m.library_autoScanOff()} ·{" "}
                  <Link
                    to="/settings"
                    search={{ tab: "folders" }}
                    aria-label={`${m.library_autoScanSet()}: ${m.settings_libraryScanHours()}`}
                    className="inline-flex items-center text-muted underline underline-offset-2 hover:text-strong pointer-coarse:min-h-11 pointer-coarse:px-1"
                  >
                    {m.library_autoScanSet()}
                  </Link>
                </p>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="min-w-28"
                disabled={scanning || rescan.isPending}
                onClick={() => rescan.mutate()}
              >
                {scanning || rescan.isPending ? m.library_rescanning() : m.library_rescan()}
              </Button>
            </div>
          )
        }
        states={states}
        state={collections ? state : status}
        onState={(next) => change({ filter: next === (collections ? "incomplete" : "all") ? undefined : (next as Filtered["filter"]) })}
        sorts={sorts}
        sort={collections ? collectionSort : titleSort}
        onSort={(next) => change({ sort: next === "az" ? undefined : next })}
        chips={chips}
        result={
          collections
            ? m.library_resultCollections({ count: shown, n: num(shown, locale) })
            : m.library_resultTitles({ count: shown, n: num(shown, locale) })
        }
        onClear={clear}
      />

      {!collections && (health || inspection.running || !inspection.available) && (
        <p className="m-0 text-[13px] text-muted">
          {health && (
            <span>
              {m.library_healthHint()}
              {(health === "audio" || health === "subtitles") && ` ${m.library_healthHintLanguage()}`}
              {inspection.available && partly && ` ${m.library_healthUnchecked()}`}{" "}
            </span>
          )}
          {inspection.running && inspection.total > 0 && (
            <span>{m.library_inspecting({ done: num(inspection.done, locale), total: num(inspection.total, locale) })} </span>
          )}
          {!inspection.available && <span className="text-accent">{m.library_inspectNoProbe()}</span>}
        </p>
      )}

      <ErrorNote error={rescan.error} />

      {!collections && (health === "lowres" || health === "audio" || health === "damaged") && (
        <p className="m-0 text-[13px] text-muted">
          <Link
            to="/library"
            search={{
              tab: "upgrade",
              wanted: health === "audio" ? language : undefined,
              reason: health === "lowres" ? "resolution" : health === "audio" ? "language" : "damaged",
            }}
          >
            {m.upgrade_fromHealth()}
          </Link>
        </p>
      )}

      {!collections && status === "wrong" && counts.wrong > 0 && checkJobId && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="text-muted">{m.library_wrongHint()}</span>
          <Link to="/rename" search={{ job: checkJobId }} className={buttonClass({ variant: "accent", size: "sm" })}>
            {m.library_fixWrongNames()}
          </Link>
        </Panel>
      )}

      {shown > 0 && <LetterStrip letters={letters} onPick={pickLetter} />}

      <div className="relative flex items-start gap-3">
        <div className="min-w-0 flex-grow">
          {collections ? (
            <LibraryFilmSeries
              series={listedSeries}
              total={filmSeries.length}
              ignored={filmSeries.filter((s) => s.ignored).length}
              state={state}
              filtered={chips.length > 0}
              view={view}
              canSearch={canSearch}
              firstByLetter={firstSeriesByLetter}
              language={titleLanguage}
              onOpen={park}
              link={link}
            />
          ) : listed.length === 0 ? (
            <Panel className="px-5 py-6 text-center text-sm text-muted">{m.library_noMatches()}</Panel>
          ) : (
            <LibraryTitles
              titles={listed}
              view={view}
              firstIdByLetter={firstByLetter}
              language={titleLanguage}
              link={link}
              onOpen={park}
              health={health}
              soundLanguage={language}
              format={format}
              rated={rated}
            />
          )}
        </div>
        {shown > 0 && <LetterColumn letters={letters} onPick={pickLetter} />}
      </div>
    </div>
  );
}
