import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { Clip } from "~/components/ConvertedPlayer";
import { type PlayTarget, VideoPreviewDialog } from "~/components/LibraryTitleModals";
import { Button, Chip, cx, ErrorNote, inputClass, Panel, PanelHeader, Progress } from "~/components/ui";
import { closeIntroFn, findIntroFn, getIntroFn, writeIntroFn } from "~/functions/intro.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { clockText, episodeCode as code, type Draft, draftOf, isSplit, type Kind, overlapsCredits, parseClock, pickOf } from "~/lib/intro";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { IntroRow, IntroState } from "~/server/intro.server";

const keyOf = (titleId: number) => ["intro", titleId];
/** Seconds played before and after a boundary. */
const AROUND = 5;

const kindName = (kind: Kind) => (kind === "intro" ? m.intro_intro() : m.intro_credits());

/** Starts the search for one season. */
export function FindIntroButton({ titleId, season, className }: { titleId: number; season: number; className?: string }) {
  const client = useQueryClient();
  const start = useMutation({
    mutationFn: () => findIntroFn({ data: { titleId, season } }),
    onSettled: () => client.invalidateQueries({ queryKey: keyOf(titleId) }),
  });
  const localize = useLocalize();
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={`${m.intro_find()}: ${m.library_season({ n: season })}`}
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        {m.intro_find()}
      </button>
      <ErrorNote error={start.error && localize(start.error.message)} />
    </>
  );
}

/** What the search found: listen, correct, tick, write. */
export function IntroFinder({ titleId }: { titleId: number }) {
  const client = useQueryClient();
  const localize = useLocalize();
  const query = useQuery({
    queryKey: keyOf(titleId),
    queryFn: () => getIntroFn({ data: { titleId } }),
    refetchInterval: (q) => (q.state.data?.state === "running" ? 700 : false),
  });
  const close = useMutation({
    mutationFn: () => closeIntroFn({ data: { titleId } }),
    onSettled: () => client.invalidateQueries({ queryKey: keyOf(titleId) }),
  });
  const intro = query.data;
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
  if (!intro) return <ErrorNote error={query.error} />;
  const running = intro.state === "running";
  return (
    <Panel aria-labelledby={heading}>
      <div ref={section} tabIndex={-1} className="scroll-mt-20 outline-none">
        <PanelHeader id={heading} title={m.intro_title({ season: intro.season })}>
          <Button size="sm" onClick={() => close.mutate()} disabled={close.isPending}>
            {running ? m.common_cancel() : m.common_close()}
          </Button>
        </PanelHeader>
        <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
          <ErrorNote error={close.error} />
          {running && (
            <div className="flex flex-col gap-2">
              <p role="status" className="m-0 text-[13px] text-muted">
                {m.intro_running()}
              </p>
              <div className="flex items-center gap-3">
                <Progress label={m.intro_find()} value={intro.progress} indeterminate={!intro.progress} />
                <span className="font-mono text-xs text-muted">{Math.round(intro.progress * 100)} %</span>
              </div>
            </div>
          )}
          {intro.state === "cancelled" && <p className="m-0 text-[13px] text-muted">{m.intro_cancelled()}</p>}
          {intro.state === "failed" && <ErrorNote error={intro.error && localize(intro.error)} />}
          {intro.state === "done" && <Result titleId={titleId} intro={intro} />}
        </div>
      </div>
    </Panel>
  );
}

type Playing = { file: PlayTarget; clip: Clip };

