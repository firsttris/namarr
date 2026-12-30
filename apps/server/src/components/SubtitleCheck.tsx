import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { type PlayTarget, VideoPreviewDialog } from "~/components/LibraryTitleModals";
import { Button, Chip, ErrorNote, Panel, PanelHeader, Progress, StatusNote } from "~/components/ui";
import { applySubsyncFn, closeSubsyncFn, getSubsyncFn, startSubsyncFn } from "~/functions/subsync.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { clockOf, moved, shiftText, verdictText } from "~/lib/subsync";
import * as m from "~/paraglide/messages";
import type { SubtitleRow, SubtitleState } from "~/server/subsync.server";

const keyOf = (titleId: number) => ["subsync", titleId];
/** Steps of the hand, in ms. */
const STEPS = [-1000, -100, 100, 1000];

/** Asks whether the subtitle files of a title, a season or one file fit. */
export function useStartSubtitleCheck(titleId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (only: { season?: number; fileId?: number }) => startSubsyncFn({ data: { titleId, ...only } }),
    onSettled: () => client.invalidateQueries({ queryKey: keyOf(titleId) }),
  });
}

export function SubtitleCheckButton({
  titleId,
  fileId,
  name,
  className,
}: {
  titleId: number;
  fileId: number;
  /** What it is about, for the screen reader where several buttons say the same. */
  name?: string;
  className?: string;
}) {
  const start = useStartSubtitleCheck(titleId);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={name ? `${m.subsync_button()}: ${name}` : undefined}
        disabled={start.isPending}
        onClick={() => start.mutate({ fileId })}
      >
        {m.subsync_button()}
      </button>
      <ErrorNote error={start.error} />
    </>
  );
}

/** What a check found. Nothing is written until the user says so. */
export function SubtitleCheck({
  titleId,
  files,
  shows,
}: {
  titleId: number;
  files: PlayTarget[];
  /** Whether the check of this season, or of these files, stands here. */
  shows: (season: number | undefined, fileIds: number[]) => boolean;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: keyOf(titleId), queryFn: () => getSubsyncFn({ data: { titleId } }) });
  const close = useMutation({
    mutationFn: () => closeSubsyncFn({ data: { titleId } }),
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
  if (
    !shows(
      check.season,
      check.rows.map((r) => r.fileId),
    )
  )
    return null;
  const running = check.state === "running";
  return (
    <Panel aria-labelledby={heading}>
      <div ref={section} tabIndex={-1} className="scroll-mt-20 outline-none">
        <PanelHeader
          id={heading}
          title={check.season === undefined ? m.subsync_button() : `${m.subsync_button()} · ${m.library_season({ n: check.season })}`}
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
                {m.subsync_running()}
              </p>
              <div className="flex items-center gap-3">
                <Progress
                  label={m.subsync_button()}
                  value={check.total ? (check.done + check.share) / check.total : 0}
                  indeterminate={!check.total}
                />
                <span className="font-mono text-xs text-muted">
                  {check.done}/{check.total}
                </span>
              </div>
            </div>
          )}
          {check.state === "cancelled" && <p className="m-0 text-[13px] text-muted">{m.subsync_cancelled()}</p>}
          {check.state === "failed" && <ErrorNote error={check.error} />}
          {check.capped && <p className="m-0 text-[13px] text-muted">{m.subsync_capped({ n: check.total })}</p>}
          {!running && <Result titleId={titleId} check={check} files={files} />}
        </div>
      </div>
    </Panel>
  );
}

type Choice = { on?: boolean; nudge: number };

/** A verdict namarr stands behind: only those come ticked. */
const sure = (row: SubtitleRow) => row.verdict === "offset" || row.verdict === "drift";

function Result({ titleId, check, files }: { titleId: number; check: SubtitleState; files: PlayTarget[] }) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState<Record<number, Choice>>({});
  const [playing, setPlaying] = useState<number | null>(null);
  const choiceOf = (row: SubtitleRow) => {
    const c = chosen[row.id] ?? { nudge: 0 };
    const offsetMs = row.offsetMs + c.nudge;
    const changes = offsetMs !== 0 || row.scale !== 1;
    return { ...c, offsetMs, on: changes && (c.on ?? sure(row)) };
  };
  const going = check.rows.filter((r) => r.state === "done" && choiceOf(r).on);
  const apply = useMutation({
    mutationFn: () =>
      applySubsyncFn({
        data: { titleId, choices: going.map((r) => ({ id: r.id, offsetMs: choiceOf(r).offsetMs, scale: r.scale, revision: r.revision })) },
      }),
    onSuccess: () => setChosen({}),
    onSettled: () => Promise.all([keyOf(titleId), ["library"]].map((queryKey) => client.invalidateQueries({ queryKey }))),
  });
  const row = check.rows.find((r) => r.id === playing);
  const video = row && files.find((f) => f.id === row.fileId);
  const src = (id: number, offsetMs: number, scale: number) => (from: number) =>
    `/api/subsync/${titleId}/${id}?offset=${offsetMs}&scale=${scale}&from=${from}`;

  return (
    <>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {check.rows.map((r) => (
          <Row
            key={r.id}
            row={r}
            choice={choiceOf(r)}
            open={check.rows.length === 1}
            onChange={(c) => setChosen((all) => ({ ...all, [r.id]: c }))}
            onPlay={files.some((f) => f.id === r.fileId) ? () => setPlaying(r.id) : undefined}
          />
        ))}
      </ul>
      {apply.data && apply.data.applied > 0 && <StatusNote tone="ok">{m.subsync_applied({ n: apply.data.applied })}</StatusNote>}
      <ErrorNote error={apply.error} />
      {check.rows.some((r) => r.state === "done" && (choiceOf(r).offsetMs !== 0 || r.scale !== 1)) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button variant="accent" disabled={!going.length || apply.isPending} onClick={() => apply.mutate()}>
            {going.length ? m.subsync_apply({ n: going.length }) : m.subsync_applyNone()}
          </Button>
          <span className="min-w-0 text-[13px] text-muted">{m.subsync_backup()}</span>
        </div>
      )}
      {row && video && (
        <VideoPreviewDialog
          file={video}
          subtitle={{ src: src(row.id, choiceOf(row).offsetMs, row.scale), label: row.name }}
          onClose={() => setPlaying(null)}
        />
      )}
    </>
  );
}

