import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ActionHistory, type ActionList } from "~/components/ActionHistory";
import { JobHistory } from "~/components/JobHistory";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import { PageHeader } from "~/components/ui";
import { listActions, listJobsHistory } from "~/functions/library.functions";
import { HISTORY_PAGE } from "~/lib/constants";
import { actionQuery, type HistorySearch, historySearch, jobQuery } from "~/lib/history-search";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/history")({
  validateSearch: historySearch,
  loaderDeps: ({ search }) => search,
  // A period is in the browser's days: the server cannot say which instants those are
  loader: async ({ deps }) => {
    if (typeof window === "undefined" && (deps.range || deps.from)) return {};
    const limit = deps.n ?? HISTORY_PAGE;
    return deps.view === "jobs"
      ? { jobs: await listJobsHistory({ data: { ...jobQuery(deps), limit } }) }
      : { actions: await listActions({ data: { ...actionQuery(deps), limit } }) };
  },
  component: History,
});

function History() {
  const search = Route.useSearch();
  const loaded: { jobs?: Awaited<ReturnType<typeof listJobsHistory>>; actions?: ActionList } = Route.useLoaderData();
  const navigate = useNavigate({ from: Route.fullPath });
  // A filter replaces the address: the back button leaves the page, and coming back finds the filters. A new
  // search is a step of its own, which "back" takes back.
  const setSearch = (next: Partial<HistorySearch>) =>
    navigate({
      // Another filter starts at the top of its list
      search: (old) => ({ ...old, n: undefined, ...next }),
      replace: !(next.q && !search.q),
      resetScroll: false,
    });
  const view = search.view ?? "actions";
  return (
    <>
      <PageHeader title={m.history_title()} subtitle={m.history_subtitle()} />
      <Tabs
        label={m.history_title()}
        prefix="history"
        tabs={[
          { id: "actions", label: m.history_viewActions() },
          { id: "jobs", label: m.history_viewJobs() },
        ]}
        value={view}
        onChange={(next) => setSearch({ view: next === "jobs" ? "jobs" : undefined, state: undefined, type: undefined, action: undefined })}
      />
      <div role="tabpanel" id={tabPanelId("history", view)} aria-labelledby={tabId("history", view)} className="flex flex-col gap-4">
        {view === "jobs" ? (
          <JobHistory search={search} setSearch={setSearch} initial={loaded.jobs} />
        ) : (
          <ActionHistory search={search} setSearch={setSearch} initial={loaded.actions} />
        )}
      </div>
    </>
  );
}
