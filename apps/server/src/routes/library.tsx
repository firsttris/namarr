import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AnalysisProgress, isAnalyzing } from "~/components/AnalysisProgress";
import { useConfirm } from "~/components/ConfirmDialog";
import { ConvertQueue } from "~/components/ConvertQueue";
import { ChevronIcon } from "~/components/icons";
import { LibraryFilmSeries } from "~/components/LibraryFilmSeries";
import { LibraryStorage } from "~/components/LibraryStorage";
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
  PathName,
  Select,
  StatusNote,
  segmentClass,
  segmentGroupClass,
  splitPath,
  tileStyle,
} from "~/components/ui";
import { checkLibrary, deleteBackupsFn, getBackups, getLibrary, getLibraryReport, keepBackups } from "~/functions/check.functions";
import {
  getLibraryOverview,
  getQuasarrDownloadsFn,
  removeQuasarrDownloadFn,
  retryQuasarrDownloadFn,
} from "~/functions/collection.functions";
import { type UpcomingSearch, upcomingSearch } from "~/lib/calendar";
import { BACKUP_DAYS } from "~/lib/constants";
import { useLive } from "~/lib/events";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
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
import { formatBytes } from "~/lib/transfer";
import { type UpgradeSearch, upgradeSearch } from "~/lib/upgrade";
import * as m from "~/paraglide/messages";

const LIBRARY_TABS = ["overview", "upgrade", "upcoming", "series", "storage", "gone", "check", "downloads"] as const;
type LibraryTab = (typeof LIBRARY_TABS)[number];
const searchLibraryTab = searchEnum(LIBRARY_TABS);
const searchSortFilter = searchEnum(FILTERS);