function Row({
  row,
  choice,
  open,
  onChange,
  onPlay,
}: {
  row: SubtitleRow;
  choice: Choice & { offsetMs: number; on: boolean };
  open: boolean;
  onChange: (choice: Choice) => void;
  onPlay?: () => void;
}) {
  const locale = localeOf();
  const localize = useLocalize();
  const changes = choice.offsetMs !== 0 || row.scale !== 1;
  const reference =
    row.reference?.kind === "none"
      ? m.subsync_noSound()
      : row.reference?.kind === "subtitle"
        ? row.reference.language
          ? m.subsync_bySubtitleOf({ language: languageName(row.reference.language, locale) })
          : m.subsync_bySubtitle()
        : m.subsync_bySound();
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <span className="font-mono text-xs [overflow-wrap:anywhere] text-ink">{row.name}</span>
      {row.state === "failed" && <span className="text-[13px] text-danger">{localize(row.reason ?? "")}</span>}
      {row.state === "waiting" && <span className="text-[13px] text-muted">{m.subsync_waiting()}</span>}
      {row.state === "done" && (
        <>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]">
            <Chip tone={row.applied || row.verdict === "fits" ? "ok" : sure(row) ? undefined : "muted"}>
              {row.applied ? m.subsync_adjusted() : verdictText(row, locale)}
            </Chip>
            {!row.applied && <span className="text-muted">{reference}</span>}
          </div>
          {row.reason && <span className="text-[13px] text-danger">{localize(row.reason)}</span>}
          <details open={open || undefined} className="text-[13px]">
            <summary className="w-fit cursor-pointer py-1 text-muted pointer-coarse:py-3">{m.subsync_compare()}</summary>
            <div className="flex flex-col gap-2.5 pt-1.5">
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {row.samples.map((s) => (
                  <li key={`${s.start}-${s.text}`} className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-mono text-xs whitespace-nowrap text-muted">
                      {clockOf(s.start)}
                      {changes && (
                        <>
                          <span aria-hidden="true"> → </span>
                          <span className="sr-only"> {m.history_to()} </span>
                          <span className="text-accent">{clockOf(moved(s.start, choice.offsetMs, row.scale))}</span>
                        </>
                      )}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere] text-soft">{s.text}</span>
                  </li>
                ))}
              </ul>
              <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
                <legend className="sr-only">{m.subsync_byHand({ name: row.name })}</legend>
                {STEPS.map((step) => (
                  <Button
                    key={step}
                    size="sm"
                    aria-label={`${shiftText({ offsetMs: step, scale: 1 }, locale)}: ${row.name}`}
                    onClick={() => onChange({ nudge: choice.nudge + step, on: true })}
                  >
                    {step > 0 ? "+" : "−"}
                    {new Intl.NumberFormat(locale).format(Math.abs(step) / 1000)} s
                  </Button>
                ))}
                {choice.nudge !== 0 && (
                  <Button size="sm" onClick={() => onChange({ nudge: 0 })}>
                    {m.subsync_reset()}
                  </Button>
                )}
                {onPlay && (
                  <Button size="sm" aria-label={`${m.subsync_play()}: ${row.name}`} onClick={onPlay}>
                    ▶ {m.subsync_play()}
                  </Button>
                )}
              </fieldset>
            </div>
          </details>
          {changes && (
            <label className="flex w-fit items-start gap-2 pointer-coarse:min-h-11 pointer-coarse:items-center">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={choice.on}
                onChange={(e) => onChange({ ...choice, on: e.target.checked })}
              />
              <span className="text-[13px] text-soft">
                {m.subsync_change({ shift: shiftText({ offsetMs: choice.offsetMs, scale: row.scale }, locale) })}
              </span>
            </label>
          )}
        </>
      )}
    </li>
  );
}
