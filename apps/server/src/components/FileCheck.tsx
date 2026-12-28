import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorNote, Panel, Progress } from "~/components/ui";
import { acceptContentFn, cancelCheckFn, checkTitleFilesFn, getChecksumsFn } from "~/functions/checksums.functions";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { refetch } from "~/lib/refresh";
import * as m from "~/paraglide/messages";

type File = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>["files"][number];

export type CheckActions = {
  busy: boolean;
  again: () => void;
  accept: (fileId: number, path: string) => void;
};

/** "Check now" for one title: starting it, how far it is, and accepting a file as it is now. */
export function useTitleCheck(titleId: number) {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["checksums"], queryFn: () => getChecksumsFn() });
  const changed = () => void refetch(qc, { queryKey: ["checksums"] });
  const start = useMutation({ mutationFn: () => checkTitleFilesFn({ data: { titleId } }), onSuccess: changed });
  const cancel = useMutation({ mutationFn: () => cancelCheckFn(), onSuccess: changed });
  const accept = useMutation({
    mutationFn: (fileId: number) => acceptContentFn({ data: { fileId } }),
    onSuccess: () => void refetch(qc, { queryKey: ["library", "title", titleId] }),
  });
  const live = state.data?.live;
  return {
    live,
    busy: start.isPending || Boolean(live?.asked),
    start: () => start.mutate(),
    cancel: () => cancel.mutate(),
    accept: (fileId: number) => accept.mutate(fileId),
    error: start.error ?? accept.error,
  };
}

export function CheckProgress({ titleId, check }: { titleId: number; check: ReturnType<typeof useTitleCheck> }) {
  const { live, error } = check;
  if (error) return <ErrorNote error={error} />;
  if (!live?.asked || live.asked.titleId !== titleId) return null;
  const { done, total } = live.asked;
  const current = live.bytes ? live.done / live.bytes : 0;
  return (
    <Panel className="flex flex-col gap-2 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
        <p role="status" className="m-0 text-ink">
          {live.paused
            ? live.paused === "job"
              ? m.checksum_pausedJob()
              : m.checksum_pausedVideo()
            : m.checksum_checking({ n: Math.min(done + 1, total), total })}
        </p>
        <Button size="sm" onClick={check.cancel}>
          {m.common_cancel()}
        </Button>
      </div>
      <Progress
        value={total ? (done + Math.min(current, 1)) / total : 0}
        label={m.checksum_checking({ n: Math.min(done + 1, total), total })}
      />
    </Panel>
  );
}

/** What the file check knows of one file; nothing while it was never read. */
export function FileCheckNote({ file, actions }: { file: File; actions: CheckActions }) {
  const { check } = file;
  if (!check) return null;
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const date = new Intl.DateTimeFormat(localeOf(), { dateStyle: "medium" });
  const on = (ms: number | null) => (ms ? date.format(ms) : "");
  const again = (
    // Not `disabled` meanwhile, that would drop the focus
    <Button
      size="sm"
      aria-label={`${m.checksum_again()}: ${name}`}
      aria-disabled={actions.busy}
      onClick={() => actions.busy || actions.again()}
    >
      {m.checksum_again()}
    </Button>
  );
  const accept = (label: string) => (
    <Button
      size="sm"
      aria-label={`${label}: ${name}`}
      aria-disabled={actions.busy}
      onClick={() => actions.busy || actions.accept(file.id, file.path)}
    >
      {label}
    </Button>
  );
  if (!check.state) {
    const text = !check.checkedAt
      ? m.checksum_unread()
      : check.changedAt && check.changedAt === check.firstAt
        ? m.checksum_changed({ date: on(check.changedAt) })
        : check.checkedAt === check.firstAt
          ? m.checksum_first({ date: on(check.firstAt) })
          : m.checksum_ok({ date: on(check.checkedAt) });
    return <p className="m-0 text-muted">{text}</p>;
  }
  const shaky = check.state === "unstable";
  return (
    <div className={`flex flex-col items-start gap-1.5 rounded-lg border px-3 py-2 ${shaky ? "border-accent/40" : "border-danger/40"}`}>
      <p className={`m-0 font-medium ${shaky ? "text-accent" : "text-danger"}`}>
        {check.state === "damaged"
          ? m.checksum_damaged({ date: on(check.foundAt) })
          : check.state === "unreadable"
            ? m.checksum_unreadable({ date: on(check.foundAt) })
            : m.checksum_unstable({ date: on(check.foundAt) })}
      </p>
      <p className="m-0 text-ink">
        {check.checkedAt && check.state !== "unstable" && `${m.checksum_intact({ date: on(check.checkedAt) })} `}
        {check.state === "damaged"
          ? m.checksum_damagedHelp()
          : check.state === "unreadable"
            ? m.checksum_unreadableHelp()
            : m.checksum_unstableHelp()}
      </p>
      <div className="flex flex-wrap gap-2">
        {again}
        {check.state === "damaged" && accept(m.checksum_accept())}
        {check.state === "unstable" && accept(m.checksum_dismiss())}
      </div>
    </div>
  );
}
