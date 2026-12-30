import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Button, ErrorNote, Panel, PanelHeader, Progress } from "~/components/ui";
import { closeContentCheckFn, fixContentFn, getContentCheckFn, startContentCheckFn } from "~/functions/content.functions";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import type { ContentRow, ContentState, Named } from "~/server/content-check.server";

const keyOf = (titleId: number) => ["content-check", titleId];

/** "Severance (2022) · S02E03 · Who Is Alive?": the whole answer, also when it is another title. */
const full = (n: Named) => [n.title, n.code, n.episodeTitle].filter(Boolean).join(" · ");

/** Asks what the files of the title on screen are, or those of one season. */
export function useStartContentCheck(titleId: number, season?: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => startContentCheckFn({ data: { titleId, season } }),
    onSettled: () => client.invalidateQueries({ queryKey: keyOf(titleId) }),
  });
}

export function ContentCheckButton({ titleId, season, className }: { titleId: number; season?: number; className?: string }) {
  const start = useStartContentCheck(titleId, season);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={season === undefined ? undefined : `${m.content_check()}: ${m.content_season({ season })}`}
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        {m.content_check()}
      </button>
      <ErrorNote error={start.error} />
    </>
  );
}

/** What a check found. Nothing is renamed here: the ticked suggestions go to the preview. */
export function ContentCheck({ titleId }: { titleId: number }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: keyOf(titleId),
    queryFn: () => getContentCheckFn({ data: { titleId } }),
    refetchInterval: (q) => (q.state.data?.state === "running" ? 700 : false),
  });
  const close = useMutation({
    mutationFn: () => closeContentCheckFn({ data: { titleId } }),
    onSettled: () => client.invalidateQueries({ queryKey: keyOf(titleId) }),
  });
  const check = query.data;
  const heading = useId();
  const section = useRef<HTMLDivElement>(null);
  const before = useRef<string | undefined>(undefined);
  // Started from further down the page: go to it. Not when the page opens with a result.
  useEffect(() => {
    if (query.data === undefined) return;
    const state = query.data?.state ?? "none";
    if (before.current !== undefined && before.current !== "running" && state !== "none") {
      section.current?.focus({ preventScroll: true });
      section.current?.scrollIntoView({ block: "nearest" });
    }
    before.current = state;
  }, [query.data]);
  if (!check) return <ErrorNote error={query.error} />;
  const running = check.state === "running";
  return (
    <Panel aria-labelledby={heading}>
      <div ref={section} tabIndex={-1} className="scroll-mt-20 outline-none">
        <PanelHeader
          id={heading}
          title={check.season === undefined ? m.content_title() : `${m.content_title()} · ${m.content_season({ season: check.season })}`}
        >
          <Button size="sm" onClick={() => close.mutate()} disabled={close.isPending}>
            {running ? m.common_cancel() : m.common_close()}
          </Button>
        </PanelHeader>
        <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
          <ErrorNote error={close.error} />
          {running && (
            <div className="flex flex-col gap-2">
              <p role="status" className="m-0 text-[13px] text-muted">
                {m.content_running()}
              </p>
              <div className="flex items-center gap-3">
                <Progress label={m.content_title()} value={check.total ? check.done / check.total : 0} indeterminate={!check.total} />
                <span className="font-mono text-xs text-muted">
                  {check.done}/{check.total}
                </span>
              </div>
            </div>
          )}
          {check.state === "cancelled" && <p className="m-0 text-[13px] text-muted">{m.content_cancelled()}</p>}
          {check.state === "failed" && <ErrorNote error={check.error} />}
          {check.state === "done" && <Result key={check.done + check.rows.map((r) => r.id).join()} titleId={titleId} check={check} />}
        </div>
      </div>
    </Panel>
  );
}

const NOTICE = {
  on: () => m.content_sent(),
  off: () => m.content_off(),
  nokey: () => m.content_nokey(),
  limit: () => m.content_limit(),
  access: () => m.content_access(),
  service: () => m.content_service(),
  capped: () => m.content_capped(),
};

/** What only works together, or is blocked together. */
type Group = { id: number; rows: ContentRow[] };

const seasonOf = (n: Named) => n.code?.slice(0, 3);
/** "E03" where the season says nothing new. */
const shortCode = (n: Named, season: string | undefined) => (season && seasonOf(n) === season ? n.code!.slice(3) : (n.code ?? n.title));
/** The season all of them are named in, if it is one. */
const commonSeason = (rows: ContentRow[]) => (new Set(rows.map((r) => seasonOf(r.now))).size === 1 ? seasonOf(rows[0]!.now) : undefined);

function groupsOf(rows: ContentRow[]): Group[] {
  const groups = new Map<number, ContentRow[]>();
  for (const r of rows) groups.set(r.group ?? r.id, [...(groups.get(r.group ?? r.id) ?? []), r]);
  return [...groups].map(([id, members]) => ({ id, rows: members }));
}

const canRun = (g: Group) => g.rows.every((r) => r.fixable);

