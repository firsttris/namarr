/** IntroDB's times of intros and end credits for players, off until turned on; in the settings. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorNote, Panel } from "~/components/ui";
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
      </div>
    </Panel>
  );
}
