/** Times of intros and end credits for players: from IntroDB, off until turned on, and heard in the files; in the settings. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorNote, Panel } from "~/components/ui";
import { cancelAllIntrosFn, findAllIntrosFn, getIntroAllFn } from "~/functions/intro.functions";
import { getIntroDb, setIntroDb } from "~/functions/segments.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

export function SegmentSources() {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const { data } = useQuery({
    queryKey: ["introdb"],
    queryFn: () => getIntroDb(),
    refetchInterval: (q) => (q.state.data?.busy ? 10_000 : false),
  });
  const turn = useMutation({
    mutationFn: (enabled: boolean) => setIntroDb({ data: { enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["introdb"] }),
  });
  if (!data) return null;
  const date = data.at && new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(data.at);

  return (
    <Panel className="flex flex-col">
      <h2 className="m-0 px-5 pt-5 text-base font-semibold">{m.segments_title()}</h2>
      <div className="flex flex-col gap-2 px-5 py-4 text-[13px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-grow basis-64 text-muted" role="status">
            {!data.enabled ? m.segments_off() : data.busy ? m.segments_loading() : date ? m.segments_at({ date }) : m.segments_none()}
          </span>
          {data.enabled && data.error && (
            <Button size="sm" disabled={turn.isPending || data.busy} onClick={() => turn.mutate(true)}>
              {m.segments_retry()}
            </Button>
          )}
          <Button size="sm" disabled={turn.isPending} onClick={() => turn.mutate(!data.enabled)}>
            {data.enabled ? m.segments_disable() : m.segments_enable()}
          </Button>
        </div>
        {data.enabled && data.error && (
          <span className="text-danger" role="alert">
            {localize(data.error)}
          </span>
        )}
        <span className="text-muted">
          {m.segments_credit()}{" "}
          <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer" className="no-underline">
            {m.segments_licenseLink()}
          </a>
        </span>
        <ErrorNote error={turn.error} />
        <MissingIntros />
      </div>
    </Panel>
  );
}

/** "Find intro" for every season that lacks a time; it runs on the server, the page only asks how far it is. */
function MissingIntros() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["introAll"],
    queryFn: () => getIntroAllFn(),
    refetchInterval: (q) => (q.state.data?.running ? 2000 : false),
  });
  const run = useMutation({
    mutationFn: (start: boolean) => (start ? findAllIntrosFn() : cancelAllIntrosFn()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["introAll"] }),
  });

  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-row pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-grow basis-64 text-muted">{m.intro_allHint()}</span>
        <Button size="sm" disabled={run.isPending} onClick={() => run.mutate(!data?.running)}>
          {data?.running ? m.common_cancel() : m.intro_allFind()}
        </Button>
      </div>
      {data && (
        <span className="text-muted" role="status">
          {data.running
            ? m.intro_allRunning({ season: data.season, total: data.total })
            : data.cancelled
              ? m.intro_cancelled()
              : data.total
                ? m.intro_allDone({ total: data.total })
                : m.intro_allNothing()}
          {data.failed ? ` ${m.intro_allFailed({ n: data.failed })}` : ""}
        </span>
      )}
      <ErrorNote error={run.error} />
    </div>
  );
}
