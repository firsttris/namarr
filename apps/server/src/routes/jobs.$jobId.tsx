import { type ItemStateName, jobTargetRoots } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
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
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { type Search, searchEnum } from "~/lib/search";
import * as m from "~/paraglide/messages";

const FILTERS: ItemStateName[] = ["ready", "needs_review", "done", "skipped", "failed", "undone"];
const itemState = searchEnum<ItemStateName>([...FILTERS, "parsed", "matched"]);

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
  const status = live?.status ?? j?.status ?? "pending";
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
      <PageHeader
        title={m.job_title({ id: jobId })}
        subtitle={
          j ? (
            <span className="[overflow-wrap:anywhere]">
              {`${pickMsg(msgGroup.jobStatus, status)} · ${pickMsg(msgGroup.actions, j.config.action) ?? j.config.action} · ${j.sourcePaths.join(", ")}`}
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

/** Filter chips like haul's: round, framed; the chosen one raised. */
const chip = (active: boolean) =>
  cx(
    "inline-flex h-9 items-center rounded-full border px-3.5 text-[13px] no-underline pointer-coarse:h-11",
    active ? "border-line-hover bg-active font-medium text-strong" : "border-line-2 text-muted hover:border-line-hover hover:text-strong",
  );
