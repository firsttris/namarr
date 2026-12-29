import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isAnalyzing } from "~/components/AnalysisProgress";
import { Cleanup } from "~/components/Cleanup";
import { LibraryOverview } from "~/components/LibraryOverview";
import { RefreshHeader, RefreshLine, useRefresh } from "~/components/LibraryRefresh";
import { LibraryStorage } from "~/components/LibraryStorage";
import { LibraryTrash } from "~/components/LibraryTrash";
import { LibraryUpcoming } from "~/components/LibraryUpcoming";
import { LibraryUpgrade } from "~/components/LibraryUpgrade";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import { PageHeader } from "~/components/ui";
import { getLibrary } from "~/functions/check.functions";
import { getLibraryOverview } from "~/functions/collection.functions";
import { cleanupSearch } from "~/lib/cleanup";
import { type LibraryTab, librarySearch } from "~/lib/library-address";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/library")({
  validateSearch: librarySearch,
  // The downloads moved to the inbox; old links follow them
  beforeLoad: ({ search }) => {
    if (search.tab === "downloads") throw redirect({ to: "/inbox", search: { tab: "downloads" } });
  },
  loader: async () => {
    const [check, overview] = await Promise.all([getLibrary(), getLibraryOverview()]);
    return { check, overview };
  },
  // What is filtered and sorted changes the address, not what was loaded
  shouldReload: ({ cause }) => cause !== "stay",
  component: Library,
});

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
    if (!legacy) return;
    // `?tab=check#backups` was the list of what is the trash now
    if (window.location.hash === "#backups") void navigate({ search: { ...search, folder: undefined, tab: "trash" }, replace: true });
    else setPanel(true);
  }, [legacy, navigate, search]);

  const tabs: { id: LibraryTab; label: string }[] = [
    { id: "overview", label: m.library_tabOverview() },
    { id: "upgrade", label: m.library_tabUpgrade() },
    { id: "upcoming", label: m.library_tabUpcoming() },
    { id: "storage", label: m.library_tabStorage() },
    { id: "cleanup", label: m.library_tabCleanup() },
    { id: "trash", label: m.library_tabTrash() },
  ];
  // An old link to the downloads has left before this
  const requested = legacy || !search.tab || search.tab === "check" ? "overview" : (search.tab as LibraryTab);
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
          <LibraryOverview
            titles={overviewQuery.data.titles}
            filmSeries={overviewQuery.data.filmSeries}
            albums={overviewQuery.data.albums}
            canSearch={overviewQuery.data.quasarrConfigured}
            inspection={overviewQuery.data.inspection}
            titleLanguage={overviewQuery.data.language}
            search={search}
            // From the address of that moment: the search field reports late
            onChange={(next) =>
              void navigate({ search: (now) => ({ ...now, tab: "overview", ...next }), replace: true, resetScroll: false })
            }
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
      {tab === "cleanup" && (
        <div role="tabpanel" id={tabPanelId("library", "cleanup")} aria-labelledby={tabId("library", "cleanup")}>
          <Cleanup
            search={cleanupSearch(search)}
            onSearch={(next) => navigate({ search: { ...search, tab: "cleanup", ...next }, replace: true, resetScroll: false })}
          />
        </div>
      )}
      {tab === "trash" && (
        <div role="tabpanel" id={tabPanelId("library", "trash")} aria-labelledby={tabId("library", "trash")}>
          <LibraryTrash />
        </div>
      )}
    </>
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
