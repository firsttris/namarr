import { jobTypeOf } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { AnalysisProgress, isAnalyzing } from "~/components/AnalysisProgress";
import { useConfirm } from "~/components/ConfirmDialog";
import { DayBars, Shares, type Tone } from "~/components/charts";
import { FirstSteps } from "~/components/FirstSteps";
import { InboxRow } from "~/components/InboxRow";
import { PlusIcon, SearchIcon } from "~/components/icons";
import { MatchPicker } from "~/components/MatchPicker";
import { TrackTasks } from "~/components/TrackTasks";
import { TransferProgress } from "~/components/TransferProgress";
import {
  Button,
  buttonClass,
  Chip,
  cx,
  ErrorNote,
  PageHeader,
  Panel,
  PanelHeader,
  Progress,
  StatusNote,
  tableHeadClass,
} from "~/components/ui";
import { cancelJob, undoJob } from "~/functions/jobs.functions";
import { approveInbox, assignInbox, getDashboard } from "~/functions/library.functions";
import { AUTO_APPROVE } from "~/lib/constants";
import { useLive } from "~/lib/events";
import { ago, greeting, num, pct } from "~/lib/format";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { finished, OUTCOMES } from "~/lib/outcomes";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/")({
  loader: () => getDashboard(),
  component: Dashboard,
});

