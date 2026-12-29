import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { choiceName, roughText } from "~/components/ConvertDialog";
import { Button, inputClass, Panel, Progress } from "~/components/ui";
import {
  cancelConversionsFn,
  hideConversionsFn,
  listConversionsFn,
  pauseConversionsFn,
  setConvertNightFn,
} from "~/functions/convert.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { rough } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { QueueItem, QueueState } from "~/server/convert.server";

/** The queue of videos to make smaller: what runs, what waits, what became of the others. Shown only when there is one. */

/** `fileIds`: only when one of these is in the queue (the page of a title). */
export function ConvertQueue({ fileIds }: { fileIds?: number[] }) {
  const locale = localeOf();
  const client = useQueryClient();
  const id = useId();
  const { data } = useQuery({
    queryKey: ["convert"],
    queryFn: () => listConversionsFn(),
    // For the remaining time, also where an event got lost
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.state === "running") ? 5000 : false),
  });
  const again = () => client.invalidateQueries({ queryKey: ["convert"] });
  const pause = useMutation({ mutationFn: (paused: boolean) => pauseConversionsFn({ data: { paused } }), onSuccess: again });
  const cancel = useMutation({ mutationFn: (ids: number[]) => cancelConversionsFn({ data: { ids } }), onSuccess: again });
  const hide = useMutation({ mutationFn: (ids: number[]) => hideConversionsFn({ data: { ids } }), onSuccess: again });
  const night = useMutation({ mutationFn: (value: QueueState["night"]) => setConvertNightFn({ data: value }), onSuccess: again });

  const items = data?.items ?? [];
  const open = items.filter((i) => i.state === "queued" || i.state === "running");
  const finished = items.filter((i) => i.state !== "queued" && i.state !== "running");
  // The files changed: the page and the history read them again
  const ended = finished.length;
  useEffect(() => {
    if (!ended) return;
    void client.invalidateQueries({ queryKey: ["library"] });
    void client.invalidateQueries({ queryKey: ["history"] });
  }, [ended, client]);

  if (!data || !items.length || (fileIds && !items.some((i) => fileIds.includes(i.fileId)))) return null;
  const saved = finished.reduce((sum, i) => sum + (i.state === "done" ? i.size - (i.newSize ?? i.size) : 0), 0);
  return (
    <Panel aria-labelledby={`${id}-h`} className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${id}-h`} className="m-0 text-sm font-semibold">
          {m.sample_open()}{" "}
          <span className="font-normal text-muted">· {m.tasks_progress({ done: finished.length, total: items.length })}</span>
        </h2>
        <div className="flex flex-wrap gap-2">
          {open.length > 0 && (
            <>
              <Button size="sm" disabled={pause.isPending} onClick={() => pause.mutate(!data.paused)}>
                {data.paused ? m.convert_resume() : m.convert_pause()}
              </Button>
              <Button size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(open.map((i) => i.id))}>
                {m.tasks_cancel()}
              </Button>
            </>
          )}
          {finished.length > 0 && (
            <Button size="sm" disabled={hide.isPending} onClick={() => hide.mutate(finished.map((i) => i.id))}>
              {m.tasks_hide()}
            </Button>
          )}
        </div>
      </div>
      {data.waiting && (
        <p role="status" className="m-0 text-[13px] text-accent">
          {data.waiting === "paused" ? m.convert_paused() : m.convert_waitsNight({ from: data.night.from, to: data.night.to })}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {items.map((i) => (
          <Item key={i.id} item={i} locale={locale} waiting={Boolean(data.waiting)} onCancel={() => cancel.mutate([i.id])} />
        ))}
      </ul>
      {saved > 0 && <p className="m-0 text-[13px] text-ok">{m.convert_saved({ size: formatBytes(saved, locale) })}</p>}
      <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-0 p-0 text-[13px]">
        <legend className="sr-only">{m.convert_night()}</legend>
        <label className="flex items-center gap-2 pointer-coarse:min-h-11">
          <input
            type="checkbox"
            checked={data.night.enabled}
            onChange={(e) => night.mutate({ ...data.night, enabled: e.target.checked })}
          />
          {m.convert_night()}
        </label>
        {data.night.enabled &&
          (["from", "to"] as const).map((key) => (
            <label key={key} className="flex items-center gap-2">
              {key === "from" ? m.convert_from() : m.convert_to()}
              <input
                type="time"
                className={inputClass}
                value={data.night[key]}
                onChange={(e) => e.target.value && night.mutate({ ...data.night, [key]: e.target.value })}
              />
            </label>
          ))}
      </fieldset>
    </Panel>
  );
}

function Item({ item, locale, waiting, onCancel }: { item: QueueItem; locale: string; waiting: boolean; onCancel: () => void }) {
  const localize = useLocalize();
  const running = item.state === "running";
  const text = {
    queued: m.convert_queued(),
    running: item.remaining === undefined ? m.convert_running() : m.convert_remaining({ time: roughText(rough(item.remaining), locale) }),
    done: m.convert_nowThen({ now: formatBytes(item.size, locale), after: formatBytes(item.newSize ?? item.size, locale) }),
    kept: item.reason ? localize(item.reason) : "",
    failed: item.reason ? localize(item.reason) : "",
    cancelled: m.convert_cancelled(),
  }[item.state];
  return (
    <li className="flex flex-col gap-1.5 py-2 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{item.file}</span>
        {(running || item.state === "queued") && (
          <Button size="sm" aria-label={`${m.common_cancel()}: ${item.file}`} onClick={onCancel}>
            {m.common_cancel()}
          </Button>
        )}
      </div>
      {running && (
        <div className="flex items-center gap-2.5">
          <Progress value={item.progress} label={item.file} indeterminate={!item.progress && !waiting} />
          <span className="text-xs whitespace-nowrap text-soft">{Math.round(item.progress * 100)} %</span>
        </div>
      )}
      <span
        className={
          item.state === "failed" ? "text-danger" : item.state === "kept" ? "text-accent" : item.state === "done" ? "text-ok" : "text-muted"
        }
      >
        {choiceName(item.choice)} · {text}
      </span>
    </li>
  );
}