/** One sentence for what happened to these files. */
function sentence({ rows }: Group): string {
  const season = commonSeason(rows);
  const inSeason = (text: string) => (season ? m.content_inSeason({ season: Number(season.slice(1)), text }) : text);
  const blockers = [...new Set(rows.flatMap((r) => r.occupiedBy ?? []))].filter((name) => !rows.some((r) => r.name === name));
  if (blockers.length) return inSeason(m.content_group_blocked({ n: rows.length, files: blockers.join(", ") }));
  if (rows.some((r) => !r.fixable)) return inSeason(m.content_unfixable());
  const [a, b] = rows;
  const is = (x: ContentRow, y: ContentRow) => x.probably?.title === y.now.title && x.probably?.code === y.now.code;
  if (rows.length === 2 && is(a!, b!) && is(b!, a!))
    return inSeason(m.content_group_swapped({ a: shortCode(a!.now, season), b: shortCode(b!.now, season) }));
  const off = a!.off;
  if (rows.length > 1 && off && rows.every((r) => r.off === off)) {
    const by = off > 0 ? m.content_later({ n: off }) : m.content_earlier({ n: -off });
    return inSeason(m.content_group_shifted({ n: rows.length, off: by }));
  }
  return inSeason(m.content_group_other({ n: rows.length }));
}

function Result({ titleId, check }: { titleId: number; check: ContentState }) {
  const navigate = useNavigate();
  const rows = [...check.rows].sort((a, b) => a.now.title.localeCompare(b.now.title) || (a.now.code ?? "").localeCompare(b.now.code ?? ""));
  const other = rows.filter((r) => r.verdict === "other");
  const unknown = rows.filter((r) => r.verdict === "unknown");
  const fits = rows.filter((r) => r.verdict === "fits");
  const groups = groupsOf(other);
  const runnable = groups.filter(canRun);
  const [ticked, setTicked] = useState(() => new Set(runnable.filter((g) => g.rows.every((r) => r.ticked)).map((g) => g.id)));
  const fileIds = runnable.filter((g) => ticked.has(g.id)).flatMap((g) => g.rows.map((r) => r.id));
  const fix = useMutation({
    mutationFn: () => fixContentFn({ data: { titleId, fileIds } }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });
  const notKnown = rows.filter((r) => r.hash === "unknown").length;

  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="m-0 text-xs text-muted">{NOTICE[check.lookups]()}</p>
        {notKnown > 0 && <p className="m-0 text-xs text-muted">{m.content_hashUnknown({ n: notKnown })}</p>}
      </div>
      <p role="status" className={`m-0 text-sm font-semibold ${other.length ? "text-strong" : unknown.length ? "text-ink" : "text-ok"}`}>
        {!rows.length
          ? m.content_noFiles()
          : other.length
            ? m.content_found({ n: other.length })
            : unknown.length === rows.length
              ? m.content_allUnknown()
              : unknown.length
                ? m.content_nothingButUnknown({ n: unknown.length })
                : m.content_allFit({ n: fits.length })}
      </p>
      {other.length > 0 && (
        <section className="flex flex-col gap-3" aria-label={m.content_other()}>
          {runnable.length > 1 && (
            <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted pointer-coarse:min-h-11">
              <input
                type="checkbox"
                className="size-4 accent-accent-fill pointer-coarse:size-6"
                checked={runnable.every((g) => ticked.has(g.id))}
                onChange={(e) => setTicked(new Set(e.target.checked ? runnable.map((g) => g.id) : []))}
              />
              {m.content_tickAll()}
            </label>
          )}
          {groups.map((g) => (
            <GroupBox
              key={g.id}
              group={g}
              ticked={ticked.has(g.id)}
              onTick={(on) =>
                setTicked((old) => {
                  const next = new Set(old);
                  if (on) next.add(g.id);
                  else next.delete(g.id);
                  return next;
                })
              }
            />
          ))}
          {runnable.length > 0 && (
            // In reach at the end of a long list; above the navigation of the phone
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-line bg-panel py-2.5 phone:bottom-[calc(57px+env(safe-area-inset-bottom))] phone:sm:bottom-[calc(45px+env(safe-area-inset-bottom))]">
              <Button variant="accent" size="sm" disabled={!fileIds.length || fix.isPending} onClick={() => fix.mutate()}>
                {fileIds.length ? m.content_preview({ n: fileIds.length }) : m.content_previewNone()}
              </Button>
              <span className="text-xs text-muted">{fileIds.length ? m.content_previewHint() : m.content_tickFirst()}</span>
            </div>
          )}
          <ErrorNote error={fix.error} />
        </section>
      )}
      {unknown.length > 0 && <Others title={m.content_unknown({ n: unknown.length })} rows={unknown} open={!other.length} />}
      {fits.length > 0 && <Others title={m.content_fits({ n: fits.length })} rows={fits} />}
    </>
  );
}