function Dashboard() {
  const n = (x: number) => num(x, localeOf());
  const localize = useLocalize();
  const initial = Route.useLoaderData();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { progress, transfers } = useLive();
  const { data = initial } = useQuery({ queryKey: ["dashboard"], queryFn: () => getDashboard(), initialData: initial });
  const [q, setQ] = useState("");
  // Finished steps stay for this visit, with the way on; the next one starts without them
  const [stepsSeen, setStepsSeen] = useState(false);
  const steps = data.firstSteps;
  const stepsOpen = Boolean(steps && !(steps.source && steps.library && steps.watch));
  useEffect(() => {
    if (stepsOpen) setStepsSeen(true);
  }, [stepsOpen]);
  const showSteps = Boolean(steps) && (stepsOpen || stepsSeen);
  const [ask, confirmDialog] = useConfirm();
  const [assigning, setAssigning] = useState<(typeof data.inbox)[number] | null>(null);
  // The time of day only in the browser: the server's clock and time zone may differ (no hydration mismatch)
  const [hello, setHello] = useState<string>();
  useEffect(() => setHello(greeting()), []);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["shell"] });
  };
  const approve = useMutation({
    mutationFn: (v: { itemIds?: number[]; minConfidence?: number }) => approveInbox({ data: v }),
    onSuccess: refresh,
  });
  const undo = useMutation({ mutationFn: (jobId: number) => undoJob({ data: { jobId } }), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: (jobId: number) => cancelJob({ data: { jobId } }), onSuccess: refresh });

  const { stats } = data;
  const activeFolders = data.watchFolders.filter((f) => f.enabled).length;
  const { sure } = data.inboxShares;
  // What needs the user: files to check, and downloads that failed or wait for a captcha
  const waiting = stats.inboxOpen + data.downloads;
  const renamedDays = stats.renamedByDay.reduce((s, d) => s + d.files, 0);
  const inboxParts: { name: string; value: number; tone: Tone }[] = [
    { name: m.dashboard_shareSure({ pct: pct(AUTO_APPROVE) }), value: sure, tone: "fine" },
    { name: m.dashboard_shareCheck(), value: data.inboxShares.check, tone: "you" },
    { name: m.dashboard_shareUnmatched(), value: data.inboxShares.unmatched, tone: "empty" },
  ];

  const approveSure = async () => {
    const ok = await ask({
      title: m.confirm_approveTitle({ pct: pct(AUTO_APPROVE) }),
      body: m.confirm_approveCount({ n: sure }),
      confirm: m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) }),
    });
    if (ok !== null) approve.mutate({ minConfidence: AUTO_APPROVE });
  };
  const undoJobAsk = async (job: (typeof data.jobs)[number]) => {
    const ok = await ask({
      title: m.confirm_undoJobTitle({ id: job.id }),
      body: m.confirm_undoJobBody({ n: job.progressDone, source: job.sourcePaths.join(", ") }),
      confirm: m.job_undoJob(),
    });
    if (ok !== null) undo.mutate(job.id);
  };

  return (
    <>
      <PageHeader
        title={hello ?? m.nav_dashboard()}
        tab={m.nav_dashboard()}
        subtitle={m.dashboard_subtitle({ folders: activeFolders, inbox: stats.inboxOpen })}
      >
        <form
          role="search"
          className="flex h-11 w-full items-center gap-2 rounded-[10px] border border-line-3 bg-field px-3.5 focus-within:border-accent focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent sm:w-80"
          onSubmit={(e) => {
            e.preventDefault();
            const job = /^#(\d+)$/.exec(q.trim())?.[1];
            if (job) navigate({ to: "/jobs/$jobId", params: { jobId: job } });
            else navigate({ to: "/history", search: { q } });
          }}
        >
          <span className="text-muted">
            <SearchIcon />
          </span>
          <label htmlFor="q" className="sr-only">
            {m.dashboard_search()}
          </label>
          {/* The form draws the focus ring around field and icon (focus-within) */}
          <input
            id="q"
            type="search"
            value={q}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setQ(e.target.value)}
            placeholder={m.dashboard_searchPlaceholder()}
            className="min-w-0 flex-grow border-0 bg-transparent text-sm text-ink focus:outline-none"
          />
        </form>
        <Link to="/rename" className={buttonClass({ variant: "accent", size: "lg", className: "max-sm:w-full" })}>
          <PlusIcon /> {m.dashboard_newJob()}
        </Link>
      </PageHeader>
      {showSteps && data.firstSteps ? <FirstSteps steps={data.firstSteps} /> : null}
      {data.noFolders && !showSteps && (
        <Panel role="status" className="flex flex-wrap items-center gap-4 border-accent/40 p-5">
          <div className="flex min-w-0 flex-grow basis-60 flex-col gap-1">
            <div className="text-sm font-semibold">{m.dashboard_noFoldersTitle()}</div>
            <div className="text-[13px] text-muted">{m.dashboard_noFoldersText()}</div>
          </div>
          <Link to="/settings" search={{ tab: "folders" }} className={buttonClass()}>
            {m.dashboard_noFoldersAction()}
          </Link>
        </Panel>
      )}

      <section aria-label={m.dashboard_stats()} className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat
          label={m.dashboard_renamedToday()}
          value={n(stats.renamedToday)}
          unit={m.dashboard_files()}
          chart={
            <DayBars
              days={stats.renamedByDay.map((d) => ({ name: m.dashboard_dayFiles({ day: dayName(d.day), n: d.files }), value: d.files }))}
            />
          }
          detail={m.dashboard_lastDays({ n: renamedDays, days: stats.renamedByDay.length })}
        />
        <Stat
          label={m.dashboard_inboxOpen()}
          value={n(waiting)}
          unit={waiting ? m.dashboard_needYou() : m.dashboard_nothingOpen()}
          highlight={waiting > 0}
          chart={stats.inboxOpen > 0 && <Shares parts={inboxParts} />}
          detail={
            data.downloads
              ? m.dashboard_openParts({ files: n(stats.inboxOpen), n: data.downloads })
              : inboxParts
                  .filter((p) => p.value > 0)
                  .map((p) => `${n(p.value)} ${p.name}`)
                  .join(" · ") || undefined
          }
          action={waiting > 0 ? { to: "/inbox", label: m.dashboard_openInbox() } : undefined}
        />
        <Stat
          label={m.dashboard_autoRate()}
          value={stats.autoRate === null ? "–" : pct(stats.autoRate)}
          unit={stats.autoRate === null ? m.dashboard_noData() : m.dashboard_last7Days()}
          chart={
            stats.autoFiles.total > 0 && (
              <Shares
                parts={[
                  { name: m.dashboard_shareAuto(), value: stats.autoFiles.auto, tone: "fine" },
                  { name: m.dashboard_shareReview(), value: stats.autoFiles.total - stats.autoFiles.auto, tone: "empty" },
                ]}
              />
            )
          }
          detail={
            stats.autoFiles.total > 0 ? m.dashboard_autoFiles({ auto: n(stats.autoFiles.auto), n: stats.autoFiles.total }) : undefined
          }
        />
        <Stat
          label={m.dashboard_undoable()}
          value={n(stats.undoable)}
          unit={m.common_operations()}
          action={stats.undoable > 0 ? { to: "/history", label: m.dashboard_toHistory() } : undefined}
        />
      </section>

      <ErrorNote error={approve.error ?? undo.error ?? cancel.error} />
      {approve.data && <StatusNote>{m.inbox_result({ done: approve.data.done, approved: approve.data.approved })}</StatusNote>}
      {undo.data && (
        <StatusNote tone="ok">
          {m.job_undoResult({ undone: undo.data.undone })}
          {undo.data.failed.length ? m.job_undoFailed({ n: undo.data.failed.length, reason: localize(undo.data.failed[0]!.reason) }) : ""}
        </StatusNote>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel aria-labelledby="inbox-h" className="flex flex-col">
          <PanelHeader title={m.dashboard_waiting()} id="inbox-h">
            {sure > 0 && (
              <Button onClick={approveSure} disabled={approve.isPending}>
                {m.dashboard_approveAbove({ pct: pct(AUTO_APPROVE) })}
              </Button>
            )}
          </PanelHeader>
          {data.inbox.length === 0 ? (
            <p className="m-0 px-5 py-8 text-sm text-muted">{m.dashboard_inboxEmpty()}</p>
          ) : (
            data.inbox.map((entry, i) => (
              <InboxRow
                key={entry.item.id}
                entry={entry}
                last={i === data.inbox.length - 1}
                busy={approve.isPending}
                onApprove={() => approve.mutate({ itemIds: [entry.item.id] })}
                onAssign={() => setAssigning(entry)}
              />
            ))
          )}
          {data.inboxTotal > 0 && (
            <Link to="/inbox" className="mt-auto border-t border-line px-5 py-3.5 text-[13px] font-medium no-underline">
              {m.dashboard_inboxAll({ n: data.inboxTotal })}
            </Link>
          )}
        </Panel>

        <Panel aria-labelledby="watch-h" className="flex flex-col">
          <PanelHeader title={m.nav_watch()} id="watch-h" />
          <div className="flex flex-col gap-3 p-4">
            {data.watchFolders.length === 0 && (
              <p className="m-0 text-sm text-muted">
                {m.dashboard_noWatchFolders()} <Link to="/watch">{m.dashboard_createNow()}</Link>
              </p>
            )}
            {data.watchFolders.map((f) => (
              <div key={f.id} className="flex flex-col gap-2.5 rounded-[10px] border border-line-2 bg-panel-2 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cx("h-2 w-2 rounded-full", !f.enabled ? "bg-faint" : f.inboxCount ? "bg-accent" : "bg-ok")} />
                  <div className="min-w-0 flex-grow text-sm font-semibold">{f.name}</div>
                  <div className={cx("text-xs", f.inboxCount ? "text-accent" : "text-muted")}>
                    {f.inboxCount ? m.dashboard_inInbox({ n: f.inboxCount }) : f.enabled ? ago(f.lastEventAt) : m.dashboard_paused()}
                  </div>
                </div>
                <div className="font-mono text-xs [overflow-wrap:anywhere] text-soft">
                  {f.path} → {f.targets.movie && f.targets.movie === f.targets.series ? f.targets.movie : m.targets_library()}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Chip>{f.autoThreshold === null ? m.dashboard_alwaysReview() : m.dashboard_autoFrom({ pct: pct(f.autoThreshold) })}</Chip>
                  <Chip>{m.dashboard_stableSeconds({ n: f.stableSeconds })}</Chip>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* A table from md on; on a phone each job is a small card (the same cells, stacked) */}
      <TrackTasks />
      <TrackTasks kind="chapters" />
      <Panel aria-labelledby="jobs-h" className="overflow-hidden">
        <div className="flex items-center border-b border-line px-4 py-3.5 sm:px-5 sm:py-4">
          <h2 id="jobs-h" className="m-0 flex-grow text-base font-semibold">
            {m.dashboard_recentJobs()}
          </h2>
          <Link
            to="/history"
            search={{ view: "jobs" }}
            className="inline-flex min-h-6 items-center text-[13px] font-medium no-underline pointer-coarse:min-h-11"
          >
            {m.dashboard_allJobs()}
          </Link>
        </div>
        {data.jobs.length === 0 ? (
          <p className="m-0 px-5 py-6 text-sm text-muted">{m.dashboard_noJobs()}</p>
        ) : (
          <div role="table" aria-labelledby="jobs-h">
            <div role="row" className={cx(JOB_ROW, tableHeadClass, "border-b border-row py-2.5 max-md:hidden")}>
              <div role="columnheader">{m.dashboard_job()}</div>
              <div role="columnheader">{m.common_source()}</div>
              <div role="columnheader">{m.dashboard_trigger()}</div>
              <div role="columnheader">{m.dashboard_progress()}</div>
              <div role="columnheader" className="text-right">
                {m.common_action()}
              </div>
            </div>
            {data.jobs.map((job, i) => {
              const live = progress[job.id];
              const status = live?.status ?? job.status;
              const done = live?.done ?? job.progressDone;
              const total = live?.total ?? job.progressTotal;
              const running = isAnalyzing(status) || status === "executing";
              // Done keeps its full bar; anything else that is over is said in words, as in the list of jobs
              const outcome = finished(status, job.outcome);
              const said = outcome && outcome !== "done" ? OUTCOMES[outcome] : undefined;
              return (
                <div key={job.id} role="row" className={cx(JOB_ROW, "py-3 text-[13px]", i < data.jobs.length - 1 && "border-b border-row")}>
                  <div role="cell">
                    <Link
                      to="/jobs/$jobId"
                      params={{ jobId: String(job.id) }}
                      className="inline-flex min-h-6 items-center font-mono text-soft no-underline hover:text-strong"
                    >
                      #{job.id}
                    </Link>
                  </div>
                  <div
                    role="cell"
                    className="min-w-0 truncate font-mono max-md:col-span-2 max-md:row-start-2"
                    title={job.sourcePaths.join(", ")}
                  >
                    {job.sourcePaths.join(", ")}
                  </div>
                  <div role="cell" className="text-soft max-md:text-xs">
                    {pickMsg(msgGroup.jobTypes, jobTypeOf(job.kind, job.config.check))}
                    <span className="block text-xs text-faint max-md:inline max-md:before:content-['_·_']">
                      {pickMsg(msgGroup.actions, job.config.action) ?? job.config.action}
                    </span>
                  </div>
                  <div role="cell" className="min-w-0 max-md:col-span-2 max-md:row-start-3">
                    {status === "executing" && transfers[job.id] ? (
                      <TransferProgress compact transfer={transfers[job.id]} done={done} total={total} />
                    ) : isAnalyzing(status) ? (
                      <AnalysisProgress
                        compact
                        status={status}
                        done={done}
                        total={total}
                        mode={job.config.mode}
                        label={m.job_title({ id: job.id })}
                      />
                    ) : said ? (
                      outcome === "undone" ? (
                        <Chip tone="muted">{said.label()}</Chip>
                      ) : (
                        <span className={cx("text-xs font-medium", said.tone)}>{said.label()}</span>
                      )
                    ) : (
                      <div className="flex items-center gap-2.5">
                        <Progress
                          value={total ? done / total : status === "done" ? 1 : 0}
                          tone={running ? "accent" : "info"}
                          label={m.job_title({ id: job.id })}
                          text={total ? `${n(done)} / ${n(total)}` : pickMsg(msgGroup.jobStatus, status)}
                        />
                        <span className="text-xs whitespace-nowrap text-soft">
                          {total ? `${n(done)} / ${n(total)}` : pickMsg(msgGroup.jobStatus, status)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div role="cell" className="text-right max-md:col-start-3 max-md:row-span-3 max-md:row-start-1 max-md:self-start">
                    {running ? (
                      <Button size="sm" onClick={() => cancel.mutate(job.id)}>
                        {m.common_cancel()}
                      </Button>
                    ) : status === "done" && job.config.action !== "test" ? (
                      <Button size="sm" onClick={() => undoJobAsk(job)} disabled={undo.isPending}>
                        {m.common_undo()}
                      </Button>
                    ) : (
                      <Link to="/rename" search={{ job: job.id }} className={buttonClass({ size: "sm" })}>
                        {m.common_open()}
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
      <MatchPicker
        item={assigning?.item ?? null}
        onClose={() => setAssigning(null)}
        onPick={async (c, remember) => {
          await assignInbox({ data: { itemIds: [assigning!.item.id], match: { id: c.id, kind: c.kind }, remember } });
          refresh();
        }}
      />
      {confirmDialog}
    </>
  );
}

/** "Mon, Dec 14" for the date of a day ("2026-12-14", the server's day), in the page's language. */
const dayName = (day: string) => {
  const [y, mo, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(localeOf(), { weekday: "short", day: "numeric", month: "short" }).format(new Date(y!, mo! - 1, d));
};

const JOB_ROW =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 sm:px-5 md:grid-cols-[72px_minmax(0,1fr)_150px_200px_110px] md:gap-4";

function Stat({
  label,
  value,
  unit,
  highlight,
  chart,
  detail,
  action,
}: {
  label: string;
  value: string;
  unit: string;
  highlight?: boolean;
  /** A small chart of what `detail` says in words (hidden from screen readers). */
  chart?: ReactNode;
  detail?: string;
  /** The step the number asks for ("Eingang öffnen"). */
  action?: { to: "/inbox" | "/history"; label: string };
}) {
  return (
    <div
      className={cx(
        "flex flex-col gap-1.5 rounded-xl border bg-panel px-4 py-3.5 sm:px-5 sm:py-[18px]",
        highlight ? "border-accent" : "border-line",
      )}
    >
      <div className="text-[13px] text-dim">{label}</div>
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        <div className={cx("font-mono text-[22px] font-medium sm:text-[28px]", highlight && "text-accent")}>{value}</div>
        <div className="text-[13px] text-dim">{unit}</div>
      </div>
      {chart && <div className="flex h-8 items-center">{chart}</div>}
      {detail && <div className="text-[13px] text-dim">{detail}</div>}
      {action && (
        <Link to={action.to} className="mt-auto inline-flex min-h-6 items-center self-start text-[13px] font-medium">
          {action.label} →
        </Link>
      )}
    </div>
  );
}