export const Route = createFileRoute("/library")({
  validateSearch: (
    s: Search,
  ): Filtered & UpcomingSearch & UpgradeSearch & { folder?: string; tab?: LibraryTab; space?: Space; gone?: Filter } => ({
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

type Folder = Awaited<ReturnType<typeof getLibrary>>["folders"][number];
type Report = NonNullable<Awaited<ReturnType<typeof getLibraryReport>>>;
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
  const scanning = data.folders.some((f) => isAnalyzing(f.check?.status ?? ""));
  const overviewQuery = useQuery({
    queryKey: ["library", "overview"],
    queryFn: () => getLibraryOverview(),
    initialData: initial.overview,
    refetchInterval: (q) => (scanning || q.state.data?.inspection.running ? 3000 : false),
  });

  const quasarrConfigured = overviewQuery.data.quasarrConfigured;
  const tabs: { id: LibraryTab; label: string }[] = [
    { id: "overview", label: m.library_tabOverview() },
    { id: "upgrade", label: m.library_tabUpgrade() },
    { id: "upcoming", label: m.library_tabUpcoming() },
    { id: "series", label: m.library_tabFilmSeries() },
    { id: "storage", label: m.library_tabStorage() },
    { id: "gone", label: m.library_tabGone() },
    { id: "check", label: m.library_tabCheck() },
    ...(quasarrConfigured ? [{ id: "downloads" as const, label: m.library_tabDownloads() }] : []),
  ];
  const defaultTab: LibraryTab = search.folder ? "check" : initial.overview.titles.length > 0 ? "overview" : "check";
  const requested = search.tab ?? defaultTab;
  const tab: LibraryTab = tabs.some((t) => t.id === requested) ? requested : "overview";

  return (
    <>
      <PageHeader title={m.library_title()} subtitle={tab === "upgrade" ? m.upgrade_intro() : m.library_subtitle()} />
      <Tabs
        label={m.library_title()}
        prefix="library"
        tabs={tabs}
        value={tab}
        onChange={(next) => navigate({ search: { ...search, tab: next }, replace: true })}
      />
      <ConvertQueue />
      {tab === "overview" && (
        <div role="tabpanel" id={tabPanelId("library", "overview")} aria-labelledby={tabId("library", "overview")}>
          <OverviewSection
            titles={overviewQuery.data.titles}
            inspection={overviewQuery.data.inspection}
            titleLanguage={overviewQuery.data.language}
            folders={data.folders}
            scanning={scanning}
            checkJobId={data.folders.find((f) => f.check && !isAnalyzing(f.check.status))?.check?.jobId}
            autoScan={data.autoScan}
            onOpenCheck={() => navigate({ search: { tab: "check" }, replace: true })}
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
      {tab === "check" && (
        <div
          role="tabpanel"
          id={tabPanelId("library", "check")}
          aria-labelledby={tabId("library", "check")}
          className="flex flex-col gap-5"
        >
          {data.folders.length === 0 ? (
            <Panel className="flex flex-wrap items-center gap-3 px-5 py-5 text-sm text-muted">
              <span className="flex-grow">{m.library_noFolders()}</span>
              <Link to="/settings" search={{ tab: "folders" }} className={buttonClass()}>
                {m.library_addFolder()}
              </Link>
            </Panel>
          ) : (
            data.folders.map((f) => (
              <FolderCheck key={f.path} folder={f} startOpen={data.folders.length === 1 || search.folder === f.path} />
            ))
          )}
          <Backups />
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
  scanning,
  checkJobId,
  autoScan,
  onOpenCheck,
}: {
  titles: OverviewTitle[];
  inspection: Awaited<ReturnType<typeof getLibraryOverview>>["inspection"];
  /** What the titles are in: the language looked for first. */
  titleLanguage: string;
  folders: Folder[];
  scanning: boolean;
  checkJobId?: number;
  autoScan: boolean;
  onOpenCheck: () => void;
}) {
  const qc = useQueryClient();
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

  const rescan = useMutation({
    mutationFn: async () => {
      const idle = folders.filter((f) => !isAnalyzing(f.check?.status ?? ""));
      for (const f of idle) await checkLibrary({ data: { path: f.path } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["library"] });
      qc.invalidateQueries({ queryKey: ["library", "overview"] });
    },
  });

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
        <span className="flex-grow">{m.library_overviewEmpty()}</span>
        <Button onClick={onOpenCheck}>{m.library_tabCheck()}</Button>
      </Panel>
    );
  }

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
        {folders.length > 0 && (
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
            <Button variant="ghost" size="sm" className="min-w-28" disabled={scanning || rescan.isPending} onClick={() => rescan.mutate()}>
              {scanning || rescan.isPending ? m.library_rescanning() : m.library_rescan()}
            </Button>
          </div>
        )}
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

      <ErrorNote error={rescan.error} />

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

      {filter === "wrong" && counts.wrong > 0 && checkJobId && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="text-muted">{m.library_wrongHint()}</span>
          <Link to="/rename" search={{ job: checkJobId }} className={buttonClass({ variant: "accent", size: "sm" })}>
            {m.library_fixWrongNames()}
          </Link>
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

function FolderCheck({ folder, startOpen }: { folder: Folder; startOpen: boolean }) {
  const localize = useLocalize();
  const qc = useQueryClient();
  const headingId = useId();
  const { progress } = useLive();
  const [open, setOpen] = useState(startOpen);
  const check = folder.check;
  const live = check ? progress[check.jobId] : undefined;
  const status = live?.status ?? check?.status ?? "";
  const done = live?.done ?? check?.progressDone ?? 0;
  const total = live?.total ?? check?.progressTotal ?? 0;
  const busy = isAnalyzing(status);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && status === "ready") setOpen(true);
    wasBusy.current = busy;
  }, [busy, status]);
  const start = useMutation({
    mutationFn: () => checkLibrary({ data: { path: folder.path } }),
    onSuccess: () => {
      setOpen(true);
      return qc.invalidateQueries({ queryKey: ["library"] });
    },
  });
  const report = useQuery({
    queryKey: ["library", "report", check?.jobId],
    queryFn: () => getLibraryReport({ data: { jobId: check!.jobId } }),
    enabled: Boolean(check) && !busy && status !== "failed" && open,
  });
  const when = check && new Intl.DateTimeFormat(localeOf(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(check.at));

  return (
    <Panel aria-labelledby={headingId} className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <div className="flex min-w-0 flex-grow flex-col gap-0.5">
          <h2 id={headingId} className="m-0 text-base font-semibold">
            {folder.name}
          </h2>
          <span className="font-mono text-xs break-all text-muted">{folder.path}</span>
          <span className="text-[13px] text-muted">{when ? m.library_checkedAt({ when }) : m.library_neverChecked()}</span>
        </div>
        {check && !busy && !open && <Button onClick={() => setOpen(true)}>{m.library_showResult()}</Button>}
        <Button
          variant={check ? undefined : "accent"}
          onClick={() => start.mutate()}
          disabled={busy || start.isPending}
          aria-label={m.library_checkFolder({ name: folder.name })}
        >
          {check ? m.library_checkAgain() : m.library_check()}
        </Button>
      </div>
      <ErrorNote error={start.error ?? report.error} />
      {busy && (
        <div className="border-t border-row px-4 py-4 sm:px-5">
          <AnalysisProgress status={status} done={done} total={total} mode="media" />
        </div>
      )}
      {status === "failed" && <ErrorNote error={localize(check?.error ?? "")} />}
      {open && !busy && report.isFetching && !report.data && (
        <p role="status" className="m-0 border-t border-row px-5 py-4 text-[13px] text-muted">
          {m.library_reading()}
        </p>
      )}
      {open && !busy && report.data && check && <Result report={report.data} jobId={check.jobId} />}
    </Panel>
  );
}

function Result({ report, jobId }: { report: Report; jobId: number }) {
  const { root } = report;
  const locale = localeOf();
  const below = (p: string) => (p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p);
  const review = report.wrong.total + report.duplicates.total + report.missing.total + report.unsure;
  const fine = !review && !report.unanswered.length && !report.noDetails.length;
  if (!report.files) return <p className="m-0 border-t border-row px-5 py-4 text-[13px] text-muted">{m.library_empty()}</p>;
  return (
    <div className="flex flex-col border-t border-row">
      {fine ? (
        <p role="status" className="m-0 px-5 py-4 text-[13px] text-ok">
          {m.library_allFine({ n: num(report.files, locale), count: report.files })}
        </p>
      ) : (
        <p role="status" className="m-0 border-b border-row px-4 py-3 text-[13px] font-medium text-strong sm:px-5">
          {review > 0
            ? m.library_doneReview({ files: num(report.files, locale), review: num(review, locale), count: report.files })
            : m.library_doneFiles({ files: num(report.files, locale), count: report.files })}
        </p>
      )}
      <Finding title={m.library_wrong()} hint={m.library_wrongHint()} total={report.wrong.total} shown={report.wrong.shown.length}>
        <div className="px-4 pb-3 sm:px-5">
          <Link to="/rename" search={{ job: jobId }} className={buttonClass({ variant: "accent" })}>
            {m.library_openWorkbench()}
          </Link>
        </div>
        <ul className={LIST}>
          {report.wrong.shown.map((f) => (
            <li key={f.itemId} className={cx(ROW, "flex-col !gap-0.5 font-mono text-xs")}>
              <Path path={below(f.from)} muted />
              <span className="flex min-w-0 gap-1">
                <span aria-hidden="true">→</span>
                <span className="sr-only">{m.history_to()}</span>
                <Path path={below(f.to)} />
              </span>
            </li>
          ))}
        </ul>
      </Finding>
      <Finding
        title={m.library_missing()}
        hint={`${m.library_missingHint()}${report.unsure ? ` ${m.library_missingUnsure()}` : ""}`}
        total={report.missing.total}
        shown={report.missing.shown.length}
      >
        <ul className={LIST}>
          {report.missing.shown.map((s) => (
            <li key={`${s.title}-${s.year}`} className={cx(ROW, "flex-wrap text-[13px]")}>
              <span className="min-w-0 basis-56 font-medium">{withYear(s)}</span>
              <span className="flex min-w-0 flex-col gap-0.5 text-soft">
                {s.seasons.map((x) => (
                  <span key={x.season}>
                    {x.whole
                      ? m.library_seasonWhole({ season: x.season, n: x.episodes.length })
                      : m.library_seasonGaps({ season: x.season, episodes: ranges(x.episodes) })}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </Finding>
      <Finding
        title={m.library_duplicates()}
        hint={m.library_duplicatesHint()}
        total={report.duplicates.total}
        shown={report.duplicates.shown.length}
      >
        <ul className={LIST}>
          {report.duplicates.shown.map((d) => (
            <li key={`${d.files[0]!.itemId}-${d.episode}`} className={cx(ROW, "flex-col !gap-1")}>
              <span className="text-[13px] font-medium">{[withYear(d), d.episode].filter(Boolean).join(" · ")}</span>
              {d.files.map((f) => (
                <span key={f.itemId} className="flex min-w-0 flex-wrap items-baseline gap-x-3 font-mono text-xs">
                  <Path path={below(f.path)} />
                  <span className="text-muted">{[f.quality, formatBytes(f.size, locale)].filter(Boolean).join(" · ")}</span>
                </span>
              ))}
            </li>
          ))}
        </ul>
      </Finding>
      {report.unsure > 0 && (
        <p className="m-0 border-b border-row px-4 py-3 text-[13px] text-muted last:border-b-0 sm:px-5">
          {m.library_unsure({ n: report.unsure })}{" "}
          <Link to="/jobs/$jobId" params={{ jobId: String(jobId) }} search={{ state: "needs_review" }}>
            {m.library_showUnsure()}
          </Link>
        </p>
      )}
      {report.unanswered.length > 0 && (
        <p className="m-0 px-4 py-3 text-[13px] text-muted sm:px-5">{m.library_unanswered({ titles: report.unanswered.join(", ") })}</p>
      )}
      {report.noDetails.length > 0 && (
        <p className="m-0 px-4 py-3 text-[13px] text-muted sm:px-5">{m.library_noDetails({ titles: titlesOf(report.noDetails) })}</p>
      )}
    </div>
  );
}

/** A silent source concerns every title of the library. */
const titlesOf = (titles: string[]) => titles.slice(0, 20).join(", ") + (titles.length > 20 ? " …" : "");

const LIST = "m-0 flex max-h-[420px] list-none flex-col overflow-y-auto border-t border-row p-0";
const ROW = "flex min-w-0 gap-3 border-b border-row px-4 py-2.5 last:border-b-0 sm:px-5";

/** One list of the result, closed at first: the number says whether it is worth opening. */
function Finding(props: { title: string; hint: string; total: number; shown: number; children: ReactNode }) {
  if (!props.total) return null;
  return (
    <details className="group border-b border-row last:border-b-0">
      <summary className="flex cursor-pointer items-center gap-3 px-4 py-3 sm:px-5">
        <span className="text-muted group-open:rotate-180">
          <ChevronIcon />
        </span>
        <span className="flex-grow text-sm font-semibold">{props.title}</span>
        <span className="font-mono text-sm font-semibold text-accent">{num(props.total)}</span>
      </summary>
      <p className="m-0 px-4 pb-3 text-[13px] text-muted sm:px-5">
        {props.hint}
        {props.total > props.shown && ` ${m.library_firstOnly({ n: num(props.shown) })}`}
      </p>
      {props.children}
    </details>
  );
}

function Path({ path, muted }: { path: string; muted?: boolean }) {
  const { dir, file } = splitPath(path);
  return (
    <PathName
      path={path}
      dir={dir}
      file={file}
      dirClassName={muted ? "text-faint" : "text-dim"}
      fileClassName={muted ? "text-muted" : "text-ink"}
    />
  );
}

const withYear = (x: { title: string; year?: number }) => (x.year ? `${x.title} (${x.year})` : x.title);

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

function Backups() {
  const qc = useQueryClient();
  const locale = localeOf();
  const headingId = useId();
  const dt = new Intl.DateTimeFormat(locale, { dateStyle: "short" });
  const keepId = useId();
  const [ask, dialog] = useConfirm();
  const { data, error } = useQuery({ queryKey: ["backups"], queryFn: () => getBackups() });
  // "Sort out" says how long backups are kept
  const refresh = () => Promise.all(["backups", "sortout"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  const remove = useMutation({
    mutationFn: (which: { operationIds: number[] } | { upTo: number }) => deleteBackupsFn({ data: which }),
    onSuccess: refresh,
  });
  const keep = useMutation({
    mutationFn: (days: (typeof BACKUP_DAYS)[number] | null) => keepBackups({ data: { days } }),
    onSuccess: refresh,
  });
  if (!data) return <ErrorNote error={error} />;

  const olderNote = (days: number) => {
    const n = data.older.find((o) => o.days === days)?.n;
    return n ? `${m.backups_confirmOlder({ n })} ` : "";
  };
  const confirmed = async (title: string, first = "") =>
    (await ask({ title, body: `${first}${m.backups_confirmBody()}`, confirm: m.common_delete() })) !== null;
  return (
    <Panel id="backups" aria-labelledby={headingId} className="flex scroll-mt-4 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <div className="flex min-w-0 flex-grow basis-72 flex-col gap-0.5">
          <h2 id={headingId} className="m-0 text-base font-semibold">
            {m.backups_title()}
          </h2>
          <span className="text-[13px] text-muted">{m.backups_text()}</span>
          <span className="text-sm">
            {data.count ? m.backups_total({ n: data.count, size: formatBytes(data.bytes, locale) }) : m.backups_none()}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          <label htmlFor={keepId}>{m.backups_keep()}</label>
          <Select
            id={keepId}
            value={data.days ?? ""}
            disabled={keep.isPending}
            onChange={async (e) => {
              const days = BACKUP_DAYS.find((d) => String(d) === e.target.value) ?? null;
              if (days === null || (await confirmed(m.backups_confirmKeep({ days }), olderNote(days)))) keep.mutate(days);
            }}
          >
            <option value="">{m.backups_forever()}</option>
            {BACKUP_DAYS.map((days) => (
              <option key={days} value={days}>
                {m.backups_days({ days })}
              </option>
            ))}
          </Select>
        </div>
        {data.deletable > 0 && (
          <Button
            disabled={remove.isPending}
            onClick={async () => {
              if (await confirmed(m.backups_confirmAll({ n: data.deletable }))) remove.mutate({ upTo: data.latest });
            }}
          >
            {m.backups_deleteAll()}
          </Button>
        )}
      </div>
      <ErrorNote error={remove.error ?? keep.error} />
      {remove.data && (
        <StatusNote tone={remove.data.kept ? "muted" : "ok"}>
          {m.backups_deleted({ n: remove.data.deleted, size: formatBytes(remove.data.bytes, locale) })}
          {remove.data.kept > 0 && ` ${m.backups_kept({ n: remove.data.kept })}`}
        </StatusNote>
      )}
      {data.shown.length > 0 && (
        <ul className={LIST}>
          {data.shown.map((b) => (
            <li key={b.operationId} className={cx(ROW, "flex-wrap items-center text-[13px]")}>
              <span className="min-w-0 flex-grow basis-64 font-mono text-xs">
                <Path path={b.file} />
              </span>
              <span className="text-muted">
                {[formatBytes(b.size, locale), dt.format(new Date(b.at)), ...(b.deleted ? [m.backups_deletedFile()] : [])].join(" · ")}
              </span>
              {b.replaced ? (
                <Button
                  size="sm"
                  aria-label={m.backups_deleteOf({ file: splitPath(b.file).file })}
                  disabled={remove.isPending}
                  onClick={async () => {
                    if (await confirmed(m.backups_confirmOne({ file: splitPath(b.file).file })))
                      remove.mutate({ operationIds: [b.operationId] });
                  }}
                >
                  {m.common_delete()}
                </Button>
              ) : (
                <span className="basis-full text-xs text-accent">{m.backups_lastCopy({ path: b.path })}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog}
    </Panel>
  );
}
