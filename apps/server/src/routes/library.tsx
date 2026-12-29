import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { isAnalyzing } from "~/components/AnalysisProgress";
import { LibraryFilmSeries } from "~/components/LibraryFilmSeries";
import { type Folder, type Refresh, RefreshHeader, RefreshLine, useRefresh } from "~/components/LibraryRefresh";
import { LibraryStorage } from "~/components/LibraryStorage";
import { LibraryTrash } from "~/components/LibraryTrash";
import { LibraryUpcoming } from "~/components/LibraryUpcoming";
import { LibraryUpgrade } from "~/components/LibraryUpgrade";
import { SortOut } from "~/components/SortOut";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import {
  Button,
  buttonClass,
  cx,
  ErrorNote,
  inputClass,
  PageHeader,
  Panel,
  Select,
  segmentClass,
  segmentGroupClass,
  tileStyle,
} from "~/components/ui";
import { getLibrary } from "~/functions/check.functions";
import {
  getLibraryOverview,
  getQuasarrDownloadsFn,
  removeQuasarrDownloadFn,
  retryQuasarrDownloadFn,
} from "~/functions/collection.functions";
import { type UpcomingSearch, upcomingSearch } from "~/lib/calendar";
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
  type OverviewFilter,
} from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { type Space, searchSpace } from "~/lib/library-space";
import { type Search, searchEnum, searchString } from "~/lib/search";
import { FILTERS, type Filter } from "~/lib/sortout";
import { type UpgradeSearch, upgradeSearch } from "~/lib/upgrade";
import * as m from "~/paraglide/messages";

const LIBRARY_TABS = ["overview", "upgrade", "upcoming", "series", "storage", "gone", "trash", "downloads"] as const;
type LibraryTab = (typeof LIBRARY_TABS)[number];
// "check": old links to the tab that is gone now
const searchLibraryTab = searchEnum([...LIBRARY_TABS, "check"] as const);
const searchSortFilter = searchEnum(FILTERS);

export const Route = createFileRoute("/library")({
  validateSearch: (
    s: Search,
  ): Filtered & UpcomingSearch & UpgradeSearch & { folder?: string; tab?: LibraryTab | "check"; space?: Space; gone?: Filter } => ({
    gone: searchSortFilter(s.gone),
    space: searchSpace(s.space),
    folder: searchString(s.folder),
    tab: searchLibraryTab(s.tab),
    ...filteredSearch(s),
    ...upcomingSearch(s),
    ...upgradeSearch(s),
  }),
  loader: async () => {
    const [check, overview] = await Promise.all([getLibrary(), getLibraryOverview()]);
    return { check, overview };
  },
  component: Library,
});

type OverviewTitle = Awaited<ReturnType<typeof getLibraryOverview>>["titles"][number];

