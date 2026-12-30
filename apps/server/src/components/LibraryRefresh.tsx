import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { isAnalyzing } from "~/components/AnalysisProgress";
import { Button, buttonClass, cx, ErrorNote, Panel, Select } from "~/components/ui";
import { cancelMusicScan, checkLibrary, getCheckResult, type getLibrary, setScanHours } from "~/functions/check.functions";
import { cancelJob } from "~/functions/jobs.functions";
import { useLive } from "~/lib/events";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

type Library = Awaited<ReturnType<typeof getLibrary>>;
export type Folder = Library["folders"][number];

/** A folder whose check is running or waiting, as the live events say it. */
type Running = { folder: Folder; status: string; done: number; total: number };

/** "gestern, 21:06", "27.12., 10:33": short enough for the header. */
export function whenText(at: Date | string | number, locale = localeOf(), now = new Date()): string {
  const date = new Date(at);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000);
  const day =
    days === 0 || days === -1
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day")
      : new Intl.DateTimeFormat(locale, {
          day: "2-digit",
          month: "2-digit",
          ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
        }).format(date);
  return `${day}, ${new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date)}`;
}

/** The oldest of the folders' times, so that it never promises too much; undefined: one was never read. */
export function oldestOf(folders: Folder[]): number | undefined {
  if (!folders.length || folders.some((f) => !f.done)) return undefined;
  return Math.min(...folders.map((f) => new Date(f.done!.at).getTime()));
}

/**
 * The checks of the library folders, started here or elsewhere. A run is what was seen running; once none of it
 * runs any more its jobs are what the line below the bar tells about, until it is hidden or the next run starts.
 */
