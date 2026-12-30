/** The overview of the library: the bar, and below it films and series, or the series of films. */
import { Link } from "@tanstack/react-router";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Chip, chosen, FilterField, LibraryBar, type LibraryHead, type ViewMode } from "~/components/LibraryBar";
import { LibraryFilmSeries } from "~/components/LibraryFilmSeries";
import { LetterColumn, LetterStrip, showLetter } from "~/components/LibraryLetters";
import { LibraryMusic } from "~/components/LibraryMusic";
import type { Folder, Refresh } from "~/components/LibraryRefresh";
import { LibraryTitles, type OverviewTitle } from "~/components/LibraryTitles";
import { Button, buttonClass, cx, Panel, Select } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { choiceCounts, chosenKind, genresByTitle, listedSeries, listedTitles, type Selection } from "~/lib/library-counts";
import {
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
  KINDS,
  type Kind,
  letterOf,
  sortCollections,
  sortTitles,
  TITLE_SORTS,
  type TitleSort,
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
  albums,
  canSearch,
  inspection,
  titleLanguage,
  search,
  onChange: change,
  folders,
  refresh,
  head,
}: {
  titles: OverviewTitle[];
  filmSeries: Overview["filmSeries"];
  albums: Overview["albums"];
  canSearch: boolean;
  inspection: Overview["inspection"];
  /** What the titles are in: the language looked for first. */
  titleLanguage: string;
  /** In the address, so that it is still there after a look at one of the titles. */
  search: Filtered;
  onChange: (next: Partial<Filtered>) => void;
  folders: Folder[];
  refresh: Refresh;
  head: LibraryHead;
}) {
  const { health, language = titleLanguage, format, topic: genre, since: year, until } = search;
  // Without albums there is no such kind; with nothing but albums it is the one to start with
  const hasMusic = albums.length > 0;
  const chosenShow = search.show === "music" && !hasMusic ? undefined : search.show;
  const onlyMusic = hasMusic && titles.length === 0;
  const kind: Kind = chosenShow ?? (onlyMusic ? "music" : "all");
  const collections = kind === "collections";
  const [view, setView] = useState<ViewMode>(readViewMode);
  const rated = useMemo(() => titles.some((t) => t.rating !== undefined), [titles]);

  // Typing is ahead of the address, which follows after a moment: every card is a link that follows it
  const [query, setQuery] = useState(search.find ?? "");
  const sent = useRef(search.find ?? "");
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const commit = (next: string) => {
    clearTimeout(pending.current);
    pending.current = undefined;
    if (next === sent.current) return;
    sent.current = next;
    change({ find: next || undefined });
  };
  useEffect(() => {
    if ((search.find ?? "") === sent.current) return;
    clearTimeout(pending.current);
    sent.current = search.find ?? "";
    setQuery(sent.current);
  }, [search.find]);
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
  const titleSort: TitleSort = titleSorts.find((s) => s === search.rank) ?? "az";
  const collectionSort: CollectionSort = COLLECTION_SORTS.find((s) => s === search.rank) ?? "az";
  const status: OverviewFilter = OVERVIEW_FILTERS.find((s) => s === search.filter) ?? "all";
  const state: CollectionState = COLLECTION_STATES.find((s) => s === search.filter) ?? "incomplete";

  const library = useMemo(() => ({ titles, series: filmSeries }), [titles, filmSeries]);
  const selection = useMemo<Selection>(
    () => ({
      show: chosenShow,
      filter: search.filter,
      topic: genre,
      since: year,
      until,
      health,
      language,
      format,
      find: q,
      titleLanguage,
    }),
    [chosenShow, search.filter, genre, year, until, health, language, format, q, titleLanguage],
  );
  const listed = useMemo(
    () => sortTitles(listedTitles(library, selection), titleSort, titleLanguage),
    [library, selection, titleSort, titleLanguage],
  );
  const listedFilmSeries = useMemo(
    () => sortCollections(listedSeries(library, selection), collectionSort, titleLanguage),
    [library, selection, collectionSort, titleLanguage],
  );
  const counts = useMemo(() => choiceCounts(library, selection), [library, selection]);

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
    for (const s of listedFilmSeries) {
      const letter = letterOf(s.name, titleLanguage);
      if (!first.has(letter)) first.set(letter, s.id);
    }
    return first;
  }, [listedFilmSeries, titleLanguage]);
  const letters = useMemo(
    () => new Set((collections ? firstSeriesByLetter : firstByLetter).keys()),
    [collections, firstByLetter, firstSeriesByLetter],
  );

  // Letters only stand together in their own order: sort first, then jump
  const [jump, setJump] = useState<string>();
  const sortedByName = (collections ? collectionSort : titleSort) === "az";
  useEffect(() => {
    if (!jump || !sortedByName) return;
    showLetter(jump);
    setJump(undefined);
  }, [jump, sortedByName]);
  const pickLetter = (letter: string) => {
    setJump(letter);
    if (!sortedByName) change({ rank: undefined });
  };

  // With what is typed, and new only when something else of it is: each card is drawn anew with it
  const { find: _typed, ...others } = filteredSearch(search);
  const linkKey = JSON.stringify({ ...others, find: q || undefined });
  const link = useMemo(() => JSON.parse(linkKey) as Filtered, [linkKey]);
  const changeRef = useRef(change);
  changeRef.current = change;
  const linkRef = useRef(link);
  linkRef.current = link;
  const park = useRef(() => {
    parked = { list: listKey(linkRef.current), top: window.scrollY };
  }).current;
  useLayoutEffect(() => {
    if (parked && parked.list === listKey(linkRef.current)) window.scrollTo(0, parked.top);
    parked = undefined;
  }, []);

  // Of a list column; one and the same function, so that the tiles are not drawn anew with it
  const sortBy = useCallback((next: TitleSort) => changeRef.current({ rank: next === "az" ? undefined : next }), []);

  const locale = localeOf();
  const nameOf = (code: string) => languageName(code, locale);

  /** No film or series yet. */
  const nothing = () => (
    <Panel className="flex flex-wrap items-center gap-3 px-5 py-5 text-sm text-muted">
      <span className="flex-grow">{folders.length ? m.library_overviewEmpty() : m.library_noFolders()}</span>
      <Link to="/settings" search={{ tab: "folders" }} className={buttonClass()}>
        {m.library_addFolder()}
      </Link>
      {folders.length > 0 && (
        <Button variant="accent" disabled={refresh.busy} onClick={() => refresh.start()}>
          {m.library_readFirst()}
        </Button>
      )}
    </Panel>
  );
  if (titles.length === 0 && !hasMusic)
    return (
      <>
        <div className="flex items-center gap-3.5">{head.title}</div>
        {head.notice}
        {nothing()}
      </>
    );
  /** Folders whose last check found names the format would change. */
  const toFix = folders.filter((f) => (f.done?.wrong ?? 0) > 0);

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
  const healthLabel = (id: HealthFilter): string =>
    !checked && id !== "lowres" ? HEALTH_NAMES[id] : `${HEALTH_NAMES[id]} (${counts.health[id]})`;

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
        ? filmSeries.flatMap((s) => s.films.flatMap((f) => (f.titleId ? (genresByTitle(titles).get(f.titleId) ?? []) : [])))
        : ofKind.flatMap((t) => t.genres ?? [])),
      ...(genre ? [genre] : []),
    ]),
  ].sort((a, b) => a.localeCompare(b, locale));
  const years = new Set(
    (collections ? filmSeries.flatMap((s) => s.films.map((f) => f.year)) : ofKind.map((t) => t.year)).flatMap((y) => (y ? [y] : [])),
  );

  const kindNames: Record<Kind, string> = {
    all: m.library_kindAll(),
    movie: m.library_kindMovies(),
    series: m.library_kindSeries(),
    collections: m.library_kindCollections(),
    music: m.library_kindMusic(),
  };
  const musicCount = albums.filter((a) => !a.ignored).length;
  const kinds = KINDS.filter((id) => id !== "music" || hasMusic).map((id) => ({
    id,
    label: kindNames[id],
    count: id === "music" ? musicCount : counts.kinds[id],
    width: id === "music" ? albums.length : id === "collections" ? filmSeries.length : titles.length,
  }));
  const changeKind = (next: Kind) => {
    const then = chosenKind({ ...search, show: kind === "all" ? undefined : kind }, next);
    change({
      // Chosen by hand it stays, where nothing chosen would mean the albums
      show: then.show ?? (onlyMusic ? "all" : undefined),
      filter: then.filter,
      rank: then.rank,
      topic: then.topic,
      health: then.health,
      language: then.language,
      format: then.format,
      lack: then.lack,
    });
  };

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
    all: m.library_filterAll(),
    incomplete: m.library_filterIncomplete(),
    complete: m.library_collectionComplete(),
    ignored: m.library_filterIgnored(),
  };
  const states = collections
    ? COLLECTION_STATES.map((id) => ({ id, label: STATE_NAMES[id], count: counts.states[id], width: filmSeries.length }))
    : OVERVIEW_FILTERS.map((id) => ({
        id,
        label: STATUS_NAMES[id],
        count: most[id] > 0 ? counts.states[id] : undefined,
        width: most[id],
      }));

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
    ...(genre ? [{ name: genre, remove: () => change({ topic: undefined }) }] : []),
    ...(year === undefined
      ? []
      : [
          {
            name: until && until !== year ? m.clean_yearSpan({ from: year, to: until }) : String(year),
            remove: () => change({ since: undefined, until: undefined }),
          },
        ]),
    ...(health && !collections
      ? [
          {
            name: HEALTH_NAMES[health],
            count: checked || health === "lowres" ? counts.health[health] : undefined,
            remove: () => change({ health: undefined, language: undefined }),
          },
        ]
      : []),
    ...(format && !collections ? [{ name: formatName(format), remove: () => change({ format: undefined }) }] : []),
  ];
  const clearQuery = () => {
    clearTimeout(pending.current);
    setQuery("");
    sent.current = "";
    change({ find: undefined });
  };
  if (kind === "music") {
    return (
      <LibraryMusic
        albums={albums}
        search={search}
        head={head}
        query={query}
        appliedQuery={q}
        onQuery={type}
        onQueryLeft={() => pending.current && commit(query)}
        onClearQuery={clearQuery}
        view={view}
        onView={changeView}
        kinds={kinds}
        onKind={changeKind}
        onChange={change}
        link={link}
        onOpen={park}
        language={titleLanguage}
        folders={folders}
      />
    );
  }

  const clear = () => {
    clearTimeout(pending.current);
    setQuery("");
    sent.current = "";
    // Typed, so that a name that is not of this address does not pass
    const all: Partial<Filtered> = { find: undefined, topic: undefined, since: undefined, until: undefined };
    change(
      collections ? { ...all, filter: "all" } : { ...all, filter: undefined, health: undefined, language: undefined, format: undefined },
    );
  };
  const shown = collections ? listedFilmSeries.length : listed.length;

  return (
    <div className="flex flex-col gap-4">
      <LibraryBar
        head={head}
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
        onGenre={(next) => change({ topic: next || undefined })}
        years={years}
        period={{ year, until }}
        onPeriod={(next) => change({ since: next.year, until: next.until })}
        fileFilters={
          collections ? undefined : (
            <>
              <FilterField label={m.library_fieldState()}>
                <Select
                  aria-label={m.library_healthFilter()}
                  title={health && healthLabel(health)}
                  className={cx("w-full", chosen(Boolean(health)))}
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
              </FilterField>
              {(health === "audio" || health === "subtitles") && (
                <FilterField label={m.library_healthLanguage()}>
                  <Select
                    aria-label={m.library_healthLanguage()}
                    className="w-full"
                    value={language}
                    onChange={(e) => change({ language: e.target.value })}
                  >
                    {languages().map((l) => (
                      <option key={l} value={l}>
                        {nameOf(l)}
                      </option>
                    ))}
                  </Select>
                </FilterField>
              )}
              {formats.length > 0 && (
                <FilterField label={m.library_filterFormat()}>
                  <Select
                    aria-label={m.library_filterFormat()}
                    className={cx("w-full", chosen(Boolean(format)))}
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
                </FilterField>
              )}
            </>
          )
        }
        states={states}
        state={collections ? state : status}
        onState={(next) => change({ filter: next === (collections ? "incomplete" : "all") ? undefined : (next as Filtered["filter"]) })}
        stateCounted={collections || most[status] > 0}
        sorts={sorts}
        sort={collections ? collectionSort : titleSort}
        onSort={(next) => change({ rank: next === "az" ? undefined : next })}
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

      {!collections && status === "wrong" && (counts.states.wrong ?? 0) > 0 && toFix.length > 0 && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="text-muted">{m.library_wrongHint()}</span>
          <span className="flex flex-wrap gap-2">
            {toFix.map((f) => (
              <Link key={f.path} to="/rename" search={{ job: f.done!.jobId }} className={buttonClass({ variant: "accent", size: "sm" })}>
                {toFix.length > 1 ? m.library_fixWrongNamesIn({ name: f.name }) : m.library_fixWrongNames()}
              </Link>
            ))}
          </span>
        </Panel>
      )}

      {shown > 0 && <LetterStrip letters={letters} onPick={pickLetter} />}

      <div className="relative flex items-start gap-3">
        <div className="min-w-0 flex-grow">
          {collections ? (
            <LibraryFilmSeries
              series={listedFilmSeries}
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
          ) : titles.length === 0 ? (
            nothing()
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
              sort={titleSort}
              onSort={sortBy}
            />
          )}
        </div>
        {shown > 0 && <LetterColumn letters={letters} onPick={pickLetter} />}
      </div>
    </div>
  );
}