function GroupBox({ group, ticked, onTick }: { group: Group; ticked: boolean; onTick: (on: boolean) => void }) {
  const id = useId();
  const { rows } = group;
  const box = canRun(group);
  const derived = rows.filter((r) => r.level === "pattern").length;
  const unsure = box && rows.some((r) => r.level !== "sure");
  const season = commonSeason(rows);
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5">
      <div className="flex items-start gap-3">
        {box && (
          <input
            id={id}
            type="checkbox"
            className="mt-0.5 size-4 flex-none scroll-mb-24 accent-accent-fill pointer-coarse:size-6 phone:scroll-mb-44"
            checked={ticked}
            aria-describedby={`${id}-note`}
            onChange={(e) => onTick(e.target.checked)}
          />
        )}
        <div className="flex min-w-0 flex-col gap-0.5">
          <label htmlFor={box ? id : undefined} className="text-sm font-semibold text-strong [overflow-wrap:anywhere]">
            {sentence(group)}
          </label>
          <span id={`${id}-note`} className="flex flex-col text-xs text-muted">
            {derived > 0 && <span>{m.content_group_count({ proven: rows.length - derived, derived })}</span>}
            {unsure && <span>{m.content_group_check()}</span>}
          </span>
        </div>
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {rows.map((r) => (
          <Row key={r.id} row={r} season={season} />
        ))}
      </ul>
    </div>
  );
}

function Others({ title, rows, open }: { title: string; rows: ContentRow[]; open?: boolean }) {
  return (
    <details open={open}>
      <summary className="cursor-pointer text-xs font-semibold tracking-[0.05em] text-dim uppercase hover:text-strong pointer-coarse:py-3">
        {title}
      </summary>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {rows.map((r) => (
          <Row key={r.id} row={r} />
        ))}
      </ul>
    </details>
  );
}

function why(row: ContentRow): string[] {
  const shift = row.shift ?? 0;
  const off = shift > 0 ? m.content_later({ n: shift }) : m.content_earlier({ n: -shift });
  const reason = {
    agrees: undefined,
    evidence: row.level === "one" ? m.content_why_one() : undefined,
    history: m.content_why_history(),
    pattern: m.content_why_pattern({ off }),
    silent: m.content_why_silent(),
    echo: m.content_why_echo(),
    contradiction: m.content_why_contradiction(),
    hint: m.content_why_hint(),
    time: m.content_why_time(),
    twice: m.content_why_twice(),
    double: m.content_why_double(),
    border: m.content_why_border(),
    end: m.content_why_end({ off }),
  }[row.why];
  return [
    reason,
    row.why === "evidence" && row.shift ? m.content_why_shifted({ off }) : undefined,
    row.unanswered ? m.content_unanswered() : undefined,
  ].flatMap((t) => (t ? [String(t)] : []));
}

/** One line per file; what speaks for it is behind "Why?". */
function Row({ row, season }: { row: ContentRow; season?: string }) {
  const localize = useLocalize();
  const said = {
    history: (text: string, says: string) => m.content_trace_history({ text, says }),
    inner: (text: string, says: string) => m.content_trace_inner({ text, says }),
    hash: (_: string, says: string) => m.content_trace_hash({ says }),
  };
  const { now, probably } = row;
  const target = row.verdict === "other" ? probably : undefined;
  const from = now.code ? shortCode(now, season) : now.title;
  const to =
    target &&
    [
      target.title !== now.title || !target.code ? target.title : undefined,
      target.code && (target.title === now.title ? shortCode(target, season) : target.code),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <li>
      <details>
        {/* The line itself opens what speaks for it */}
        <summary className="flex scroll-mb-24 cursor-pointer list-none flex-wrap items-baseline phone:scroll-mb-44 gap-x-2 py-1.5 text-[13px] [overflow-wrap:anywhere] pointer-coarse:py-2.5 [&::-webkit-details-marker]:hidden">
          <span className="font-mono text-muted">{from}</span>
          {target ? (
            <>
              <span aria-hidden="true" className="text-dim">
                →
              </span>
              <span className="sr-only">{m.content_probably()}</span>
              <span className="min-w-0 text-strong">
                <span className="font-mono">{to}</span> {target.episodeTitle}
              </span>
            </>
          ) : (
            <span className="min-w-0 text-ink">{now.episodeTitle}</span>
          )}
          {row.verdict === "other" && row.level === "pattern" && (
            <span className="rounded-md border border-line-3 px-1.5 text-[11px] text-soft">{m.content_level_pattern()}</span>
          )}
          <span className="ml-auto text-xs text-dim underline decoration-dotted underline-offset-2">{m.content_why()}</span>
        </summary>
        <div className="flex flex-col gap-0.5 pb-2 text-xs text-muted [overflow-wrap:anywhere]">
          {row.traces.map((t) => (
            <span key={t.kind}>{said[t.kind](t.text ?? "", t.says ? full(t.says) : "?")}</span>
          ))}
          {why(row).map((t) => (
            <span key={t}>{localize(t)}</span>
          ))}
          <span className="font-mono text-[11px] text-dim">{row.name}</span>
        </div>
      </details>
    </li>
  );
}
