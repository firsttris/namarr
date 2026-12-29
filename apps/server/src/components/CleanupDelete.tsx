/** The preview of what goes from "Clean up", its confirmation, and what came of it. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, ErrorNote, PathName, StatusNote, splitPath } from "~/components/ui";
import { deleteCleanup, deleteSeasons, previewCleanup, previewSeasons } from "~/functions/cleanup.functions";
import { undoJob } from "~/functions/jobs.functions";
import { LEFT_OUT, type LeftOut } from "~/lib/cleanup";
import { leftOutText } from "~/lib/cleanup-text";
import { localeOf, useLocalize } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { CleanupPreview, CleanupSeasonPreview } from "~/server/cleanup.server";
import type { DeleteResult } from "~/server/watched.server";

const ORDER = ["video", "subtitle", "extra"];
/** Everything a deletion changes. */
const CHANGED = ["cleanup", "library", "backups", "history"];

type AskedFilm = { id: number; versions: number[]; mark: string };
type AskedSeason = { id: number; season: number; mark: string };
/** Films or seasons, never both at once. */
export type Asked = AskedFilm[] | AskedSeason[];

const isSeasons = (asked: Asked): asked is AskedSeason[] => asked[0] !== undefined && "season" in asked[0];

/** As the preview and the results name a film or season. */
const keyOf = (a: AskedFilm | AskedSeason) => ("season" in a ? `${a.id}:${a.season}` : String(a.id));

export const seasonName = (season: number) => (season ? m.clean_season({ n: season }) : m.clean_specials());

type Preview = CleanupPreview | CleanupSeasonPreview;
const isSeason = (u: Preview): u is CleanupSeasonPreview => "episodes" in u;

const nameOf = (u: { title: string; year: number | null }) => `${u.title}${u.year ? ` (${u.year})` : ""}`;

const hintsOf = (u: Preview) =>
  [
    !isSeason(u) && u.favorite && m.clean_hintFavorite(),
    u.recent && m.clean_hintRecent(),
    u.unsure && m.sort_unsure(),
    u.undated && m.clean_hintUndated(),
    u.fresh && m.clean_hintFresh(),
    u.coming && m.clean_hintComing(),
    !isSeason(u) && u.stays && m.clean_stays({ n: u.stays }),
  ].filter(Boolean) as string[];

/** A season as the question shows it: how many episodes, when last watched, how large. */
function seasonFacts(u: CleanupSeasonPreview, locale: string) {
  const seen = u.lastPlayed
    ? m.clean_seasonSeen({ year: new Date(u.lastPlayed).getUTCFullYear() })
    : u.played === false
      ? m.clean_seasonNever()
      : m.clean_seasonSeenUnknown();
  return [m.clean_episodes({ n: u.episodes }), seen, formatBytes(u.size, locale)].join(" · ");
}

