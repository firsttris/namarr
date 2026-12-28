/** What deleting from "Sort out" needs: whose watching counts, the preview with its confirmation, and what is kept. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, cx, ErrorNote, Panel, PathName, StatusNote, segmentClass, segmentGroupClass, splitPath } from "~/components/ui";
import { undoJob } from "~/functions/jobs.functions";
import { deleteSort, previewSort } from "~/functions/sortout.functions";
import { chooseWatched, getKept, unkeepWatched } from "~/functions/watched.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import type { WatchedMode } from "~/lib/watched";
import * as m from "~/paraglide/messages";
import type { SortOverview } from "~/server/sortout.server";
import type { DeleteResult, PreviewUnit } from "~/server/watched.server";

/** As the server takes at once. */
export const MAX = 100;
const ORDER = ["video", "subtitle", "extra"];
export const ROW = "flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-row px-4 py-2.5 last:border-b-0 sm:px-5";

export const nameOf = (u: { title: string; year?: number | null; season: number | null }) =>
  u.season === null ? `${u.title}${u.year ? ` (${u.year})` : ""}` : `${u.title} · ${m.library_season({ n: u.season })}`;

/** Everything a deletion changes. */
const CHANGED = ["sortout", "library", "backups", "history"];

export function People({
  data,
  asking,
}: {
  data: Pick<SortOverview, "users" | "mode" | "unchosen" | "stale" | "newUsers">;
  asking: boolean;
}) {
  const qc = useQueryClient();
  // Until the choice was confirmed once, ticking changes only what will be confirmed
  const [draft, setDraft] = useState<string[]>();
  const chosen = (data.unchosen && draft) || data.users.filter((u) => u.chosen).map((u) => u.key);
  const manyServers = new Set(data.users.map((u) => u.server)).size > 1;
  const choose = useMutation({
    mutationFn: (v: { users: string[]; mode: WatchedMode }) => chooseWatched({ data: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sortout"] }),
  });
  return (
    <Panel className="flex flex-col gap-3 px-4 py-4 sm:px-5">
      <fieldset className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1 border-0 p-0">
        <legend className="mb-2 p-0 text-[13px] font-medium text-muted">{m.gone_people()}</legend>
        {data.users.map((u) => (
          <label key={u.key} className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <input
              type="checkbox"
              checked={chosen.includes(u.key)}
              disabled={choose.isPending || asking}
              onChange={(e) => {
                const users = e.target.checked ? [...chosen, u.key] : chosen.filter((k) => k !== u.key);
                if (data.unchosen) setDraft(users);
                else choose.mutate({ users, mode: data.mode });
              }}
            />
            {u.name}
            {manyServers && <span className="text-xs text-muted">{u.server}</span>}
          </label>
        ))}
      </fieldset>
      {chosen.length === 0 && <span className="text-[13px] text-accent">{m.gone_peopleNone()}</span>}
      {chosen.length > 1 && !data.unchosen && (
        <div role="group" aria-label={m.gone_mode()} className={cx(segmentGroupClass("sm"), "flex-wrap")}>
          {(["all", "any"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={data.mode === mode}
              disabled={choose.isPending}
              onClick={() => choose.mutate({ users: chosen, mode })}
              className={cx(segmentClass(data.mode === mode, "sm"), "px-3")}
            >
              {mode === "all" ? m.gone_modeAll() : m.gone_modeAny()}
            </button>
          ))}
        </div>
      )}
      {data.newUsers.length > 0 && <span className="text-[13px] text-accent">{m.gone_newUsers({ names: data.newUsers.join(", ") })}</span>}
      {(data.unchosen || data.stale || data.newUsers.length > 0) && (
        <div className="flex flex-wrap items-center gap-3">
          {data.unchosen && <span className="min-w-0 flex-grow basis-64 text-[13px] text-ink">{m.gone_confirmFirst()}</span>}
          {data.stale && <span className="min-w-0 flex-grow basis-64 text-[13px] text-danger">{m.gone_stale()}</span>}
          <Button size="sm" disabled={choose.isPending || asking} onClick={() => choose.mutate({ users: chosen, mode: data.mode })}>
            {m.gone_confirmChoice()}
          </Button>
        </div>
      )}
      <ErrorNote error={choose.error} />
    </Panel>
  );
}

/** The preview of what goes, its confirmation, and what came of it. */
export function Deleted({ reviewing, onClose }: { reviewing?: string[]; onClose: () => void }) {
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
        <Preview
          keys={reviewing}
          onClose={onClose}
          onDeleted={(r, days) => {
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
              {r.title ? `${nameOf(r)}: ` : ""}
              {localize(r.reason ?? "")}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Preview({
  keys,
  onClose,
  onDeleted,
}: {
  keys: string[];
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
  const preview = useQuery({
    queryKey: ["sortPreview", ...keys],
    queryFn: () => previewSort({ data: { keys } }),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const going = (preview.data ?? []).filter((u): u is Extract<PreviewUnit, { signature: string }> => "signature" in u);
  const frees = going.reduce((n, u) => n + u.frees, 0);
  // As the server has it now, not as the page had it when it was loaded
  const backupDays = going[0]?.backupDays;
  // What happens to the files, said before the click
  const fate = backupDays ? m.gone_fateDays({ days: backupDays }) : m.gone_fateKept();
  const remove = useMutation({
    mutationFn: () => deleteSort({ data: { units: going.map((u) => ({ key: u.key, signature: u.signature })), backupDays } }),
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
        {going.length > 0 && <p className="m-0 text-[13px] text-ink">{fate}</p>}
        {preview.isPending && <p className="m-0 text-sm text-muted">{m.gone_reading()}</p>}
        <ErrorNote error={preview.error ?? remove.error} />
        {preview.data?.map((u) => (
          <section key={u.key} className="flex flex-col gap-1">
            <h3 className="m-0 text-sm font-semibold text-strong">{u.title ? nameOf(u) : u.key}</h3>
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
            const ok = await ask({ title: m.gone_confirmTitle({ n: going.length }), body: fate, confirm: m.gone_move() });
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

export function Kept() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ["kept"], queryFn: () => getKept() });
  const unkeep = useMutation({
    mutationFn: (k: (typeof data)[number]) => unkeepWatched({ data: k }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["sortout"] }), qc.invalidateQueries({ queryKey: ["kept"] })]),
  });
  if (!data.length) return null;
  return (
    <Panel>
      <details>
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold sm:px-5 pointer-coarse:py-4">
          {m.gone_keptTitle({ n: data.length })}
        </summary>
        <p className="m-0 border-t border-row px-4 py-2.5 text-[13px] text-muted sm:px-5">{m.sort_keptNotLeft()}</p>
        <ErrorNote error={unkeep.error} />
        <ul className="m-0 flex max-h-[420px] list-none flex-col overflow-y-auto border-t border-row p-0">
          {data.map((k) => {
            const name = nameOf({ title: k.title, season: k.season < 0 ? null : k.season });
            return (
              <li key={`${k.provider} ${k.kind} ${k.externalId} ${k.season}`} className={ROW}>
                <span className="min-w-0 flex-grow text-sm [overflow-wrap:anywhere]">{name}</span>
                <Button size="sm" aria-label={m.gone_unkeepOf({ name })} disabled={unkeep.isPending} onClick={() => unkeep.mutate(k)}>
                  {m.gone_unkeep()}
                </Button>
              </li>
            );
          })}
        </ul>
      </details>
    </Panel>
  );
}
