import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Button, Panel, Progress } from "~/components/ui";
import { cancelTracks, hideTracks, listTrackTasks } from "~/functions/tracks.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { TaskKind } from "~/server/tracks.server";

/**
 * The removal of tracks, or the writing of chapters, as it goes on. `fileIds`: only these files, and their results;
 * without, only what runs or waits (the dashboard).
 */
export function TrackTasks({ fileIds, kind = "tracks" }: { fileIds?: number[]; kind?: TaskKind }) {
  const title = kind === "chapters" ? m.intro_tasks() : m.remove_action();
  const locale = localeOf();
  const localize = useLocalize();
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ["tracks"], queryFn: () => listTrackTasks() });
  const cancel = useMutation({
    mutationFn: (ids: number[]) => cancelTracks({ data: { ids } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tracks"] }),
  });

  const hide = useMutation({
    mutationFn: (ids: number[]) => hideTracks({ data: { ids } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["tracks"] });
      // The button goes with the panel: the page takes the focus
      document.querySelector<HTMLElement>("main")?.focus();
    },
  });

  const listed = data.filter((t) => t.kind === kind && (!fileIds || fileIds.includes(t.fileId)));
  // One batch at a time: what was done before it has nothing to do with it
  const latest = Math.max(0, ...listed.map((t) => t.batch ?? 0));
  const shown = listed.filter((t) => (t.batch ?? 0) === latest);
  const open = shown.filter((t) => t.state === "queued" || t.state === "running");
  const running = shown.find((t) => t.state === "running");
  const done = shown.filter((t) => t.state === "done");
  const failed = shown.filter((t) => t.state === "failed");
  const cancelled = shown.filter((t) => t.state === "cancelled");

  // The files changed: the page and the history read them again
  const ended = shown.length - open.length;
  useEffect(() => {
    if (!ended) return;
    void qc.invalidateQueries({ queryKey: ["library"] });
    void qc.invalidateQueries({ queryKey: ["history"] });
    void qc.invalidateQueries({ queryKey: ["intro"] });
  }, [ended, qc]);

  if (!shown.length || (!fileIds && !open.length)) return null;
  const text = m.tasks_progress({ done: done.length, total: shown.length });
  return (
    <Panel aria-label={title} className="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-sm font-semibold">
          {title} <span className="font-normal text-muted">· {text}</span>
        </h2>
        {open.length ? (
          <Button size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(open.map((t) => t.id))}>
            {m.tasks_cancel()}
          </Button>
        ) : (
          <Button size="sm" disabled={hide.isPending} onClick={() => hide.mutate(listed.map((t) => t.id))}>
            {m.tasks_hide()}
          </Button>
        )}
      </div>
      {running && (
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs [overflow-wrap:anywhere]">{running.file}</span>
          <div className="flex items-center gap-2.5">
            <Progress value={running.progress} label={running.file} />
            <span className="text-xs whitespace-nowrap text-soft">{Math.round(running.progress * 100)} %</span>
          </div>
        </div>
      )}
      <div role="status" className="flex flex-col gap-1 text-[13px]">
        {!open.length && done.length > 0 && (
          <span className="text-ok">
            {kind === "chapters"
              ? m.intro_written({ n: done.length })
              : m.tasks_saved({
                  n: done.length,
                  size: formatBytes(
                    done.reduce((n, t) => n + (t.saved ?? 0), 0),
                    locale,
                  ),
                })}
          </span>
        )}
        {!open.length && cancelled.length > 0 && <span className="text-muted">{m.tasks_cancelled({ n: cancelled.length })}</span>}
        {failed.map((t) => (
          <span key={t.id} className="text-danger [overflow-wrap:anywhere]">
            <span className="font-mono text-xs">{t.file}</span>: {t.reason && localize(t.reason)}
          </span>
        ))}
      </div>
    </Panel>
  );
}
