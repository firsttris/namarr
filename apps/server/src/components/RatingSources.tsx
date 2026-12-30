/** IMDb's and Metacritic's ratings for "Clean up", off until turned on; in the settings. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Button, ErrorNote, Panel } from "~/components/ui";
import { getCleanupSettings, setCritics, setRatings } from "~/functions/cleanup.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

export function RatingSources() {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const { data } = useQuery({
    queryKey: ["cleanup-settings"],
    queryFn: () => getCleanupSettings(),
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data?.ratings.busy || q.state.data?.critics?.busy ? 10_000 : false),
  });
  const reload = () => Promise.all(["cleanup-settings", "cleanup"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  const turn = useMutation({ mutationFn: (enabled: boolean) => setRatings({ data: { enabled } }), onSuccess: reload });
  const critic = useMutation({ mutationFn: (enabled: boolean) => setCritics({ data: { enabled } }), onSuccess: reload });
  const there = Boolean(data);
  // Only there once asked: the browser looked for the address before
  useEffect(() => {
    if (there && window.location.hash === "#ratings") document.getElementById("ratings")?.scrollIntoView();
  }, [there]);
  if (!data) return null;
  const { ratings, critics } = data;
  const date = ratings.at && new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(ratings.at);

  return (
    <Panel id="ratings" className="flex scroll-mt-4 flex-col">
      <h2 className="m-0 px-5 pt-5 text-base font-semibold">{m.clean_ratingsTitle()}</h2>
      <div className="flex flex-col gap-2 px-5 py-4 text-[13px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-grow basis-64 text-muted">
            {!ratings.enabled ? m.sort_imdbOff() : ratings.busy ? m.sort_imdbLoading() : date ? m.sort_imdbAt({ date }) : m.sort_imdbNone()}
          </span>
          {ratings.enabled && ratings.error && (
            <Button size="sm" disabled={turn.isPending || ratings.busy} onClick={() => turn.mutate(true)}>
              {m.sort_imdbRetry()}
            </Button>
          )}
          <Button size="sm" disabled={turn.isPending} onClick={() => turn.mutate(!ratings.enabled)}>
            {ratings.enabled ? m.sort_imdbDisable() : m.sort_imdbEnable()}
          </Button>
        </div>
        {ratings.enabled && ratings.error && <span className="text-danger">{localize(ratings.error)}</span>}
        <span className="text-muted">
          {m.sort_imdbTerms()}{" "}
          <a href="https://developer.imdb.com/non-commercial-datasets/" target="_blank" rel="noreferrer" className="no-underline">
            {m.sort_imdbTermsLink()}
          </a>
        </span>
        {ratings.enabled && <span className="text-muted">{m.sort_imdbCredit()}</span>}
        {data.info.busy && data.info.total > 0 && (
          <span className="text-muted">{m.sort_reading({ done: data.info.done, total: data.info.total })}</span>
        )}
        <ErrorNote error={turn.error} />
      </div>
      <div className="flex flex-col gap-2 border-t border-row px-5 py-4 text-[13px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-grow basis-64 text-muted">{critics ? m.sort_criticsOn() : m.sort_criticsOff()}</span>
          {critics?.error && (
            <Button size="sm" disabled={critic.isPending || critics.busy} onClick={() => critic.mutate(true)}>
              {m.sort_imdbRetry()}
            </Button>
          )}
          <Button size="sm" disabled={critic.isPending} onClick={() => critic.mutate(!critics)}>
            {critics ? m.sort_imdbDisable() : m.sort_criticsEnable()}
          </Button>
        </div>
        {critics && !critics.hasKey && <span className="text-muted">{m.sort_criticsNoKey()}</span>}
        {critics?.hasKey && (
          <span className="text-muted" role="status">
            {[
              m.sort_criticsLoaded({ loaded: critics.loaded, wanted: critics.wanted }),
              critics.waiting ? m.sort_criticsTomorrow() : critics.busy ? m.sort_criticsLoading() : "",
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
        )}
        {critics?.error && <span className="text-danger">{localize(critics.error)}</span>}
        {critics?.hasKey && (
          <span className="text-muted">
            {m.sort_criticsTerms()}{" "}
            <a href="https://www.omdbapi.com" target="_blank" rel="noreferrer" className="no-underline">
              {m.sort_criticsTermsLink()}
            </a>
          </span>
        )}
        <ErrorNote error={critic.error} />
      </div>
    </Panel>
  );
}
