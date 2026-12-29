import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button, Chip, cx, ErrorNote, Panel, PathName, StatusNote, splitPath, tableHeadClass } from "~/components/ui";
import { undoJob } from "~/functions/jobs.functions";
import { listActions, prepareActionUndo, runActionUndo } from "~/functions/library.functions";
import { HISTORY_MAX, HISTORY_PAGE } from "~/lib/constants";
import { num } from "~/lib/format";
import { actionQuery, type HistorySearch, isFiltered } from "~/lib/history-search";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { removedText } from "~/lib/removed-text";
import { shiftText } from "~/lib/subsync";
import * as m from "~/paraglide/messages";
import { focusAll, HistoryFilters } from "./HistoryFilters";
import { periodName } from "./PeriodPicker";

export type ActionList = Awaited<ReturnType<typeof listActions>>;

const actionName = (action: string) =>
  action === "chapters" ? m.intro_history() : (pickMsg({ ...msgGroup.actions, ...msgGroup.pastActions }, action) ?? action);

export function ActionHistory({
  search,
  setSearch,
  initial,
}: {
  search: HistorySearch;
  setSearch: (next: Partial<HistorySearch>) => void;
  initial?: ActionList;
}) {
  const localize = useLocalize();
  const qc = useQueryClient();
  const dt = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  const limit = search.n ?? HISTORY_PAGE;
  const query = actionQuery(search);
  const { data, isFetching, error } = useQuery({
    queryKey: ["history", query, limit],
    queryFn: () => listActions({ data: { ...query, limit } }),
    initialData: initial,
    placeholderData: (previous) => previous,
  });
  /** The question of "take all of these back", with the list the server holds for it. */
  const [asked, setAsked] = useState<{ key: string; n: number; along: number; period: string }>();
  const undo = useMutation({
    mutationFn: (v: { operationIds: number[] } | { key: string }) => ("key" in v ? runActionUndo({ data: v }) : undoJob({ data: v })),
    onSettled: () => qc.invalidateQueries({ queryKey: ["history"] }),
  });
  /** The filter the page shows now: a question that was about another one is not asked any more. */
  const filters = JSON.stringify(query);
  const shown = useRef(filters);
  shown.current = filters;
  const prepare = useMutation({
    mutationFn: (v: { query: typeof query; period: string }) => prepareActionUndo({ data: v.query }),
    onSuccess: (r, v) => {
      if (JSON.stringify(v.query) !== shown.current) return;
      undo.reset();
      setAsked({ ...r, period: v.period });
    },
  });
  // Another filter is another question
  // biome-ignore lint/correctness/useExhaustiveDependencies: the trigger, not a value that is read
  useEffect(() => setAsked(undefined), [filters]);
  const cancel = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the question appeared: its safe answer takes the focus
  useEffect(() => cancel.current?.focus(), [asked]);
  // The button and the note come back only with the next draw: the focus goes there then, not into nothing
  const undoable = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const focusNext = useRef<"button" | "note">(undefined);
  useEffect(() => {
    const target = focusNext.current === "button" ? undoable.current : focusNext.current === "note" ? note.current : null;
    if (!target) return;
    focusNext.current = undefined;
    target.focus();
  });
  const close = () => {
    focusNext.current = "button";
    setAsked(undefined);
  };

  const filtered = isFiltered(search);
  const counts = data?.counts;
  /** How many of what is shown can be taken back. */
  const live = search.state === "undone" ? 0 : (counts?.done ?? 0);
  const count = (n?: number) => (n === undefined ? "" : num(n, localeOf()));
  const rows = data?.rows ?? [];
  const reasons = new Map<string, number>();
  for (const f of undo.data?.failed ?? []) reasons.set(localize(f.reason), (reasons.get(localize(f.reason)) ?? 0) + 1);

  return (
    <>
      <HistoryFilters
        states={[
          { value: undefined, label: m.history_stateAll() },
          { value: "done", label: m.history_stateExecuted({ n: count(counts?.done) }) },
          { value: "undone", label: m.history_stateUndone({ n: count(counts?.undone) }) },
        ]}
        state={search.state === "done" || search.state === "undone" ? search.state : undefined}
        onState={(state) => setSearch({ state })}
        period={search}
        onPeriod={(p) => setSearch({ range: undefined, from: undefined, to: undefined, hour: undefined, ...p })}
        kind={{
          label: m.history_actionFilter(),
          value: search.action ?? "",
          options: [{ value: "", label: m.history_actionAll() }, ...(data?.actions ?? []).map((a) => ({ value: a, label: actionName(a) }))],
          onChange: (action) => setSearch({ action: action || undefined }),
        }}
        search={{ placeholder: m.history_pathSearch(), onChange: (q) => setSearch({ q: q || undefined }) }}
      />
      {filtered && data && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
          <span role="status">{m.history_foundActions({ n: data.total })}</span>
          <Button
            size="sm"
            onClick={() => {
              focusAll();
              setSearch({
                q: undefined,
                state: undefined,
                action: undefined,
                range: undefined,
                from: undefined,
                to: undefined,
                hour: undefined,
              });
            }}
          >
            {m.history_reset()}
          </Button>
          <div className="flex-grow" />
          {live > 0 && !asked && (
            <Button
              ref={undoable}
              variant="marked"
              disabled={prepare.isPending || undo.isPending}
              onClick={() => prepare.mutate({ query, period: search.range || search.from ? periodName(search) : "" })}
            >
              {m.history_undoAll({ n: live })}
            </Button>
          )}
        </div>
      )}
      {asked && (
        <div
          role="alertdialog"
          aria-labelledby="undo-ask"
          aria-describedby="undo-ask-body"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-accent bg-panel px-4 py-3 sm:px-5"
          onKeyDown={(e) => e.key === "Escape" && close()}
        >
          <div className="flex min-w-0 flex-grow basis-64 flex-col gap-0.5">
            <div id="undo-ask" className="text-sm font-semibold">
              {m.history_askTitle({ n: asked.n })}
              {asked.period && ` (${asked.period})`}
            </div>
            <div id="undo-ask-body" className="text-[13px] text-muted">
              {m.history_askBody()}
              {asked.along > 0 && ` ${m.history_askAlong({ n: asked.along })}`}
            </div>
          </div>
          <Button ref={cancel} onClick={close}>
            {m.common_cancel()}
          </Button>
          <Button
            variant="accent"
            disabled={!asked.n}
            onClick={() => {
              focusNext.current = "note";
              setAsked(undefined);
              undo.mutate({ key: asked.key });
            }}
          >
            {m.history_undoAsked()}
          </Button>
        </div>
      )}
      {/* One place for what became of the question, also an error: it keeps the focus it was given */}
      <div ref={note} tabIndex={-1} className="flex flex-col gap-2 empty:hidden">
        <ErrorNote error={error ?? prepare.error ?? undo.error} />
        {(undo.isPending || undo.data) && (
          <StatusNote tone={undo.data ? "ok" : undefined}>
            {undo.data ? <span>{m.history_result({ undone: undo.data.undone })}</span> : m.history_undoing()}
            {[...reasons].map(([reason, n]) => (
              <span key={reason} className="text-danger">
                {m.history_refused({ n, reason })}
              </span>
            ))}
          </StatusNote>
        )}
      </div>
      <Panel className="overflow-hidden">
        {rows.length === 0 ? (
          <p className="m-0 px-5 py-6 text-sm text-muted">{!data ? "…" : filtered ? m.history_nothing() : m.history_empty()}</p>
        ) : (
          // A table from md on; on a phone every operation is a card: time, action and job above, the paths below.
          <div role="table" aria-label={m.history_viewActions()} aria-rowcount={rows.length + 1}>
            <div role="row" className={cx(ROW, tableHeadClass, "border-b border-row py-2.5 max-md:hidden")}>
              <div role="columnheader">{m.history_time()}</div>
              <div role="columnheader">{m.common_action()}</div>
              <div role="columnheader">{m.history_fromTo()}</div>
              <div role="columnheader">{m.dashboard_job()}</div>
              <div role="columnheader" className="text-right">
                {m.history_undoColumn()}
              </div>
            </div>
            {rows.map((op) => {
              const from = splitPath(op.fromPath);
              const to = splitPath(op.toPath);
              return (
                <div key={op.id} role="row" className={cx(ROW, "border-b border-row py-2.5 text-[13px] last:border-b-0")}>
                  <div role="cell" className="text-soft max-md:col-start-1 max-md:row-start-1 max-md:text-xs">
                    {dt.format(new Date(op.executedAt))}
                  </div>
                  <div
                    role="cell"
                    className="min-w-0 text-soft [overflow-wrap:anywhere] max-md:col-start-1 max-md:row-start-2 max-md:text-xs"
                  >
                    {op.action === "tracks" && op.removed ? removedText(op.removed) : actionName(op.action)}
                    {op.shift && <span className="block text-muted">{shiftText(op.shift, localeOf())}</span>}
                  </div>
                  <div role="cell" className="flex min-w-0 flex-col gap-0.5 font-mono text-xs max-md:col-span-3 max-md:row-start-3">
                    <PathName path={op.fromPath} dir={from.dir} file={from.file} dirClassName="text-faint" fileClassName="text-muted" />
                    <span className="flex min-w-0 items-baseline gap-1">
                      <span aria-hidden="true">→</span>
                      <span className="sr-only">{m.history_to()}</span>
                      <PathName path={op.toPath} dir={to.dir} file={to.file} dirClassName="text-dim" fileClassName="text-ink" />
                    </span>
                  </div>
                  <div role="cell" className="max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 max-md:text-xs">
                    {op.jobId && (
                      <Link
                        to="/jobs/$jobId"
                        params={{ jobId: String(op.jobId) }}
                        className="inline-flex min-h-6 min-w-6 items-center font-mono no-underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                        aria-label={m.job_title({ id: op.jobId })}
                      >
                        #{op.jobId}
                      </Link>
                    )}
                  </div>
                  <div role="cell" className="text-right max-md:col-start-3 max-md:row-span-2 max-md:row-start-1">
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
      {data && data.total > rows.length && limit < HISTORY_MAX && (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-muted">
          {m.history_newest({ n: rows.length })}
          <Button size="sm" onClick={() => setSearch({ n: limit + HISTORY_PAGE })} disabled={isFetching}>
            {m.history_loadMore()}
          </Button>
        </div>
      )}
    </>
  );
}

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5 px-4 sm:px-5 md:grid-cols-[130px_110px_minmax(0,1fr)_70px_120px] md:gap-4";