function Result({ titleId, intro }: { titleId: number; intro: IntroState }) {
  const locale = localeOf();
  const client = useQueryClient();
  const localize = useLocalize();
  /** What was changed by hand, by file and kind; the rest follows the search. */
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [playing, setPlaying] = useState<Playing | null>(null);
  const draft = (row: IntroRow, kind: Kind) => drafts[`${row.fileId}-${kind}`] ?? draftOf(row, kind);
  const change = (row: IntroRow, kind: Kind, to: Partial<Draft>) =>
    setDrafts((all) => ({ ...all, [`${row.fileId}-${kind}`]: { ...draft(row, kind), ...to } }));

  const picks = intro.rows.flatMap((row) => pickOf(row, (kind) => draft(row, kind)) ?? []);
  const chosen = intro.rows.filter((r) => picks.some((p) => p.fileId === r.fileId));
  const size = chosen.reduce((n, r) => n + (r.scan?.size ?? 0), 0);
  const hardlinked = chosen.filter((r) => r.scan?.hardlinked).length;

  const write = useMutation({
    mutationFn: () => writeIntroFn({ data: { titleId, picks } }),
    onSuccess: async () => {
      // Queued: not ticked any more, so that a second click writes nothing twice
      setDrafts((all) => {
        const next = { ...all };
        for (const row of chosen)
          for (const kind of ["intro", "credits"] as const) next[`${row.fileId}-${kind}`] = { ...draft(row, kind), ticked: false };
        return next;
      });
      await client.invalidateQueries({ queryKey: ["tracks"] });
    },
  });

  return (
    <>
      <p className="m-0 text-[13px] text-soft">{m.intro_explain()}</p>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {intro.rows.map((row) => (
          <li key={row.fileId} className="flex flex-col gap-2 py-3 first:pt-0">
            <h3 className="m-0 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
              {code(row)} <span className="min-w-0 font-mono text-xs font-normal text-muted [overflow-wrap:anywhere]">{row.file}</span>
            </h3>
            {row.refused ? (
              <p className="m-0 text-[13px] text-accent">{localize(row.refused)}</p>
            ) : (
              (["intro", "credits"] as const).map((kind) => (
                <Stretch
                  key={kind}
                  row={row}
                  kind={kind}
                  draft={draft(row, kind)}
                  overlaps={kind === "intro" && overlapsCredits(row, (k) => draft(row, k))}
                  onChange={(to) => change(row, kind, to)}
                  onPlay={(at, edge) =>
                    setPlaying({
                      file: {
                        id: row.fileId,
                        label: `${code(row)} · ${m.intro_clip({
                          kind: kindName(kind),
                          edge: edge === "start" ? m.intro_edgeStart() : m.intro_edgeEnd(),
                          time: clockText(at),
                        })}`,
                        path: row.file,
                        quality: null,
                        size: row.scan?.size ?? 0,
                      },
                      clip: { from: Math.max(0, at - AROUND), until: at + AROUND },
                    })
                  }
                />
              ))
            )}
          </li>
        ))}
      </ul>
      <details className="text-[13px] text-muted">
        <summary className="w-fit cursor-pointer py-1 pointer-coarse:py-3">{m.intro_players()}</summary>
        <ul className="m-0 flex flex-col gap-1 pl-5">
          <li>{m.intro_playerJellyfin()}</li>
          <li>{m.intro_playerMpv()}</li>
          <li>{m.intro_playerPlex()}</li>
        </ul>
      </details>
      {chosen.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 border-t border-row p-0 pt-3 text-[13px] text-muted">
          <li>{m.intro_cost({ size: formatBytes(size, locale) })}</li>
          {hardlinked > 0 && <li className="text-accent">{m.intro_hardlinked({ n: hardlinked })}</li>}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <ErrorNote error={write.error && localize(write.error.message)} />
        <Button variant="accent" disabled={!picks.length || write.isPending} onClick={() => write.mutate()}>
          {m.intro_writeStart({ n: picks.length })}
        </Button>
      </div>
      {playing && <VideoPreviewDialog file={playing.file} clip={playing.clip} onClose={() => setPlaying(null)} />}
    </>
  );
}

function Stretch({
  row,
  kind,
  draft,
  overlaps,
  onChange,
  onPlay,
}: {
  row: IntroRow;
  kind: Kind;
  draft: Draft;
  overlaps: boolean;
  onChange: (to: Partial<Draft>) => void;
  onPlay: (at: number, edge: "start" | "end") => void;
}) {
  const found = row[kind];
  const name = kindName(kind);
  const episode = code(row);
  const errorId = useId();
  if (kind === "intro" ? row.scan?.keptIntro : row.scan?.keptCredits)
    return (
      <p className="m-0 text-[13px] text-muted">
        {name}: {m.intro_kept()}
      </p>
    );
  const start = parseClock(draft.from);
  const end = parseClock(draft.to);
  const empty = !draft.from && !draft.to;
  const fine = start !== undefined && end !== undefined && end - start >= 1 && end <= (row.duration ?? 0) + 0.5;
  const byHand = draft.from !== (found ? clockText(found.start) : "") || draft.to !== (found ? clockText(found.end) : "");
  const field = (edge: "from" | "to", label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      {label}
      <input
        className={cx(inputClass, "w-20 font-mono", !empty && !fine && "border-danger")}
        value={draft[edge]}
        inputMode="decimal"
        aria-label={m.intro_time({ kind: name, edge: label, episode })}
        aria-invalid={!empty && !fine}
        aria-describedby={!empty && !fine ? errorId : undefined}
        onChange={(e) => onChange({ [edge]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <label className="flex min-w-24 items-center gap-2 text-[13px] font-medium pointer-coarse:min-h-11">
        <input
          type="checkbox"
          checked={draft.ticked && fine && !overlaps}
          disabled={!fine || overlaps}
          aria-label={m.intro_write({ kind: name, episode })}
          onChange={(e) => onChange({ ticked: e.target.checked })}
        />
        {name}
      </label>
      <span className="flex gap-3">
        {field("from", m.intro_from())}
        {field("to", m.intro_to())}
      </span>
      {byHand && !empty ? (
        <Chip tone="muted">{m.intro_byHand()}</Chip>
      ) : found ? (
        <Chip tone={found.sure ? "ok" : "muted"}>{found.sure ? m.intro_sure() : m.intro_unsure()}</Chip>
      ) : (
        <span className="text-xs text-muted">{m.intro_none()}</span>
      )}
      {fine && (
        <span className="flex gap-2">
          <Button size="sm" aria-label={m.intro_playStartOf({ kind: name, episode })} onClick={() => onPlay(start, "start")}>
            {m.intro_playStart()}
          </Button>
          <Button size="sm" aria-label={m.intro_playEndOf({ kind: name, episode })} onClick={() => onPlay(end, "end")}>
            {m.intro_playEnd()}
          </Button>
        </span>
      )}
      {found?.other && !byHand && (
        <span className="flex flex-wrap items-center gap-2 text-xs text-accent">
          {m.intro_other({ from: clockText(found.other.start), to: clockText(found.other.end) })}
          <Button
            size="sm"
            aria-label={m.intro_takeOtherOf({ kind: name, episode })}
            onClick={() => onChange({ from: clockText(found.other!.start), to: clockText(found.other!.end) })}
          >
            {m.intro_takeOther()}
          </Button>
        </span>
      )}
      {fine && overlaps && <span className="text-xs text-accent">{m.intro_overlap()}</span>}
      {fine && isSplit(row.scan?.starts ?? [], start, end) && <span className="text-xs text-accent">{m.intro_split()}</span>}
      {!empty && !fine && (
        <span id={errorId} className="text-xs text-danger">
          {m.intro_badTimes()}
        </span>
      )}
    </div>
  );
}