/** The preview of what goes, its confirmation, and what came of it. */
export function Deleted({
  reviewing,
  onClose,
  onDone,
  listed,
}: {
  /** What the table shows right now, by key: a ticked one that is not among it says so. */
  listed: Set<string>;
  reviewing?: Asked;
  onClose: () => void;
  /** The films or seasons whose files went: their ticks go too. */
  onDone: (keys: Set<string>) => void;
}) {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const [results, setResults] = useState<DeleteResult[]>();
  /** As the preview of this deletion said it. */
  const [backupDays, setBackupDays] = useState<number>();
  const reload = () => Promise.all(CHANGED.map((key) => qc.invalidateQueries({ queryKey: [key] })));
  const undo = useMutation({
    mutationFn: (operationIds: number[]) => undoJob({ data: { operationIds } }),
    onSuccess: reload,
  });
  const deleted = results?.filter((r) => r.status === "deleted") ?? [];
  const left = results?.filter((r) => r.status !== "deleted") ?? [];
  const freed = deleted.reduce((n, r) => n + (r.frees ?? 0), 0);
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (results) note.current?.focus();
  }, [results]);

  return (
    <>
      {reviewing && (
        <Question
          asked={reviewing}
          listed={listed}
          onClose={onClose}
          onDeleted={(r, days) => {
            onDone(new Set(r.filter((x) => x.status === "deleted").map((x) => x.key)));
            setBackupDays(days);
            undo.reset();
            setResults(r);
            void reload();
          }}
        />
      )}
      {results && (
        <div ref={note} tabIndex={-1} className="flex flex-col gap-2">
          {deleted.length > 0 && !undo.data && (
            <StatusNote tone="ok">
              <span>{m.gone_deleted({ n: deleted.length })}</span>
              <span className="text-ink">
                {backupDays
                  ? m.gone_notFreeYetDays({ size: formatBytes(freed, locale), days: backupDays })
                  : m.gone_notFreeYet({ size: formatBytes(freed, locale) })}
              </span>
              <Link to="/library" search={{ tab: "check" }} hash="backups" className="pointer-coarse:py-3">
                {m.gone_toBackups()} →
              </Link>
              <Button size="sm" disabled={undo.isPending} onClick={() => undo.mutate(deleted.flatMap((r) => r.operationIds ?? []))}>
                {m.common_undo()}
              </Button>
            </StatusNote>
          )}
          {undo.data && (
            <StatusNote tone={undo.data.failed.length ? "muted" : "ok"}>
              {undo.data.failed.length ? m.gone_undoFailed({ reason: localize(undo.data.failed[0]!.reason) }) : m.gone_undone()}
            </StatusNote>
          )}
          <ErrorNote error={undo.error} />
          {left.map((r) => (
            <div key={r.key} role="alert" className="rounded-[10px] border border-danger/40 bg-danger/10 px-4 py-3 text-[13px] text-danger">
              {r.title ? `${r.title}${r.season === undefined ? "" : `, ${seasonName(r.season)}`}: ` : ""}
              {localize(r.reason ?? "")}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Question({
  listed,
  asked,
  onClose,
  onDeleted,
}: {
  listed: Set<string>;
  asked: Asked;
  onClose: () => void;
  onDeleted: (results: DeleteResult[], backupDays?: number) => void;
}) {
  const locale = localeOf();
  const localize = useLocalize();
  const id = useId();
  const [ask, confirm] = useConfirm();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    };
  }, []);
  const seasons = isSeasons(asked);
  const preview = useQuery({
    queryKey: ["cleanupPreview", JSON.stringify(asked)],
    queryFn: (): Promise<Preview[]> =>
      isSeasons(asked) ? previewSeasons({ data: { seasons: asked } }) : previewCleanup({ data: { films: asked } }),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const going = (preview.data ?? []).filter((u): u is Extract<Preview, { signature: string }> => "signature" in u);
  const frees = going.reduce((n, u) => n + u.frees, 0);
  // As the server has it now, not as the page had it when it was loaded
  const backupDays = going[0]?.backupDays;
  // Protected films among them were ticked by hand: said above the list and in the last question
  const among = LEFT_OUT.flatMap((why): [LeftOut, number][] => {
    const n = going.filter((u) => LEFT_OUT.find((w) => (u as CleanupPreview)[w]) === why).length;
    return n ? [[why, n]] : [];
  });
  const halved = going.some((u) => !isSeason(u) && u.incompleteStays);
  const warned =
    [
      among.length && m.clean_among({ count: among.reduce((n, [, c]) => n + c, 0), list: leftOutText(among, locale, seasons) }),
      halved && m.clean_incompleteStays(),
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  // What happens to the files, said before the click
  const kept = backupDays ? m.gone_fateDays({ days: backupDays }) : m.gone_fateKept();
  const fate = seasons ? `${kept} ${m.clean_notMissing()}` : kept;
  const size = formatBytes(
    going.reduce((n, u) => n + (isSeason(u) ? u.size : 0), 0),
    locale,
  );
  const title = seasons ? m.clean_confirmSeasons({ count: going.length, n: going.length, size }) : m.gone_confirmTitle({ n: going.length });
  const remove = useMutation({
    mutationFn: () => {
      const signed = <T extends AskedFilm | AskedSeason>(list: T[]) =>
        going.map((u) => ({ ...list.find((a) => keyOf(a) === u.key)!, signature: u.signature }));
      return isSeasons(asked)
        ? deleteSeasons({ data: { seasons: signed(asked), backupDays } })
        : deleteCleanup({ data: { films: signed(asked), backupDays } });
    },
    onSuccess: (results) => {
      onDeleted(results, backupDays);
      dialog.current?.close();
    },
  });
  const KIND = { video: m.gone_kindVideo, subtitle: m.gone_kindSubtitle, extra: m.gone_kindExtra };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(720px,calc(100vw-24px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <h2 id={`${id}-h`} className="m-0 border-b border-row px-5 py-4 text-lg font-semibold">
        {m.gone_previewTitle()}
      </h2>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling list is reached by keyboard */}
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4" tabIndex={0}>
        {warned && <p className="m-0 text-sm font-semibold text-danger">{warned}</p>}
        {going.length > 0 && <p className="m-0 text-[13px] text-ink">{fate}</p>}
        {preview.isPending && <p className="m-0 text-sm text-muted">{m.gone_reading()}</p>}
        <ErrorNote error={preview.error ?? remove.error} />
        {preview.data?.map((u) => (
          <section key={u.key} className="flex flex-col gap-1">
            <h3 className="m-0 text-sm font-semibold text-strong">
              {u.title ? nameOf(u) : u.key}
              {isSeason(u) && `, ${seasonName(u.season!)}`}
            </h3>
            {isSeason(u) && <span className="text-[13px] text-muted">{seasonFacts(u, locale)}</span>}
            {!listed.has(u.key) && <span className="text-[13px] text-muted">{m.clean_notListed()}</span>}
            {!isSeason(u) && u.damagedStays && <span className="text-[13px] text-danger">{m.clean_damagedStays()}</span>}
            {!isSeason(u) && u.incompleteStays && <span className="text-[13px] text-danger">{m.clean_incompleteStays()}</span>}
            {hintsOf(u).map((hint) => (
              <span key={hint} className="text-[13px] text-accent">
                {hint}
              </span>
            ))}
            {"refused" in u ? (
              <span className="text-[13px] text-danger">{localize(u.refused)}</span>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {[...u.files]
                  .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
                  .map((f) => {
                    const { dir, file } = splitPath(f.path);
                    return (
                      <li key={f.path} className="flex flex-wrap items-baseline gap-x-3 text-xs">
                        <span className="w-20 text-muted">{KIND[f.kind]()}</span>
                        <span className="min-w-0 flex-grow basis-56 font-mono">
                          <PathName path={f.path} dir={dir} file={file} dirClassName="text-faint" fileClassName="text-ink" />
                        </span>
                        <span className="font-mono text-muted">{formatBytes(f.size, locale)}</span>
                        {f.linked && <span className="basis-full text-accent">{m.gone_linked()}</span>}
                      </li>
                    );
                  })}
                {u.older.map((b) => (
                  <li key={b.path} className="text-xs text-muted [overflow-wrap:anywhere]">
                    {(b.goes && backupDays ? m.gone_olderGoes : b.goes ? m.gone_olderBackup : m.gone_olderStays)({
                      path: b.path,
                      size: formatBytes(b.size, locale),
                      days: backupDays ?? 0,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-row px-5 py-4">
        {going.length > 0 && (
          <span className="min-w-0 flex-grow text-[13px] text-muted">{m.gone_frees({ size: formatBytes(frees, locale) })}</span>
        )}
        <Button onClick={() => dialog.current?.close()}>{m.common_cancel()}</Button>
        <Button
          variant="accent"
          disabled={!going.length || remove.isPending}
          onClick={async () => {
            const ok = await ask({
              title,
              body: warned ? `${warned} ${fate}` : fate,
              confirm: m.gone_move(),
            });
            if (ok !== null) remove.mutate();
          }}
        >
          {m.gone_move()}
        </Button>
      </div>
      {confirm}
    </dialog>
  );
}
