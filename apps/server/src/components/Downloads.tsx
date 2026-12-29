import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button, buttonClass, cx, ErrorNote, Panel, Progress } from "~/components/ui";
import {
  clearFinishedDownloadsFn,
  getQuasarrDownloadsFn,
  removeQuasarrDownloadFn,
  retryQuasarrDownloadFn,
} from "~/functions/collection.functions";
import { pct } from "~/lib/format";
import { pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";

/** What Quasarr loads for namarr, and what became of it here. */
export function Downloads() {
  const qc = useQueryClient();
  const localize = useLocalize();
  const query = useQuery({
    queryKey: ["quasarr", "downloads"],
    queryFn: () => getQuasarrDownloadsFn(),
    refetchInterval: 10_000,
  });
  const changed = () => {
    qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] });
    qc.invalidateQueries({ queryKey: ["inbox"] });
    qc.invalidateQueries({ queryKey: ["shell"] });
  };
  const retry = useMutation({ mutationFn: (id: string) => retryQuasarrDownloadFn({ data: { id } }), onSettled: changed });
  const remove = useMutation({ mutationFn: (id: string) => removeQuasarrDownloadFn({ data: { id } }), onSettled: changed });
  const clear = useMutation({ mutationFn: () => clearFinishedDownloadsFn(), onSettled: changed });

  const downloads = query.data?.downloads ?? [];
  const clearable = downloads.filter((d) => "clearable" in d && d.clearable).length;
  return (
    <>
      {clearable > 0 && (
        <Button className="self-end" onClick={() => clear.mutate()} disabled={clear.isPending}>
          {m.downloads_clear({ n: clearable })}
        </Button>
      )}
      <Panel aria-label={m.inbox_viewDownloads()} className="flex flex-col">
        {query.data && !query.data.downloaderConnected && (
          <div role="status" className="border-b border-row bg-panel-2 px-4 py-3 text-[13px] text-accent sm:px-5">
            {m.quasarr_downloaderOffline()}
          </div>
        )}
        <ErrorNote error={query.error ?? retry.error ?? remove.error ?? clear.error} />
        {downloads.length === 0 ? (
          <p className="m-0 px-5 py-4 text-[13px] text-muted">{query.data ? m.quasarr_downloadsEmpty() : "…"}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {downloads.map((d) => {
              const percent = d.group === "loading" ? d.progressPercent : null;
              const reason = d.reason ? localize(d.reason) : "";
              // Loaded, but namarr could not take it in: that is the headline, not "downloaded"
              const notTaken = d.group === "attention" && d.result === "failed" && d.state !== "failed";
              const result = d.result && !notTaken ? pickMsg(msgGroup.downloadResults, d.result) : "";
              const active = d.group === "loading" || d.group === "queued";
              return (
                <li
                  key={d.id}
                  aria-label={d.title}
                  // From md on three columns of fixed width, so that the states stand below each other
                  className="flex flex-col gap-x-4 gap-y-2 border-0 border-b border-solid border-row px-4 py-3 text-sm last:border-b-0 sm:px-5 md:grid md:grid-cols-[minmax(0,1fr)_12rem_minmax(0,21rem)] md:items-center"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium [overflow-wrap:anywhere]">{d.name}</span>
                    <span className="font-mono text-xs [overflow-wrap:anywhere] text-muted">{d.title}</span>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span
                      className={cx(
                        "font-medium",
                        d.state === "failed" || (d.group === "attention" && d.result === "failed")
                          ? "text-danger"
                          : d.group === "attention"
                            ? "text-accent"
                            : "text-strong",
                      )}
                    >
                      {notTaken
                        ? m.download_state_notImported()
                        : d.group === "finished" && d.state !== "removed"
                          ? m.download_state_completed()
                          : pickMsg(msgGroup.downloadStates, d.state)}
                    </span>
                    <span className="text-xs [overflow-wrap:anywhere] text-muted">
                      {[result, percent === null ? "" : pct(percent / 100), reason].filter(Boolean).join(" · ")}
                    </span>
                    {percent !== null && <Progress value={percent / 100} tone="info" label={d.name} text={pct(percent / 100)} />}
                  </div>
                  <div className="flex flex-col items-start gap-1 md:items-end">
                    <div className="flex flex-wrap items-center gap-2 md:justify-end">
                      {d.state === "awaiting_interaction" && d.interactionUrl && (
                        <a
                          href={d.interactionUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={buttonClass({ variant: "accent", size: "sm" })}
                        >
                          {m.quasarr_solveCaptcha()}
                        </a>
                      )}
                      {d.state === "failed" && (
                        <Button size="sm" variant="accent" onClick={() => retry.mutate(d.id)} disabled={retry.isPending}>
                          {m.quasarr_retry()}
                        </Button>
                      )}
                      {d.importedJobId && (
                        <Link to="/jobs/$jobId" params={{ jobId: String(d.importedJobId) }} className={buttonClass({ size: "sm" })}>
                          {m.quasarr_openJob()}
                        </Link>
                      )}
                      <Button size="sm" onClick={() => remove.mutate(d.id)} disabled={remove.isPending}>
                        {m.quasarr_removeEntry()}
                      </Button>
                    </div>
                    {active && <span className="text-xs text-dim">{m.downloads_keepsLoading()}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
