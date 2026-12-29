import { type ItemStateName, jobTargetRoots } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useLocation, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AnalysisProgress, isAnalyzing } from "~/components/AnalysisProgress";
import { useConfirm } from "~/components/ConfirmDialog";
import { JobSubtitles } from "~/components/JobSubtitles";
import { PreviewTable } from "~/components/PreviewTable";
import { TransferProgress } from "~/components/TransferProgress";
import { Button, buttonClass, cx, ErrorNote, PageHeader, StatusNote } from "~/components/ui";
import { getJob, getJobItems, undoJob } from "~/functions/jobs.functions";
import { useLive } from "~/lib/events";
import { num } from "~/lib/format";
import type { HistorySearch } from "~/lib/history-search";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { finished, OUTCOMES } from "~/lib/outcomes";
import { type Search, searchEnum } from "~/lib/search";
import * as m from "~/paraglide/messages";

const FILTERS: ItemStateName[] = ["ready", "needs_review", "done", "skipped", "failed", "undone"];
const itemState = searchEnum<ItemStateName>([...FILTERS, "parsed", "matched"]);

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The list of jobs a job was opened from: its address, and where in the browser's history it is. */
    jobsList?: { search: HistorySearch; index: number };
  }
}

export const Route = createFileRoute("/jobs/$jobId")({
  ssr: false,
  validateSearch: (s: Search): { state?: ItemStateName } => ({ state: itemState(s.state) }),
  component: JobPage,
});

function JobPage() {
  const jobId = Number(Route.useParams().jobId);
  if (!Number.isSafeInteger(jobId) || jobId < 1) return <ErrorNote error={new Error(m.jobs_error_notFound())} />;
  return <JobDetail key={jobId} jobId={jobId} />;
}

