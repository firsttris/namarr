import type { JobList, JobListRow } from "@namarr/db/types";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { Button, cx, ErrorNote, Panel, tableHeadClass } from "~/components/ui";
import { listJobsHistory } from "~/functions/library.functions";
import { HISTORY_PAGE } from "~/lib/constants";
import { useLive } from "~/lib/events";
import { num } from "~/lib/format";
import { type HistorySearch, isFiltered, jobQuery } from "~/lib/history-search";
import { localeOf, useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { HistoryFilters } from "./HistoryFilters";

const TYPES = {
  download: m.typeName_download,
  watch: m.typeName_watch,
  workbench: m.type_workbench,
  check: m.typeName_check,
};

const OUTCOMES: Record<JobListRow["outcome"], { label: () => string; tone: string }> = {
  running: { label: m.outcome_running, tone: "text-info" },
  review: { label: m.outcome_review, tone: "text-accent" },
  done: { label: m.outcome_done, tone: "text-ok" },
  failed: { label: m.outcome_failed, tone: "text-danger" },
  undone: { label: m.jobStatus_undone, tone: "text-muted" },
  cancelled: { label: m.jobStatus_cancelled, tone: "text-muted" },
  idle: { label: m.outcome_idle, tone: "text-muted" },
};

/** The second line of a result: how many files, or why it failed. */
function detail(job: JobListRow, localize: (text: string) => string, live?: { done: number; total: number }): string {
  const n = (x: number) => num(x, localeOf());
  const [first, ...more] = job.reasons;
  const reason = first ? `${localize(first.error)}${more.length ? ` ${m.result_more({ n: more.length })}` : ""}` : "";
  const failed = job.failed ? m.result_failedOf({ n: job.failed, total: n(job.files) }) : "";
  switch (job.outcome) {
    case "running": {
      const done = live?.done ?? job.progressDone;
      const total = live?.total ?? job.progressTotal;
      return total ? m.result_running({ done: n(done), total: n(total) }) : "";
    }
    case "review": {
      const open =
        job.waiting < job.files ? m.result_reviewOf({ n: job.waiting, total: n(job.files) }) : m.result_review({ n: job.waiting });
      return failed ? `${open} · ${failed}` : open;
    }
    case "failed":
      // Some files made it: that is said first
      return job.done && failed ? [failed, reason].filter(Boolean).join(" · ") : reason || failed;
    case "done":
      return job.type === "check" ? m.result_checked({ n: job.files }) : m.result_files({ n: job.done });
    case "idle":
      return job.kind === "manual" ? m.result_preview({ n: job.files }) : m.result_files({ n: job.files });
    default:
      return m.result_files({ n: job.files });
  }
}

export function JobHistory({
  search,
  setSearch,
  initial,
}: {
  search: HistorySearch;
  setSearch: (next: Partial<HistorySearch>) => void;
  initial?: JobList;
}) {
  const localize = useLocalize();
  const { progress } = useLive();
  const location = useLocation();
  const dt = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  const limit = search.n ?? HISTORY_PAGE;
  const query = jobQuery(search);
  const { data, isFetching, error } = useQuery({
    queryKey: ["jobs", query, limit],
    queryFn: () => listJobsHistory({ data: { ...query, limit } }),
    initialData: initial,
    placeholderData: (previous) => previous,
  });
  const filtered = isFiltered(search);
  const count = (n?: number) => (n === undefined ? "" : num(n, localeOf()));
  const rows = data?.rows ?? [];
  return (
    <>
      <HistoryFilters
        states={[
          { value: undefined, label: m.history_stateAll() },
          { value: "review", label: m.history_stateReview({ n: count(data?.counts.review) }) },
          { value: "done", label: m.history_stateDone({ n: count(data?.counts.done) }) },
          { value: "failed", label: m.history_stateFailed({ n: count(data?.counts.failed) }) },
        ]}
        state={search.state === "undone" ? undefined : search.state}
        onState={(state) => setSearch({ state })}
        period={search}
        onPeriod={(p) => setSearch({ range: undefined, from: undefined, to: undefined, hour: undefined, ...p })}
        kind={{
          label: m.history_typeFilter(),
          value: search.type ?? "",
          options: [
            { value: "", label: m.type_all() },
            { value: "download", label: m.type_download() },
            { value: "watch", label: m.type_watch() },
            { value: "workbench", label: m.type_workbench() },
            { value: "check", label: m.type_check() },
          ],
          onChange: (type) => setSearch({ type: (type || undefined) as HistorySearch["type"] }),
        }}
        search={{ placeholder: m.history_jobsSearch(), onChange: (q) => setSearch({ q: q || undefined }) }}
      />
      {filtered && data && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
          <span role="status">{m.history_foundJobs({ n: data.total })}</span>
          <Button
            size="sm"
            onClick={() =>
              setSearch({
                q: undefined,
                state: undefined,
                type: undefined,
                range: undefined,
                from: undefined,
                to: undefined,
                hour: undefined,
              })
            }
          >
            {m.history_reset()}
          </Button>
        </div>
      )}
      <ErrorNote error={error} />
      <Panel aria-label={m.history_viewJobs()} className="overflow-hidden">
        {rows.length === 0 ? (
          <p className="m-0 px-5 py-6 text-sm text-muted">{!data ? "…" : filtered ? m.history_nothing() : m.dashboard_noJobs()}</p>
        ) : (
          <>
            <div aria-hidden="true" className={cx(ROW, tableHeadClass, "border-b border-row py-2.5 max-md:hidden")}>
              <div>{m.dashboard_job()}</div>
              <div>{m.history_what()}</div>
              <div>{m.history_typeFilter()}</div>
              <div>{m.history_when()}</div>
              <div>{m.history_outcome()}</div>
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
              {rows.map((job) => {
                // What the stream says of a running job is newer than the list
                const live = job.outcome === "running" ? progress[job.id] : undefined;
                const state = OUTCOMES[job.outcome];
                return (
                  <li key={job.id} className="border-0 border-b border-solid border-row last:border-b-0">
                    <Link
                      to="/jobs/$jobId"
                      params={{ jobId: String(job.id) }}
                      state={{ jobsList: { search, index: location.state.__TSR_index } }}
                      className={cx(ROW, "min-h-11 py-3 text-[13px] text-ink no-underline hover:bg-hover hover:text-ink")}
                    >
                      <span className="font-mono text-soft">#{job.id}</span>
                      <span className="min-w-0 [overflow-wrap:anywhere] max-md:col-span-2 max-md:row-start-2">{job.name}</span>
                      <span className="text-soft max-md:text-xs">{TYPES[job.type]()}</span>
                      <span className="text-soft max-md:text-xs">{dt.format(new Date(job.createdAt))}</span>
                      <span className="flex min-w-0 flex-col max-md:col-span-3 max-md:row-start-3">
                        <span className={cx("font-medium", state.tone)}>{state.label()}</span>
                        <span className="text-xs [overflow-wrap:anywhere] text-muted">{detail(job, localize, live)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Panel>
      {data && data.total > rows.length && (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-muted">
          {m.history_newestJobs({ n: rows.length })}
          <Button size="sm" onClick={() => setSearch({ n: limit + HISTORY_PAGE })} disabled={isFetching}>
            {m.history_loadMore()}
          </Button>
        </div>
      )}
    </>
  );
}

const ROW =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 sm:px-5 md:grid-cols-[64px_minmax(0,1fr)_140px_120px_minmax(0,240px)]";