export function useRefresh(folders: Folder[]) {
  const qc = useQueryClient();
  const { progress } = useLive();
  const running: Running[] = folders.flatMap((folder) => {
    const check = folder.check;
    if (!check) return [];
    const live = progress[check.jobId];
    const status = live?.status ?? check.status;
    return isAnalyzing(status)
      ? [{ folder, status, done: live?.done ?? check.progressDone, total: live?.total ?? check.progressTotal }]
      : [];
  });

  type Run = {
    jobs: { jobId: number; name: string }[];
    failed: { name: string; error: unknown }[];
    /** Still being collected: what is seen running now belongs to it, else it starts a new one. */
    open: boolean;
  };
  const NONE: Run = { jobs: [], failed: [], open: false };
  const [run, setRun] = useState<Run>(NONE);
  const join = (a: Run["jobs"], b: Run["jobs"]) => [...new Map([...a, ...b].map((j) => [j.jobId, j])).values()];
  const busy = running.length > 0;
  const seen = running.map((r) => `${r.folder.check!.jobId}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what runs counts
  useEffect(() => {
    if (!busy) {
      if (run.open) void qc.invalidateQueries({ queryKey: ["library"] });
      setRun((r) => ({ ...r, open: false }));
      return;
    }
    const now = running.map((x) => ({ jobId: x.folder.check!.jobId, name: x.folder.name }));
    setRun((r) => (r.open ? { ...r, jobs: join(r.jobs, now) } : { jobs: now, failed: [], open: true }));
  }, [seen, busy]);

  const start = useMutation({
    // One after the other: a folder that cannot be read does not stop the others
    mutationFn: async (which: Folder[]) => {
      const jobs: Run["jobs"] = [];
      const failed: Run["failed"] = [];
      for (const f of which) {
        try {
          jobs.push({ ...(await checkLibrary({ data: { path: f.path } })), name: f.name });
        } catch (error) {
          failed.push({ name: f.name, error });
        }
      }
      return { jobs, failed };
    },
    onMutate: () => setRun({ ...NONE, open: true }),
    onSuccess: async (result) => {
      // Small folders are read before the page hears of them: they count all the same
      setRun((r) => ({ jobs: join(r.jobs, result.jobs), failed: result.failed, open: true }));
      await qc.invalidateQueries({ queryKey: ["library"] });
      const now = qc.getQueryData<Library>(["library"]);
      if (!now?.folders.some((f) => isAnalyzing(f.check?.status ?? ""))) setRun((r) => ({ ...r, open: false }));
    },
  });
  const cancel = useMutation({
    mutationFn: async () => {
      for (const r of running) {
        const { jobId } = r.folder.check!;
        if (jobId < 0) await cancelMusicScan({ data: { path: r.folder.path } });
        else await cancelJob({ data: { jobId } });
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["library"] }),
  });

  return {
    running,
    busy: busy || start.isPending,
    finished: busy || start.isPending ? undefined : run,
    start: (which: Folder[] = folders) => start.mutate(which),
    cancel: () => cancel.mutate(),
    hide: () => setRun(NONE),
    error: cancel.error,
  };
}

export type Refresh = ReturnType<typeof useRefresh>;

/**
 * The small button next to the heading of the library: it opens when the folders were read, reading them, and while
 * that runs the progress.
 */
export function RefreshHeader({
  folders,
  scanHours,
  refresh,
  open,
  onOpen,
}: {
  folders: Folder[];
  scanHours: number;
  refresh: Refresh;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const locale = localeOf();
  const { running, busy } = refresh;

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!wrapper.current?.contains(e.target as Node)) onOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, onOpen]);

  if (!folders.length) return null;
  const current = running.find((r) => r.status !== "pending") ?? running[0];
  const oldest = oldestOf(folders);
  const asOf = m.refresh_asOf({ when: oldest === undefined ? m.refresh_never() : whenText(oldest, locale) });
  const reading = current && current.status !== "pending" ? m.refresh_reading({ name: current.folder.name }) : m.refresh_waiting();
  const progress =
    current && current.total > 0 ? m.refresh_progress({ done: num(current.done, locale), total: num(current.total, locale) }) : "";
  const percent = current?.total ? Math.min(100, (current.done / current.total) * 100) : 0;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the panel it wraps
    <div
      ref={wrapper}
      className="relative -ml-1 flex-shrink-0 @max-[660px]/bar:static @max-[660px]/bar:ml-0"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        onOpen(false);
        toggle.current?.focus();
      }}
      onBlur={(e) => {
        // To somewhere else; a click on something that takes no focus is seen by the listener above
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) onOpen(false);
      }}
    >
      <button
        ref={toggle}
        type="button"
        aria-label={m.refresh_action()}
        title={`${m.refresh_action()}. ${busy ? `${reading} ${progress}`.trim() : asOf}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => onOpen(!open)}
        className="relative grid size-9 cursor-pointer place-items-center rounded-lg border-0 bg-transparent text-muted hover:bg-hover hover:text-strong aria-expanded:bg-hover pointer-coarse:size-11"
      >
        <svg
          aria-hidden="true"
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={cx(busy && "animate-spin text-info motion-reduce:animate-none")}
        >
          <path d="M20 11a8 8 0 1 0-2.3 6" />
          <path d="M20 4v7h-7" />
        </svg>
        {busy && (
          <span aria-hidden="true" className="absolute inset-x-1 bottom-0 h-[3px] overflow-hidden rounded-full bg-line-2">
            <span className="block h-full rounded-full bg-info" style={{ width: `${percent}%` }} />
          </span>
        )}
      </button>
      {/* The folder, not every file of it: that would be read aloud without end */}
      <span role="status" className="sr-only">
        {busy ? reading : ""}
      </span>
      {open && (
        <RefreshPanel id={panelId} folders={folders} scanHours={scanHours} refresh={refresh}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-row px-4 py-3.5">
            {busy ? (
              <>
                <div className="min-w-0 flex-grow basis-48">
                  <div className="flex justify-between gap-3 text-[13px] text-muted">
                    <span className="min-w-0 truncate">{reading}</span>
                    <span className="font-mono">{progress}</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={m.refresh_action()}
                    aria-valuemin={0}
                    aria-valuemax={current?.total || undefined}
                    aria-valuenow={current?.total ? current.done : undefined}
                    className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-panel-2"
                  >
                    <div className="h-full rounded-full bg-info" style={{ width: `${percent}%` }} />
                  </div>
                </div>
                <Button disabled={!running.length} onClick={refresh.cancel}>
                  {m.common_cancel()}
                </Button>
              </>
            ) : (
              <>
                <span className="flex-grow text-[13px] text-muted">{asOf}</span>
                <Button
                  variant="accent"
                  onClick={(e) => {
                    // The button makes way for the progress: the focus stays in the panel
                    e.currentTarget.closest<HTMLElement>("[tabindex]")?.focus();
                    refresh.start();
                  }}
                >
                  {m.refresh_all()}
                </Button>
              </>
            )}
          </div>
        </RefreshPanel>
      )}
    </div>
  );
}