function JobDetail({ jobId }: { jobId: number }) {
  const localize = useLocalize();
  const { state } = Route.useSearch();
  const qc = useQueryClient();
  const { progress, transfers } = useLive();
  const [selected, setSelected] = useState<number>();
  const [ask, confirmDialog] = useConfirm();
  const job = useQuery({ queryKey: ["job", jobId], queryFn: () => getJob({ data: { jobId } }) });
  const items = useQuery({
    queryKey: ["items", jobId, state ?? "all"],
    queryFn: () => getJobItems({ data: { jobId, states: state ? [state] : undefined, limit: 5000 } }),
  });
  const undo = useMutation({
    mutationFn: () => undoJob({ data: { jobId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["items", jobId] }),
  });

  if (job.error) return <ErrorNote error={job.error} />;
  const j = job.data?.job;
  const counts = job.data?.counts;
  const live = progress[jobId];
  const status = live?.status ?? j?.status ?? "";
  const outcome = finished(status, job.data?.outcome);
  const done = live?.done ?? j?.progressDone ?? 0;
  const total = live?.total ?? j?.progressTotal ?? 0;
  const undoAsk = async () => {
    const ok = await ask({
      title: m.confirm_undoJobTitle({ id: jobId }),
      body: m.confirm_undoJobBody({ n: counts?.done ?? 0, source: j?.sourcePaths.join(", ") ?? "" }),
      confirm: m.job_undoJob(),
    });
    if (ok !== null) undo.mutate();
  };

  return (
    <>
      <BackToJobs />
      <PageHeader
        title={m.job_title({ id: jobId })}
        subtitle={
          j ? (
            <span className="[overflow-wrap:anywhere]">
              {`${outcome ? OUTCOMES[outcome].label() : pickMsg(msgGroup.jobStatus, status)} · ${pickMsg(msgGroup.actions, j.config.action) ?? j.config.action} · ${j.sourcePaths.join(", ")}`}
            </span>
          ) : (
            "…"
          )
        }
      >
        <Link to="/rename" search={{ job: jobId }} className={buttonClass()}>
          {m.job_openWorkbench()}
        </Link>
        <Button onClick={undoAsk} disabled={!counts?.done || undo.isPending}>
          {m.job_undoJob()}
        </Button>
      </PageHeader>
      {j && (status === "failed" || (counts?.failed ?? 0) > 0) && <Failure error={j.error} failures={job.data?.failures ?? []} />}
      {isAnalyzing(status) && (
        <div className="rounded-xl border border-line bg-panel px-4 py-3 sm:px-5">
          <AnalysisProgress status={status} done={done} total={total} mode={j?.config.mode} />
        </div>
      )}
      {status === "executing" && (
        <div className="rounded-xl border border-line bg-panel px-4 py-3 sm:px-5">
          <TransferProgress transfer={transfers[jobId]} done={done} total={total} />
        </div>
      )}
      <ErrorNote error={undo.error ?? items.error} />
      {undo.data && (
        <StatusNote tone="ok">
          {m.job_undoResult({ undone: undo.data.undone })}
          {undo.data.failed.length ? m.job_undoFailed({ n: undo.data.failed.length, reason: localize(undo.data.failed[0]!.reason) }) : ""}
        </StatusNote>
      )}
      {j && j.config.action !== "test" && j.config.media !== "music" && <JobSubtitles jobId={jobId} done={counts?.done ?? 0} />}
      <nav aria-label={m.job_filter()} className="flex flex-wrap gap-2">
        <Link
          to="/jobs/$jobId"
          params={{ jobId: String(jobId) }}
          search={{}}
          state={true}
          className={chip(!state)}
          aria-current={!state ? "page" : undefined}
        >
          {m.job_all()}
        </Link>
        {FILTERS.map((s) => (
          <Link
            key={s}
            to="/jobs/$jobId"
            params={{ jobId: String(jobId) }}
            search={{ state: s }}
            state={true}
            className={chip(state === s)}
            aria-current={state === s ? "page" : undefined}
          >
            {pickMsg(msgGroup.states, s)} {counts ? num(counts[s], localeOf()) : ""}
          </Link>
        ))}
      </nav>
      {/* A fixed height only from xl on; below it the table takes most of the screen and the page scrolls on */}
      <section
        aria-label={m.job_files()}
        className="flex h-[70vh] min-h-[360px] flex-col overflow-hidden rounded-xl border border-line bg-panel xl:h-[calc(100dvh-260px)] xl:min-h-[400px]"
      >
        <PreviewTable
          items={items.data?.items ?? []}
          targetRoots={j ? jobTargetRoots(j.config) : []}
          sourceRoot={j?.sourcePaths.length === 1 ? j.sourcePaths[0] : undefined}
          selectedId={selected}
          onSelect={setSelected}
        />
      </section>
      {confirmDialog}
    </>
  );
}

/**
 * Up to the list of jobs. From that list, it is the way back: with its filters and the place in it, however many
 * filters of this page were clicked since.
 */
function BackToJobs() {
  const router = useRouter();
  const location = useLocation();
  const from = location.state.jobsList;
  return (
    <Link
      to="/history"
      search={from?.search ?? { view: "jobs" }}
      onClick={(e) => {
        if (!from || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const back = location.state.__TSR_index - from.index;
        if (back < 1) return;
        e.preventDefault();
        router.history.go(-back);
      }}
      className="-mb-3 inline-flex min-h-6 items-center gap-1.5 self-start text-[13px] font-medium no-underline pointer-coarse:min-h-11"
    >
      <span aria-hidden="true">←</span>
      {m.job_allJobs()}
    </Link>
  );
}

/** Why the job failed: its own error, else those of its failed files. */
function Failure({ error, failures }: { error: string | null; failures: { error: string; n: number }[] }) {
  const localize = useLocalize();
  const reasons = error ? [{ error, n: 1 }] : failures;
  if (!reasons.length) return null;
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-[10px] border border-danger/40 bg-danger/10 px-4 py-3 text-[13px] text-danger">
      {reasons.map((r) => (
        <span key={r.error} className="[overflow-wrap:anywhere]">
          {localize(r.error)}
          {r.n > 1 && ` (${m.result_files({ n: r.n })})`}
        </span>
      ))}
    </div>
  );
}

/** Filter chips like haul's: round, framed; the chosen one raised. */
const chip = (active: boolean) =>
  cx(
    "inline-flex h-9 items-center rounded-full border px-3.5 text-[13px] no-underline pointer-coarse:h-11",
    active ? "border-line-hover bg-active font-medium text-strong" : "border-line-2 text-muted hover:border-line-hover hover:text-strong",
  );