function Library() {
  const initial = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data } = useQuery({
    queryKey: ["library"],
    queryFn: () => getLibrary(),
    initialData: initial.check,
    refetchInterval: (q) => (q.state.data?.folders.some((f) => isAnalyzing(f.check?.status ?? "")) ? 2000 : false),
  });
  const refresh = useRefresh(data.folders);
  const scanning = data.folders.some((f) => isAnalyzing(f.check?.status ?? ""));
  const overviewQuery = useQuery({
    queryKey: ["library", "overview"],
    queryFn: () => getLibraryOverview(),
    initialData: initial.overview,
    refetchInterval: (q) => (scanning || q.state.data?.inspection.running ? 3000 : false),
  });
  // Links to the check of a folder, as they were: the same is behind "Stand" now
  const legacy = search.tab === "check" || search.folder !== undefined;
  const [panel, setPanel] = useState(legacy);
  useEffect(() => {
    if (legacy) setPanel(true);
  }, [legacy]);

  const quasarrConfigured = overviewQuery.data.quasarrConfigured;
  const tabs: { id: LibraryTab; label: string }[] = [
    { id: "overview", label: m.library_tabOverview() },
    { id: "upgrade", label: m.library_tabUpgrade() },
    { id: "upcoming", label: m.library_tabUpcoming() },
    { id: "series", label: m.library_tabFilmSeries() },
    { id: "storage", label: m.library_tabStorage() },
    { id: "gone", label: m.library_tabGone() },
    { id: "trash", label: m.library_tabTrash() },
    ...(quasarrConfigured ? [{ id: "downloads" as const, label: m.library_tabDownloads() }] : []),
  ];
  const requested = legacy || !search.tab || search.tab === "check" ? "overview" : search.tab;
  const tab: LibraryTab = tabs.some((t) => t.id === requested) ? requested : "overview";

  return (
    <>
      <PageHeader title={m.library_title()} subtitle={tab === "upgrade" ? m.upgrade_intro() : m.library_subtitle()}>
        {tab === "overview" && (
          <RefreshHeader folders={data.folders} scanHours={data.scanHours} refresh={refresh} open={panel} onOpen={setPanel} />
        )}
      </PageHeader>
      <Tabs
        label={m.library_title()}
        prefix="library"
        tabs={tabs}
        value={tab}
        onChange={(next) => navigate({ search: { ...search, folder: undefined, tab: next }, replace: true })}
      />
      {tab === "overview" && (
        <div role="tabpanel" id={tabPanelId("library", "overview")} aria-labelledby={tabId("library", "overview")}>
          <div className="mb-4 empty:hidden">
            <RefreshLine folders={data.folders} refresh={refresh} />
          </div>
          <OverviewSection
            titles={overviewQuery.data.titles}
            inspection={overviewQuery.data.inspection}
            titleLanguage={overviewQuery.data.language}
            folders={data.folders}
            refresh={refresh}
          />
        </div>
      )}
      {tab === "upgrade" && (
        <div role="tabpanel" id={tabPanelId("library", "upgrade")} aria-labelledby={tabId("library", "upgrade")}>
          <LibraryUpgrade
            search={search}
            onChange={(next) => navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })}
          />
        </div>
      )}
      {tab === "upcoming" && (
        <div role="tabpanel" id={tabPanelId("library", "upcoming")} aria-labelledby={tabId("library", "upcoming")}>
          <LibraryUpcoming upcoming={overviewQuery.data.upcoming} />
        </div>
      )}
      {tab === "series" && (
        <div role="tabpanel" id={tabPanelId("library", "series")} aria-labelledby={tabId("library", "series")}>
          <LibraryFilmSeries series={overviewQuery.data.filmSeries} canSearch={quasarrConfigured} />
        </div>
      )}
      {tab === "storage" && (
        <div role="tabpanel" id={tabPanelId("library", "storage")} aria-labelledby={tabId("library", "storage")}>
          <LibraryStorage
            titles={overviewQuery.data.titles}
            inspection={overviewQuery.data.inspection}
            space={search.space}
            tracks={overviewQuery.data.tracks}
            // A step of its own, so that the browser's back button leads up again
            onSpace={(space) => navigate({ search: { ...search, tab: "storage", space }, resetScroll: false })}
          />
        </div>
      )}
      {tab === "gone" && (
        <div role="tabpanel" id={tabPanelId("library", "gone")} aria-labelledby={tabId("library", "gone")}>
          <SortOut
            filter={search.gone ?? "all"}
            onFilter={(gone) => navigate({ search: { ...search, tab: "gone", gone: gone === "all" ? undefined : gone }, replace: true })}
          />
        </div>
      )}
      {tab === "trash" && (
        <div role="tabpanel" id={tabPanelId("library", "trash")} aria-labelledby={tabId("library", "trash")}>
          <LibraryTrash />
        </div>
      )}
      {tab === "downloads" && quasarrConfigured && (
        <div role="tabpanel" id={tabPanelId("library", "downloads")} aria-labelledby={tabId("library", "downloads")}>
          <QuasarrDownloadsSection />
        </div>
      )}
    </>
  );
}

type KindFilter = "all" | "series" | "movie";
type ViewMode = "poster" | "compact" | "list";
type SortMode = "alpha" | "year" | "issues";

const VIEW_STORAGE_KEY = "namarr.library.view";
const readViewMode = (): ViewMode => {
  try {
    const v = typeof window !== "undefined" ? window.localStorage.getItem(VIEW_STORAGE_KEY) : null;
    if (v === "poster" || v === "compact" || v === "list") return v;
  } catch {
    // ignore storage errors
  }
  return "poster";
};