function RefreshPanel({
  id,
  folders,
  scanHours,
  refresh,
  children,
}: {
  id: string;
  folders: Folder[];
  scanHours: number;
  refresh: Refresh;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const locale = localeOf();
  const selectId = useId();
  const localize = useLocalize();
  const save = useMutation({
    mutationFn: (hours: number) => setScanHours({ data: { hours } }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["library"] }), qc.invalidateQueries({ queryKey: ["settings"] })]),
  });
  return (
    <div
      id={id}
      role="group"
      aria-label={m.refresh_panel()}
      // A click into it keeps the focus within
      tabIndex={-1}
      className="absolute top-full left-0 z-20 mt-2 w-[520px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-line-2 bg-panel text-left shadow-lg @max-[660px]/bar:right-0 @max-[660px]/bar:w-auto"
    >
      {children}
      <ul className="m-0 flex max-h-[50vh] list-none flex-col overflow-y-auto p-0">
        {folders.map((f) => (
          <li key={f.path} className="flex items-center gap-3.5 border-b border-row px-4 py-3.5">
            <div className="flex min-w-0 flex-grow flex-col">
              <span className="font-semibold text-strong">{f.name}</span>
              <span className="text-[13px] text-muted">
                <span className="font-mono text-xs break-all">{f.path}</span>,{" "}
                {f.done ? m.refresh_asOfFolder({ when: whenText(f.done.at, locale) }) : m.refresh_neverFolder()}
              </span>
              {/* Also of a run nobody watched, as the automatic one */}
              {f.check?.status === "failed" && <span className="text-[13px] text-danger">{localize(f.check.error ?? "")}</span>}
              {f.done && <LastRun jobId={f.done.jobId} />}
              {f.done && f.done.unsure > 0 && (
                <Link
                  to="/rename"
                  search={{ job: f.done.jobId, show: "unsure" }}
                  className="self-start py-1.5 text-[13px] pointer-coarse:py-3"
                >
                  {m.refresh_unsure({ n: f.done.unsure })}
                </Link>
              )}
            </div>
            <Button aria-label={m.refresh_folder({ name: f.name })} disabled={refresh.busy} onClick={() => refresh.start([f])}>
              {m.refresh_action()}
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-row px-4 py-3">
        <label htmlFor={selectId} className="flex-grow text-sm text-muted">
          {m.settings_libraryScanHours()}
        </label>
        <Select id={selectId} value={String(scanHours)} disabled={save.isPending} onChange={(e) => save.mutate(Number(e.target.value))}>
          <ScanOptions />
        </Select>
      </div>
      <ErrorNote error={save.error} />
      <div className="px-4 py-1">
        <Link to="/settings" search={{ tab: "folders" }} className="flex min-h-11 items-center text-[13px] font-medium">
          {m.refresh_folders()}
        </Link>
      </div>
    </div>
  );
}

const resultOf = (jobId: number) => ({
  queryKey: ["library", "result", jobId],
  queryFn: () => getCheckResult({ data: { jobId } }),
  // A check is over once it is asked about
  staleTime: Number.POSITIVE_INFINITY,
});

/** What the last check of a folder found, also of one that ran by itself; the unsure files have their own link. */
function LastRun({ jobId }: { jobId: number }) {
  const { data, error } = useQuery(resultOf(jobId));
  if (!data) return <ErrorNote error={error} />;
  const { changes, report } = data;
  const news = changes && [
    changes.added > 0 ? m.refresh_new({ n: changes.added }) : "",
    changes.gone > 0 ? m.refresh_gone({ n: changes.gone }) : "",
  ];
  return (
    <span className="flex flex-col text-[13px] text-muted">
      {news && <span>{news.filter(Boolean).join(", ") || m.refresh_nothingNew()}</span>}
      {changes?.empty && <span className="text-accent">{m.refresh_emptyHere()}</span>}
      {report && report.unanswered.length > 0 && <span>{m.library_unanswered({ titles: titlesOf(report.unanswered) })}</span>}
      {report && report.noDetails.length > 0 && <span>{m.library_noDetails({ titles: titlesOf(report.noDetails) })}</span>}
    </span>
  );
}

/** How often the folders are read on their own; the same choices here and in the settings. */
export function ScanOptions() {
  return (
    <>
      <option value="0">{m.settings_libraryScanOff()}</option>
      {[6, 12, 24, 72, 168].map((hours) => (
        <option key={hours} value={hours}>
          {m.settings_libraryScanEvery({ hours })}
        </option>
      ))}
    </>
  );
}

const titlesOf = (titles: string[]) => titles.slice(0, 20).join(", ") + (titles.length > 20 ? " …" : "");

/** What the run brought. It says only what is known, and "all up to date" only where nothing is left open. */
export function RefreshLine({ folders, refresh }: { folders: Folder[]; refresh: Refresh }) {
  const localize = useLocalize();
  const run = refresh.finished;
  const results = useQueries({
    queries: (run?.jobs ?? []).map((j) => resultOf(j.jobId)),
  });
  if (!run || (!run.jobs.length && !run.failed.length)) return <ErrorNote error={refresh.error} />;
  if (results.some((r) => r.isPending)) return null;

  const problems: string[] = run.failed.map((f) =>
    m.refresh_failed({ name: f.name, error: localize(f.error instanceof Error ? f.error.message : String(f.error)) }),
  );
  const unsure: { jobId: number; name: string; n: number }[] = [];
  const unanswered = new Set<string>();
  const noDetails = new Set<string>();
  let added = 0;
  let gone = 0;
  /** Every number only where all of them are known. */
  let counted = run.jobs.length > 0;
  let cancelled = false;
  for (const [i, job] of run.jobs.entries()) {
    const result = results[i]?.data;
    if (!result) {
      problems.push(m.refresh_failed({ name: job.name, error: localize((results[i]?.error as Error | null)?.message ?? "") }));
      counted = false;
      continue;
    }
    if (result.status === "failed") problems.push(m.refresh_failed({ name: job.name, error: localize(result.error ?? "") }));
    if (result.status === "cancelled") cancelled = true;
    if (result.changes?.empty) problems.push(m.refresh_empty({ name: job.name }));
    else if (result.report && result.report.files === 0)
      problems.push(job.jobId < 0 ? m.refresh_noMusic({ name: job.name }) : m.refresh_noVideos({ name: job.name }));
    if (result.changes && result.status !== "failed") {
      added += result.changes.added;
      gone += result.changes.gone;
    } else counted = false;
    if (result.report?.unsure) unsure.push({ jobId: job.jobId, name: job.name, n: result.report.unsure });
    for (const t of result.report?.unanswered ?? []) unanswered.add(t);
    for (const t of result.report?.noDetails ?? []) noDetails.add(t);
  }
  // Stopped by hand: what was read so far is no news
  if (cancelled && !problems.length) return null;
  const clean = !problems.length && !unanswered.size && !noDetails.size && !cancelled;
  const every = folders.every((f) => run.jobs.some((j) => j.name === f.name));
  const heading = !clean
    ? m.refresh_partly()
    : every
      ? m.refresh_allFine()
      : m.refresh_folderFine({ name: run.jobs.map((j) => j.name).join(", ") });
  const news = [added > 0 ? m.refresh_new({ n: added }) : "", gone > 0 ? m.refresh_gone({ n: gone }) : ""].filter(Boolean).join(", ");
  return (
    <Panel
      className={cx(
        "flex flex-wrap items-center gap-x-5 gap-y-1 px-5 py-3 text-sm",
        clean ? "border-ok/50 bg-ok/10" : "border-accent/50 bg-accent/10",
      )}
    >
      <div role="status" className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
        <span className={cx("font-semibold", clean ? "text-ok" : "text-accent")}>{heading}</span>
        {counted && <span className="text-muted">{news || m.refresh_nothingNew()}</span>}
        {problems.map((p) => (
          <span key={p}>{p}</span>
        ))}
        {unanswered.size > 0 && <span>{m.library_unanswered({ titles: titlesOf([...unanswered]) })}</span>}
        {noDetails.size > 0 && <span>{m.library_noDetails({ titles: titlesOf([...noDetails]) })}</span>}
      </div>
      {unsure.map((u) => (
        <Link
          key={u.jobId}
          to="/rename"
          search={{ job: u.jobId, show: "unsure" }}
          className="inline-flex min-h-11 items-center font-medium"
        >
          {run.jobs.length > 1 ? m.refresh_unsureIn({ n: u.n, name: u.name }) : m.refresh_unsureShow({ n: u.n })}
        </Link>
      ))}
      <span className="flex-grow" />
      <button
        type="button"
        onClick={refresh.hide}
        className={cx(buttonClass({ size: "sm" }), "border-transparent bg-transparent text-muted")}
      >
        {m.refresh_hide()}
      </button>
    </Panel>
  );
}
