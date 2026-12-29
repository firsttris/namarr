import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, ErrorNote, Progress } from "~/components/ui";
import { deleteBackupsFn } from "~/functions/check.functions";
import { cancelConversionsFn, hideConversionsFn, pauseConversionsFn } from "~/functions/convert.functions";
import { undoJob } from "~/functions/jobs.functions";
import { choiceName, roughText } from "~/lib/convert-text";
import { focusFile } from "~/lib/focus-file";
import { localeOf, useLocalize } from "~/lib/i18n";
import { rough } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { QueueItem, QueueState } from "~/server/convert.server";

/** What is being made of one file, or became of it: shown at the file on the page of its title. */

/** The last entry of a file says where it stands; one that was taken back or called off says nothing any more. */
export function conversionOf(state: QueueState | undefined, fileId: number): QueueItem | undefined {
  const last = state?.items.findLast((i) => i.fileId === fileId);
  if (!last || last.state === "cancelled" || last.undone) return undefined;
  // Without the old file there is nothing left to do about a finished one
  return last.state === "done" && !last.original ? undefined : last;
}

/** Whether the box takes the place of the file's buttons. */
export const takesOver = (item: QueueItem) => item.state === "queued" || item.state === "running" || item.state === "done";

/** Once something is finished, the page reads the files again. */
export function useConversionsEnd(state: QueueState | undefined) {
  const client = useQueryClient();
  const ended = state?.items.filter((i) => i.state !== "queued" && i.state !== "running").length ?? 0;
  useEffect(() => {
    if (!ended) return;
    void client.invalidateQueries({ queryKey: ["library"] });
    void client.invalidateQueries({ queryKey: ["history"] });
  }, [ended, client]);
}

const SMALL = "min-h-11";

export function FileConversion({
  item,
  waiting,
  name,
  onPlay,
}: {
  item: QueueItem;
  waiting: QueueState["waiting"];
  name: string;
  onPlay: () => void;
}) {
  const locale = localeOf();
  const localize = useLocalize();
  const client = useQueryClient();
  const [ask, confirmDialog] = useConfirm();
  const again = async () => {
    await client.invalidateQueries({ queryKey: ["convert"] });
    await client.invalidateQueries({ queryKey: ["library"] });
  };
  // The button that was pressed may be gone with the new state
  const andStay = async () => {
    await again();
    setTimeout(() => focusFile(item.fileId));
  };
  const pause = useMutation({ mutationFn: (paused: boolean) => pauseConversionsFn({ data: { paused } }), onSettled: again });
  const cancel = useMutation({ mutationFn: () => cancelConversionsFn({ data: { ids: [item.id] } }), onSettled: andStay });
  const hide = useMutation({ mutationFn: () => hideConversionsFn({ data: { ids: [item.id] } }), onSettled: andStay });
  const undo = useMutation({ mutationFn: (operationId: number) => undoJob({ data: { operationIds: [operationId] } }), onSettled: andStay });
  const remove = useMutation({
    mutationFn: (operationId: number) => deleteBackupsFn({ data: { operationIds: [operationId] } }),
    onSettled: andStay,
  });
  const choice = choiceName(item.choice);
  const percent = Math.round(item.progress * 100);

  const box = (children: ReactNode) => (
    <section aria-label={`${m.sample_open()}: ${name}`} className="flex flex-col gap-2.5 rounded-lg bg-bg px-4 py-3.5">
      {children}
      {confirmDialog}
    </section>
  );
  const dismiss = (
    <Button className={SMALL} disabled={hide.isPending} onClick={() => hide.mutate()}>
      {m.tasks_hide()}
    </Button>
  );

  if (item.state === "queued" || item.state === "running") {
    const running = item.state === "running";
    const held = waiting === "paused";
    const title = held ? m.convert_held({ choice }) : running ? m.convert_running({ choice }) : m.convert_queued({ choice });
    const resume = (
      <Button className={SMALL} disabled={pause.isPending} onClick={() => pause.mutate(!held)}>
        {held ? m.convert_resume() : m.convert_pause()}
      </Button>
    );
    // One that waits for its turn needs a line, no more
    if (!running) {
      return box(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="m-0 text-sm font-medium text-strong">
            {title}
          </p>
          <div className="flex flex-wrap gap-2">
            {held && resume}
            <Button className={SMALL} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              {m.common_cancel()}
            </Button>
          </div>
        </div>,
      );
    }
    return box(
      <>
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm">
          <span role="status" className="font-medium text-strong">
            {title}
          </span>
          {running && (
            <span className="text-soft">
              {item.remaining === undefined
                ? m.convert_percent({ percent })
                : m.convert_percentLeft({ percent, time: roughText(rough(item.remaining), locale) })}
            </span>
          )}
        </div>
        {running && <Progress value={item.progress} label={title} />}
        <p className="m-0 text-[13px] text-muted">{held ? m.convert_heldNote() : m.convert_goesOn()}</p>
        <div className="flex flex-wrap gap-2">
          {resume}
          <Button className={SMALL} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {m.common_cancel()}
          </Button>
        </div>
      </>,
    );
  }

  if (item.state !== "done" || !item.original) {
    return box(
      <>
        <p role="status" className="m-0 text-sm text-accent">
          {item.state === "kept" ? localize(item.reason ?? "") : m.convert_failed({ reason: localize(item.reason ?? "") })}
        </p>
        <div>{dismiss}</div>
      </>,
    );
  }

  const { operationId, shared } = item.original;
  const freed = formatBytes(item.size, locale);
  const failed = undo.data?.failed[0]?.reason;
  // One at a time: both work on the old file
  const busy = undo.isPending || remove.isPending;
  return box(
    <>
      <p role="status" className="m-0 text-sm font-medium text-ok">
        {m.convert_done({ now: formatBytes(item.size, locale), after: formatBytes(item.newSize ?? item.size, locale) })}
      </p>
      <p className="m-0 text-[13px] text-muted">{shared ? m.convert_inBackupShared() : m.convert_inBackup({ size: freed })}</p>
      <ErrorNote error={(failed && localize(failed)) || (undo.error && localize(undo.error.message))} />
      <ErrorNote error={remove.error && localize(remove.error.message)} />
      {remove.data && !remove.data.deleted && (
        <p role="alert" className="m-0 text-[13px] text-accent">
          {m.convert_deleteRefused()}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button className={SMALL} onClick={onPlay}>
          {m.convert_playNew()}
        </Button>
        <Button className={SMALL} disabled={busy} onClick={() => undo.mutate(operationId)}>
          {m.common_undo()}
        </Button>
        <Button
          className={SMALL}
          disabled={busy}
          onClick={async () => {
            const ok = await ask({
              title: m.backups_confirmOne({ file: name }),
              body: m.backups_confirmBody(),
              confirm: m.common_delete(),
            });
            if (ok !== null) remove.mutate(operationId);
          }}
        >
          {m.convert_deleteOriginal()}
        </Button>
        {dismiss}
      </div>
    </>,
  );
}
