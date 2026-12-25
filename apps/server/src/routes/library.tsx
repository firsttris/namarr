import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { ChevronIcon } from "~/components/icons";
import { Button, buttonClass, cx, ErrorNote, PageHeader, Panel, PathName, Progress, Select, StatusNote, splitPath } from "~/components/ui";
import { checkLibrary, deleteBackupsFn, getBackups, getLibrary, getLibraryReport, keepBackups } from "~/functions/check.functions";
import { BACKUP_DAYS } from "~/lib/constants";
import { useLive } from "~/lib/events";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { type Search, searchString } from "~/lib/search";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/library")({
  validateSearch: (s: Search): { folder?: string } => ({ folder: searchString(s.folder) }),
  loader: () => getLibrary(),
  component: Library,
});

const BUSY = ["pending", "scanning", "matching"];
type Folder = Awaited<ReturnType<typeof getLibrary>>["folders"][number];
type Report = NonNullable<Awaited<ReturnType<typeof getLibraryReport>>>;

function Library() {
  const initial = Route.useLoaderData();
  const search = Route.useSearch();
  const { data } = useQuery({
    queryKey: ["library"],
    queryFn: () => getLibrary(),
    initialData: initial,
    refetchInterval: (q) => (q.state.data?.folders.some((f) => BUSY.includes(f.check?.status ?? "")) ? 2000 : false),
  });
  return (
    <>
      <PageHeader title={m.library_title()} subtitle={m.library_subtitle()} />
      {data.folders.length === 0 ? (
        <Panel className="flex flex-wrap items-center gap-3 px-5 py-5 text-sm text-muted">
          <span className="flex-grow">{m.library_noFolders()}</span>
          <Link to="/settings" search={{ tab: "folders" }} className={buttonClass()}>
            {m.library_addFolder()}
          </Link>
        </Panel>
      ) : (
        data.folders.map((f) => <FolderCheck key={f.path} folder={f} startOpen={data.folders.length === 1 || search.folder === f.path} />)
      )}
      <Backups />
    </>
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
  const busy = BUSY.includes(check?.status ?? "");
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
    enabled: Boolean(check) && !busy && check?.status !== "failed" && open,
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
          <Progress value={live?.total ? live.done / live.total : 0} label={m.library_checking()} text={m.library_checking()} />
        </div>
      )}
      {check?.status === "failed" && <ErrorNote error={localize(check.error ?? "")} />}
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
  const fine =
    !report.wrong.total &&
    !report.duplicates.total &&
    !report.missing.total &&
    !report.unsure &&
    !report.unanswered.length &&
    !report.noDetails.length;
  if (!report.files) return <p className="m-0 border-t border-row px-5 py-4 text-[13px] text-muted">{m.library_empty()}</p>;
  return (
    <div className="flex flex-col border-t border-row">
      {fine && (
        <p role="status" className="m-0 px-5 py-4 text-[13px] text-ok">
          {m.library_allFine({ n: num(report.files), count: report.files })}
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
  const refresh = () => qc.invalidateQueries({ queryKey: ["backups"] });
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
    <Panel aria-labelledby={headingId} className="flex flex-col">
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
              <span className="text-muted">{[formatBytes(b.size, locale), dt.format(new Date(b.at))].join(" · ")}</span>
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
