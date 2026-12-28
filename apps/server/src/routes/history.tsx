import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import {
  Button,
  Chip,
  cx,
  ErrorNote,
  inputClass,
  PageHeader,
  Panel,
  PathName,
  StatusNote,
  splitPath,
  tableHeadClass,
} from "~/components/ui";
import { undoJob } from "~/functions/jobs.functions";
import { listHistory } from "~/functions/library.functions";
import { HISTORY_PAGE } from "~/lib/constants";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { removedText } from "~/lib/removed-text";
import { type Search, searchBoolean, searchString } from "~/lib/search";
import { shiftText } from "~/lib/subsync";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/history")({
  validateSearch: (s: Search): { q?: string; undone?: boolean } => ({ q: searchString(s.q), undone: searchBoolean(s.undone) }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => listHistory({ data: { search: deps.q, includeUndone: deps.undone } }),
  component: History,
});

function History() {
  const localize = useLocalize();
  const dt = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  const search = Route.useSearch();
  const initial = Route.useLoaderData();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [q, setQ] = useState(search.q ?? "");
  // Back and forward change the search too. The address is ahead of `search`, which waits for the answer
  const asked = useRouterState({ select: (s) => (s.location.search as { q?: string }).q ?? "" });
  useEffect(() => setQ(asked), [asked]);
  const [until, setUntil] = useState("");
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const [ask, confirmDialog] = useConfirm();
  const { data = initial, isFetching } = useQuery({
    queryKey: ["history", search, limit],
    queryFn: () => listHistory({ data: { search: search.q, includeUndone: search.undone, limit } }),
    initialData: limit === HISTORY_PAGE ? initial : undefined,
    placeholderData: (previous) => previous,
  });
  const undo = useMutation({
    mutationFn: (v: { operationIds?: number[]; jobId?: number; since?: string }) => undoJob({ data: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["history"] }),
  });

  return (
    <>
      <PageHeader title={m.history_title()} subtitle={m.history_subtitle()} />
      <div className="flex flex-wrap items-center gap-3">
        <form
          role="search"
          className="flex min-w-0 flex-grow gap-2 sm:flex-grow-0"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ to: "/history", search: { ...search, q: q || undefined } });
          }}
        >
          <label htmlFor="hq" className="sr-only">
            {m.history_searchLabel()}
          </label>
          <input
            id="hq"
            type="search"
            spellCheck={false}
            autoComplete="off"
            className={cx(inputClass, "min-w-0 flex-grow sm:w-80")}
            placeholder={m.history_searchPlaceholder()}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Button type="submit">{m.common_search()}</Button>
        </form>
        <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
          <input
            type="checkbox"
            checked={Boolean(search.undone)}
            onChange={(e) => navigate({ to: "/history", search: { ...search, undone: e.target.checked || undefined } })}
          />
          {m.history_showUndone()}
        </label>
        <div className="flex-grow max-lg:hidden" />
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!until) return;
            const when = dt.format(new Date(until));
            const ok = await ask({ title: m.history_confirmSince({ when }), body: m.history_confirmSinceBody(), confirm: m.common_undo() });
            if (ok !== null) undo.mutate({ since: new Date(until).toISOString() });
          }}
        >
          <label htmlFor="until" className="text-[13px] text-muted">
            {m.history_undoSince()}
          </label>
          <input id="until" type="datetime-local" className={inputClass} value={until} onChange={(e) => setUntil(e.target.value)} />
          <Button type="submit" disabled={!until || undo.isPending}>
            {m.common_undo()}
          </Button>
        </form>
      </div>
      <ErrorNote error={undo.error} />
      {undo.data && (
        <StatusNote tone="ok">
          {m.history_result({ undone: undo.data.undone })}
          {undo.data.failed.length ? m.history_refused({ n: undo.data.failed.length, reason: localize(undo.data.failed[0]!.reason) }) : ""}
        </StatusNote>
      )}
      <Panel className="overflow-hidden">
        {data.length === 0 ? (
          <p className="m-0 px-5 py-6 text-sm text-muted">{m.history_empty()}</p>
        ) : (
          // A table from md on; on a phone every operation is a card: time, action and job above, the paths below.
          <div role="table" aria-label={m.history_title()} aria-rowcount={data.length + 1}>
            <div role="row" className={cx(ROW, tableHeadClass, "border-b border-row py-2.5 max-md:hidden")}>
              <div role="columnheader">{m.history_time()}</div>
              <div role="columnheader">{m.common_action()}</div>
              <div role="columnheader">{m.history_fromTo()}</div>
              <div role="columnheader">{m.dashboard_job()}</div>
              <div role="columnheader" className="text-right">
                {m.history_undoColumn()}
              </div>
            </div>
            {data.map((op) => {
              const from = splitPath(op.fromPath);
              const to = splitPath(op.toPath);
              return (
                <div key={op.id} role="row" className={cx(ROW, "border-b border-row py-2.5 text-[13px] last:border-b-0")}>
                  <div role="cell" className="text-soft max-md:text-xs">
                    {dt.format(new Date(op.executedAt))}
                  </div>
                  <div role="cell" className="text-soft max-md:text-xs">
                    {op.action === "chapters"
                      ? m.intro_history()
                      : op.action === "tracks" && op.removed
                        ? removedText(op.removed)
                        : (pickMsg({ ...msgGroup.actions, ...msgGroup.pastActions }, op.action) ?? op.action)}
                    {op.shift && <span className="block text-muted">{shiftText(op.shift, localeOf())}</span>}
                  </div>
                  <div role="cell" className="flex min-w-0 flex-col gap-0.5 font-mono text-xs max-md:col-span-4 max-md:row-start-2">
                    <PathName path={op.fromPath} dir={from.dir} file={from.file} dirClassName="text-faint" fileClassName="text-muted" />
                    <span className="flex min-w-0 items-baseline gap-1">
                      <span aria-hidden="true">→</span>
                      <span className="sr-only">{m.history_to()}</span>
                      <PathName path={op.toPath} dir={to.dir} file={to.file} dirClassName="text-dim" fileClassName="text-ink" />
                    </span>
                  </div>
                  <div role="cell" className="max-md:text-xs">
                    {op.jobId && (
                      <Link
                        to="/jobs/$jobId"
                        params={{ jobId: String(op.jobId) }}
                        className="inline-flex min-h-6 min-w-6 items-center font-mono no-underline hover:underline"
                        aria-label={m.job_title({ id: op.jobId })}
                      >
                        #{op.jobId}
                      </Link>
                    )}
                  </div>
                  <div role="cell" className="text-right">
                    {op.undoneAt ? (
                      <Chip tone="muted">{m.history_undone()}</Chip>
                    ) : (
                      <Button
                        size="sm"
                        aria-label={m.history_undoFile({ file: to.file })}
                        onClick={() => undo.mutate({ operationIds: [op.id] })}
                        disabled={undo.isPending}
                      >
                        {m.common_undo()}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
      {/* Only the newest page comes at once: say that there is more instead of stopping silently */}
      {data.length >= limit && (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-muted">
          {m.history_newest({ n: data.length })}
          <Button size="sm" onClick={() => setLimit(limit + HISTORY_PAGE)} disabled={isFetching}>
            {m.history_loadMore()}
          </Button>
        </div>
      )}
      {confirmDialog}
    </>
  );
}

const ROW =
  "grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-4 sm:px-5 md:grid-cols-[130px_110px_minmax(0,1fr)_70px_120px] md:gap-4";