const ALPHABET = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")] as const;

const letterOf = (title: string): string => {
  const ch = title
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .charAt(0)
    .toUpperCase();
  return /^[A-Z]$/.test(ch) ? ch : "#";
};

/** Upgrades TMDB w185 thumbnails to crisp w342 cover art for the poster grid; leaves other sources untouched. */
const posterUrl = (url: string | null) => (url ? url.replace("/t/p/w185/", "/t/p/w342/") : null);

const issueScore = (t: OverviewTitle) => t.health.damaged * 5 + t.wrongNameCount * 4 + t.duplicateCount * 3 + t.missingCount;

function ViewIcon({ mode }: { mode: ViewMode }) {
  if (mode === "poster") {
    return (
      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
        <rect x="1.5" y="1.5" width="3.5" height="5.5" rx="0.8" />
        <rect x="6.25" y="1.5" width="3.5" height="5.5" rx="0.8" />
        <rect x="11" y="1.5" width="3.5" height="5.5" rx="0.8" />
        <rect x="1.5" y="9" width="3.5" height="5.5" rx="0.8" />
        <rect x="6.25" y="9" width="3.5" height="5.5" rx="0.8" />
        <rect x="11" y="9" width="3.5" height="5.5" rx="0.8" />
      </svg>
    );
  }
  if (mode === "compact") {
    return (
      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
        <rect x="1.5" y="2" width="6" height="5" rx="1" />
        <rect x="8.5" y="2" width="6" height="5" rx="1" />
        <rect x="1.5" y="9" width="6" height="5" rx="1" />
        <rect x="8.5" y="9" width="6" height="5" rx="1" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="2" rx="0.8" />
      <rect x="1.5" y="7" width="13" height="2" rx="0.8" />
      <rect x="1.5" y="11.5" width="13" height="2" rx="0.8" />
    </svg>
  );
}

function OverviewSection({
  titles,
  inspection,
  titleLanguage,
  folders,
  refresh,
}: {
  titles: OverviewTitle[];
  inspection: Awaited<ReturnType<typeof getLibraryOverview>>["inspection"];
  /** What the titles are in: the language looked for first. */
  titleLanguage: string;
  folders: Folder[];
  refresh: Refresh;
}) {
  // In the address, so that they are still there after a look at one of the titles
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { filter = "all", health, language = titleLanguage, format } = search;
  const change = (next: Partial<typeof search>) =>
    void navigate({ search: { ...search, tab: "overview", ...next }, replace: true, resetScroll: false });
  const setFilter = (id: OverviewFilter) => change({ filter: id === "all" ? undefined : id });
  const [kind, setKind] = useState<KindFilter>("all");
  const [view, setView] = useState<ViewMode>(readViewMode);
  const [sort, setSort] = useState<SortMode>("alpha");
  const [query, setQuery] = useState("");

  const changeView = (next: ViewMode) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  if (titles.length === 0) {
    return (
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
  }
  /** Folders whose last check found names the format would change. */
  const toFix = folders.filter((f) => (f.done?.wrong ?? 0) > 0);

  const needle = query.trim().toLowerCase();
  const locale = localeOf();
  const nameOf = (code: string) => languageName(code, locale);
  const languages = [
    ...new Set([titleLanguage, language, ...titles.flatMap((t) => [...t.health.audio, ...t.health.subtitles]).flatMap((s) => s.languages)]),
  ]
    .filter((l) => l !== "und")
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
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
  const healthLabel = (id: HealthFilter): string => {
    if (!checked && id !== "lowres") return HEALTH_NAMES[id];
    const own = titles.filter((t) => t.ignored === (filter === "ignored") && (kind === "all" || t.kind === kind));
    return `${HEALTH_NAMES[id]} (${own.filter((t) => affected(t.health, id, language) > 0).length})`;
  };
  const conditionBadge = (t: OverviewTitle, style: "poster" | "flat") => {
    const badge = style === "poster" ? "rounded-md border border-line-2 bg-bg/90 font-mono text-[11px]" : "rounded bg-panel-2";
    const n = health ? affected(t.health, health, language) : 0;
    const label = {
      audio: m.library_badgeAudio({ n, language: nameOf(language) }),
      subtitles: m.library_badgeSubtitles({ n }),
      untagged: m.library_badgeUntagged({ n }),
      lowres: m.library_badgeLowRes({ n }),
    };
    return (
      <>
        {health && health !== "damaged" && t.fileCount > 1 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-ink")}>{label[health]}</span>
        )}
        {format && t.fileCount > 1 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-ink")}>
            {inFormat(t)} × {formatName(format)}
          </span>
        )}
        {t.health.damaged > 0 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-danger")}>{m.library_damagedBadge({ n: t.health.damaged })}</span>
        )}
      </>
    );
  };

  const inFormat = (t: OverviewTitle) => t.health.formats.find((f) => f.codec === format)?.files ?? 0;
  const formats = [...new Set([...titles.flatMap((t) => t.health.formats.map((f) => f.codec)), ...(format ? [format] : [])])]
    .filter(Boolean)
    .sort((a, b) => formatName(a).localeCompare(formatName(b), locale));
  // The other filters count within the chosen condition and format
  const countsOf = (some: OverviewTitle[]): Record<OverviewFilter, number> => ({
    // What holds a format is listed, ignored or not: the storage page counts it too
    all: some.filter((t) => format || !t.ignored).length,
    incomplete: some.filter((t) => !t.ignored && t.missingCount > 0).length,
    duplicates: some.filter((t) => t.duplicateCount > 0).length,
    wrong: some.filter((t) => t.wrongNameCount > 0).length,
    ignored: some.filter((t) => t.ignored).length,
  });
  const byKind = titles.filter(
    (t) => (kind === "all" || t.kind === kind) && (!health || affected(t.health, health, language) > 0) && (!format || inFormat(t) > 0),
  );
  const counts = countsOf(byKind);
  // Room for the largest number each can get, so that none moves the others
  const most = { ...countsOf(titles), all: titles.length };

  const filtered = byKind
    .filter((t) => {
      if (needle && !t.title.toLowerCase().includes(needle)) return false;
      if (filter === "incomplete") return !t.ignored && t.missingCount > 0;
      if (filter === "duplicates") return t.duplicateCount > 0;
      if (filter === "wrong") return t.wrongNameCount > 0;
      if (filter === "ignored") return t.ignored;
      return Boolean(format) || !t.ignored;
    })
    .slice()
    .sort((a, b) => {
      if (sort === "year") return (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title);
      if (sort === "issues") return issueScore(b) - issueScore(a) || a.title.localeCompare(b.title);
      return a.title.localeCompare(b.title);
    });

  const firstIdByLetter = new Map<string, number>();
  for (const t of filtered) {
    const letter = letterOf(t.title);
    if (!firstIdByLetter.has(letter)) firstIdByLetter.set(letter, t.id);
  }

  // Letters only stand together in their own order
  const scrollToLetter = (letter: string) => {
    flushSync(() => setSort("alpha"));
    document.getElementById(`lib-letter-${letter}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const filters: { id: OverviewFilter; label: string }[] = [
    { id: "all", label: m.library_filterAll() },
    { id: "incomplete", label: m.library_filterIncomplete() },
    { id: "duplicates", label: m.library_filterDuplicates() },
    { id: "wrong", label: m.library_filterWrong() },
    { id: "ignored", label: m.library_filterIgnored() },
  ];

  const kinds: { id: KindFilter; label: string }[] = [
    { id: "all", label: m.library_kindAll() },
    { id: "series", label: m.library_kindSeries() },
    { id: "movie", label: m.library_kindMovies() },
  ];

  const views: { id: ViewMode; label: string }[] = [
    { id: "poster", label: m.library_viewPoster() },
    { id: "compact", label: m.library_viewCompact() },
    { id: "list", label: m.library_viewList() },
  ];

  const sorts: { id: SortMode; label: string }[] = [
    { id: "alpha", label: m.library_sortAlpha() },
    { id: "year", label: m.library_sortYear() },
    { id: "issues", label: m.library_sortIssues() },
  ];

  const hasIssues = (t: OverviewTitle) => t.missingCount > 0 || t.duplicateCount > 0 || t.wrongNameCount > 0 || t.health.damaged > 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Two rows in which nothing moves by a choice: every part keeps its width, and what comes and goes is below them */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label={m.library_kindLabel()} className={segmentGroupClass()}>
          {kinds.map((k) => (
            <button
              key={k.id}
              type="button"
              aria-pressed={kind === k.id}
              onClick={() => setKind(k.id)}
              className={segmentClass(kind === k.id)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label={m.library_tabOverview()} className={cx(segmentGroupClass(), "flex-wrap")}>
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={segmentClass(filter === f.id)}
            >
              {f.label}
              {most[f.id] > 0 && (
                <span className="ml-1.5 text-left font-mono text-[11px] opacity-75" style={{ minWidth: `${String(most[f.id]).length}ch` }}>
                  {counts[f.id]}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <input
          type="search"
          aria-label={m.library_filterSearch()}
          placeholder={m.library_filterSearch()}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={cx(inputClass, "min-w-40 flex-grow sm:max-w-48")}
        />
        <Select
          aria-label={m.library_healthFilter()}
          title={health && healthLabel(health)}
          className="w-40 flex-grow sm:w-48 sm:flex-grow-0"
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
        {formats.length > 0 && (
          <Select
            aria-label={m.library_filterFormat()}
            className="w-36 flex-grow sm:flex-grow-0"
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
        <div className="flex flex-wrap items-center gap-2.5 sm:ml-auto">
          <div role="group" aria-label={m.library_sortLabel()} className={segmentGroupClass()}>
            {sorts.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={sort === s.id}
                onClick={() => setSort(s.id)}
                className={segmentClass(sort === s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label={m.library_viewMode()} className={segmentGroupClass()}>
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                title={v.label}
                aria-label={v.label}
                aria-pressed={view === v.id}
                onClick={() => changeView(v.id)}
                className={cx(segmentClass(view === v.id), "inline-flex items-center gap-1.5")}
              >
                <ViewIcon mode={v.id} />
                <span className="hidden 2xl:inline">{v.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {(health || inspection.running || !inspection.available) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {(health === "audio" || health === "subtitles") && (
            <Select aria-label={m.library_healthLanguage()} value={language} onChange={(e) => change({ language: e.target.value })}>
              {languages.map((l) => (
                <option key={l} value={l}>
                  {nameOf(l)}
                </option>
              ))}
            </Select>
          )}
          {health && (
            <span className="text-[13px] text-muted">
              {m.library_healthHint()}
              {(health === "audio" || health === "subtitles") && ` ${m.library_healthHintLanguage()}`}
              {inspection.available && partly && ` ${m.library_healthUnchecked()}`}
            </span>
          )}
          {inspection.running && inspection.total > 0 && (
            <span className="text-[13px] text-muted">
              {m.library_inspecting({ done: num(inspection.done, locale), total: num(inspection.total, locale) })}
            </span>
          )}
          {!inspection.available && <span className="text-[13px] text-accent">{m.library_inspectNoProbe()}</span>}
        </div>
      )}

      {(health === "lowres" || health === "audio" || health === "damaged") && (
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

      {filter === "wrong" && counts.wrong > 0 && toFix.length > 0 && (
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

      {/* Mobile horizontal A–Z strip fallback */}
      {filtered.length > 0 && (
        <nav
          aria-label="A–Z"
          className="flex items-center gap-0.5 overflow-x-auto rounded-lg border border-line-2 bg-panel px-2 py-1 sm:hidden"
        >
          {ALPHABET.map((letter) => {
            const has = firstIdByLetter.has(letter);
            return (
              <button
                key={letter}
                type="button"
                disabled={!has}
                onClick={() => scrollToLetter(letter)}
                className={cx(
                  "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded font-mono text-[11px] font-medium transition",
                  has ? "cursor-pointer text-strong hover:bg-hover hover:text-accent" : "cursor-default text-faint opacity-35",
                )}
              >
                {letter}
              </button>
            );
          })}
        </nav>
      )}

      {filtered.length === 0 ? (
        <Panel className="px-5 py-6 text-center text-sm text-muted">{m.library_noMatches()}</Panel>
      ) : (
        <div className="relative flex items-start gap-3">
          <div className="min-w-0 flex-grow">
            {view === "poster" ? (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
                {filtered.map((t) => {
                  const cover = posterUrl(t.poster);
                  const letter = letterOf(t.title);
                  const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
                  const pct =
                    t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : 100;
                  const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
                  return (
                    <Link
                      key={t.id}
                      id={isFirstOfLetter ? `lib-letter-${letter}` : undefined}
                      to="/library/$titleId"
                      params={{ titleId: String(t.id) }}
                      search={{ filter: search.filter, health, language: search.language, format }}
                      className="group flex scroll-mt-4 flex-col overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 hover:-translate-y-0.5 hover:border-line-hover hover:shadow-md"
                    >
                      <div className="relative aspect-[2/3] w-full overflow-hidden bg-panel-2">
                        {cover ? (
                          <img
                            src={cover}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                          />
                        ) : (
                          <div
                            style={tileStyle(t.title)}
                            className="poster-tile flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center"
                          >
                            <span className="font-mono text-2xl font-bold tracking-tight">{t.title.slice(0, 2).toUpperCase()}</span>
                            <span className="line-clamp-2 text-[11px] opacity-75">{t.title}</span>
                          </div>
                        )}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/50 to-transparent" />
                        <div className="pointer-events-none absolute top-2 right-2 flex flex-col items-end gap-1">
                          {conditionBadge(t, "poster")}
                          {t.missingCount > 0 && (
                            <span className="rounded-md bg-accent-fill px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent-ink shadow-sm">
                              {m.library_missingCount({ n: t.missingCount })}
                            </span>
                          )}
                          {t.duplicateCount > 0 && (
                            <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-danger backdrop-blur-xs">
                              {m.library_duplicatesBadge({ n: t.duplicateCount })}
                            </span>
                          )}
                          {t.wrongNameCount > 0 && (
                            <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink backdrop-blur-xs">
                              {m.library_wrongBadge({ n: t.wrongNameCount })}
                            </span>
                          )}
                          {t.ignored && (
                            <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 text-[11px] font-medium text-muted backdrop-blur-xs">
                              {m.library_ignoredBadge()}
                            </span>
                          )}
                        </div>
                        {t.kind === "series" && t.totalEpisodes > 0 && (
                          <div className="absolute right-0 bottom-0 left-0 h-1 bg-black/50">
                            <div
                              className={cx("h-full transition-all", complete ? "bg-ok" : "bg-accent-fill")}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col gap-0.5 p-2.5">
                        <div className="truncate text-sm font-semibold text-strong" title={t.title}>
                          {t.title}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs text-muted">
                          <span className="font-mono">{t.year ?? "—"}</span>
                          <span className="truncate font-mono">
                            {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_movieFiles({ n: t.fileCount })}
                          </span>
                        </div>
                        {t.upcomingCount > 0 && (
                          <div className="text-[11px] text-info">{m.library_upcomingCount({ n: t.upcomingCount })}</div>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : view === "compact" ? (
              <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                {filtered.map((t) => {
                  const cover = posterUrl(t.poster);
                  const letter = letterOf(t.title);
                  const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
                  const pct =
                    t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : 100;
                  const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
                  return (
                    <Link
                      key={t.id}
                      id={isFirstOfLetter ? `lib-letter-${letter}` : undefined}
                      to="/library/$titleId"
                      params={{ titleId: String(t.id) }}
                      search={{ filter: search.filter, health, language: search.language, format }}
                      className="group flex scroll-mt-4 overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 hover:-translate-y-0.5 hover:border-line-hover hover:shadow-sm"
                    >
                      <div className="relative aspect-[2/3] w-20 flex-shrink-0 overflow-hidden bg-panel-2 sm:w-24">
                        {cover ? (
                          <img
                            src={cover}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                          />
                        ) : (
                          <div
                            style={tileStyle(t.title)}
                            className="poster-tile flex h-full w-full items-center justify-center font-mono text-lg font-bold"
                          >
                            {t.title.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-grow flex-col justify-between gap-2.5 p-3.5">
                        <div className="flex flex-col gap-1">
                          <div className="line-clamp-2 text-sm font-semibold leading-snug text-strong" title={t.title}>
                            {t.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                            <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px]">
                              {t.kind === "series" ? m.library_kindSeriesOne() : m.library_kindMovieOne()}
                            </span>
                            {t.year && <span className="font-mono">{t.year}</span>}
                            <span>·</span>
                            <span className="font-mono">
                              {t.kind === "series"
                                ? m.library_episodesProgress({ have: t.haveEpisodes, total: t.totalEpisodes })
                                : m.library_fileCount({ n: t.fileCount })}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-col gap-2">
                          {t.kind === "series" && t.totalEpisodes > 0 && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                              <div
                                className={cx("h-full rounded-full transition-all", complete ? "bg-ok" : "bg-accent-fill")}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {conditionBadge(t, "flat")}
                            {!hasIssues(t) && !t.ignored && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-ok">✓ {m.library_statusOk()}</span>
                            )}
                            {t.missingCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                                {m.library_missingCount({ n: t.missingCount })}
                              </span>
                            )}
                            {t.upcomingCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 text-info">
                                {m.library_upcomingCount({ n: t.upcomingCount })}
                              </span>
                            )}
                            {t.duplicateCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-danger">
                                {m.library_duplicatesBadge({ n: t.duplicateCount })}
                              </span>
                            )}
                            {t.wrongNameCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                                {m.library_wrongBadge({ n: t.wrongNameCount })}
                              </span>
                            )}
                            {t.ignored && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-dim">{m.library_ignoredBadge()}</span>}
                          </div>
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <Panel className="overflow-hidden">
                <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-3 border-b border-row bg-panel-2/70 px-4 py-2 text-[11px] font-semibold tracking-wider text-muted uppercase sm:grid-cols-[minmax(0,1fr)_4.5rem_3.5rem_8.5rem_minmax(7rem,auto)_1rem] sm:px-5">
                  <span>{m.library_colTitle()}</span>
                  <span className="hidden sm:inline">{m.library_colKind()}</span>
                  <span className="hidden text-right sm:inline">{m.library_colYear()}</span>
                  <span className="hidden sm:inline">{m.library_colProgress()}</span>
                  <span className="hidden text-right sm:inline">{m.library_colStatus()}</span>
                  <span className="hidden sm:inline" aria-hidden="true" />
                </div>
                <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
                  {filtered.map((t) => {
                    const letter = letterOf(t.title);
                    const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
                    const pct =
                      t.kind === "series" && t.totalEpisodes > 0
                        ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100))
                        : 100;
                    const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
                    return (
                      <li key={t.id} id={isFirstOfLetter ? `lib-letter-${letter}` : undefined} className="scroll-mt-4">
                        <Link
                          to="/library/$titleId"
                          params={{ titleId: String(t.id) }}
                          search={{ filter: search.filter, health, language: search.language, format }}
                          className="group grid grid-cols-[minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm text-ink no-underline transition hover:bg-hover sm:grid-cols-[minmax(0,1fr)_4.5rem_3.5rem_8.5rem_minmax(7rem,auto)_1rem] sm:px-5"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            {t.poster ? (
                              <img
                                src={t.poster}
                                alt=""
                                className="h-11 w-7.5 flex-shrink-0 rounded object-cover shadow-xs"
                                loading="lazy"
                              />
                            ) : (
                              <div
                                style={tileStyle(t.title)}
                                className="poster-tile flex h-11 w-7.5 flex-shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold"
                              >
                                {t.title.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate font-medium text-strong group-hover:text-accent">{t.title}</span>
                              <span className="text-xs text-muted sm:hidden">
                                {t.year ? `${t.year} · ` : ""}
                                {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_fileCount({ n: t.fileCount })}
                              </span>
                            </div>
                          </div>

                          <span className="hidden sm:inline">
                            <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted">
                              {t.kind === "series" ? m.library_kindSeriesOne() : m.library_kindMovieOne()}
                            </span>
                          </span>

                          <span className="hidden text-right font-mono text-xs text-muted sm:inline">{t.year ?? "—"}</span>

                          <div className="hidden flex-col gap-1 sm:flex">
                            <span className="font-mono text-xs text-muted">
                              {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_fileCount({ n: t.fileCount })}
                            </span>
                            {t.kind === "series" && t.totalEpisodes > 0 && (
                              <div className="h-1 w-full overflow-hidden rounded-full bg-panel-2">
                                <div
                                  className={cx("h-full rounded-full", complete ? "bg-ok" : "bg-accent-fill")}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1 pl-10.5 text-[11px] sm:justify-end sm:pl-0">
                            {conditionBadge(t, "flat")}
                            {!hasIssues(t) && !t.ignored && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-ok">✓ {m.library_statusOk()}</span>
                            )}
                            {t.missingCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                                {m.library_missingCount({ n: t.missingCount })}
                              </span>
                            )}
                            {t.duplicateCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-danger">
                                {m.library_duplicatesBadge({ n: t.duplicateCount })}
                              </span>
                            )}
                            {t.wrongNameCount > 0 && (
                              <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                                {m.library_wrongBadge({ n: t.wrongNameCount })}
                              </span>
                            )}
                            {t.ignored && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-dim">{m.library_ignoredBadge()}</span>}
                          </div>

                          <span className="hidden text-right text-muted transition group-hover:translate-x-0.5 group-hover:text-strong sm:inline">
                            ›
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            )}
          </div>

          {/* Sticky vertical A–Z jump bar on the right */}
          <nav
            aria-label="A–Z"
            className="sticky top-4 hidden flex-shrink-0 flex-col items-center gap-0.5 rounded-full border border-line-2 bg-panel/90 px-1 py-2 backdrop-blur-xs sm:flex"
          >
            {ALPHABET.map((letter) => {
              const has = firstIdByLetter.has(letter);
              return (
                <button
                  key={letter}
                  type="button"
                  disabled={!has}
                  onClick={() => scrollToLetter(letter)}
                  className={cx(
                    "flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-semibold transition",
                    has
                      ? "cursor-pointer text-strong hover:scale-110 hover:bg-hover hover:text-accent"
                      : "cursor-default text-faint opacity-30",
                  )}
                >
                  {letter}
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </div>
  );
}

function QuasarrDownloadsSection() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["quasarr", "downloads"],
    queryFn: () => getQuasarrDownloadsFn(),
    refetchInterval: 10_000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => retryQuasarrDownloadFn({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => removeQuasarrDownloadFn({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] }),
  });

  const downloads = query.data?.downloads ?? [];
  return (
    <Panel className="flex flex-col">
      {query.data && !query.data.downloaderConnected && (
        <div role="status" className="border-b border-row bg-panel-2 px-4 py-3 text-[13px] text-accent sm:px-5">
          {m.quasarr_downloaderOffline()}
        </div>
      )}
      <ErrorNote error={query.error ?? retry.error} />
      {downloads.length === 0 ? (
        <p className="m-0 px-5 py-4 text-[13px] text-muted">{m.quasarr_downloadsEmpty()}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {downloads.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-0 border-b border-solid border-row px-4 py-3 text-sm sm:px-5"
            >
              <div className="flex min-w-0 flex-grow flex-col gap-0.5">
                <span className="truncate font-mono text-xs text-strong">{d.title}</span>
                <span className="text-xs text-muted">
                  {d.state}
                  {d.stage ? ` · ${d.stage}` : ""}
                  {d.progressPercent !== null ? ` · ${Math.round(d.progressPercent)}%` : ""}
                  {d.error ? ` · ${d.error}` : ""}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {d.state === "awaiting_interaction" && d.interactionUrl && (
                  <a href={d.interactionUrl} target="_blank" rel="noreferrer" className={buttonClass({ variant: "accent", size: "sm" })}>
                    {m.quasarr_solveCaptcha()}
                  </a>
                )}
                {d.state === "failed" && (
                  <Button size="sm" variant="accent" onClick={() => retry.mutate(d.id)} disabled={retry.isPending}>
                    {m.quasarr_retry()}
                  </Button>
                )}
                {d.importedJobId && (
                  <Link to="/jobs/$jobId" params={{ jobId: String(d.importedJobId) }} className={buttonClass({ size: "sm" })}>
                    {m.quasarr_openJob()}
                  </Link>
                )}
                <Button size="sm" onClick={() => remove.mutate(d.id)} disabled={remove.isPending}>
                  {m.quasarr_removeEntry()}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** 1, 2, 3, 5 → "1–3, 5" */
export function ranges(numbers: number[]): string {
  const out: [number, number][] = [];
  for (const n of numbers) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}
