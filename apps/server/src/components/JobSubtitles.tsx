import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSubtitles, lookForSubtitles } from "~/functions/jobs.functions";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { Button, ErrorNote, Panel } from "./ui";

/** Below the job's key, so the events of the job fetch it anew too. */
const keyOf = (jobId: number) => ["job", jobId, "subtitles"];

/** Which subtitles a job's files still lack, why, and when it goes on. Nothing while subtitles are turned off. */
export function JobSubtitles({ jobId, done }: { jobId: number; done: number }) {
  const localize = useLocalize();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: keyOf(jobId), queryFn: () => getSubtitles({ data: { jobId } }) });
  const look = useMutation({
    mutationFn: () => lookForSubtitles({ data: { jobId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keyOf(jobId) }),
  });
  if (!data?.on || !done) return null;

  const dt = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  // A season waits for the same reason: one line for all of it
  const groups = new Map<string, typeof data.wishes>();
  for (const w of data.wishes) {
    const key = `${w.state}|${w.reason}`;
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  return (
    <Panel aria-label={m.subtitles_title()} className="flex flex-col gap-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 text-sm font-semibold">{m.subtitles_title()}</h2>
        <Button size="sm" onClick={() => look.mutate()} disabled={look.isPending || data.wishes.some((w) => w.state === "open")}>
          {m.subtitles_lookAgain()}
        </Button>
      </div>
      <ErrorNote error={look.error} />
      {!groups.size && (
        <p role="status" className="m-0 text-[13px] text-muted">
          {m.subtitles_nothingMissing()}
        </p>
      )}
      {[...groups].map(([key, wishes]) => {
        const { state, reason } = wishes[0]!;
        const next = wishes.flatMap((w) => (w.nextAt ? [new Date(w.nextAt).getTime()] : [])).sort((a, b) => a - b)[0];
        return (
          <div key={key} className="text-[13px] text-soft">
            <span className="font-medium text-strong">{pickMsg(msgGroup.subtitleStates, state)}</span>
            {state !== "open" && (
              <>
                {reason && `: ${localize(reason)}`}
                {` · ${next ? m.subtitles_next({ when: dt.format(next) }) : m.subtitles_onlyAsked()}`}
              </>
            )}
            <ul className="m-0 mt-1 max-h-32 list-none overflow-y-auto p-0 font-mono text-xs text-muted">
              {wishes.map((w) => (
                <li key={`${w.itemId} ${w.language}`} className="[overflow-wrap:anywhere]">
                  {w.file} · {w.language}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </Panel>
  );
}
