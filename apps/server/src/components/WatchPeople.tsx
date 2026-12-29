/** Whose watching on the media servers counts, in the settings. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, cx, ErrorNote, Panel, segmentClass, segmentGroupClass } from "~/components/ui";
import { getCleanupSettings, goOnWithoutServer } from "~/functions/cleanup.functions";
import { chooseWatched } from "~/functions/watched.functions";
import { useLocalize } from "~/lib/i18n";
import type { WatchedMode } from "~/lib/watched";
import * as m from "~/paraglide/messages";

export function WatchPeople() {
  const qc = useQueryClient();
  const localize = useLocalize();
  const { data } = useQuery({ queryKey: ["cleanup-settings"], queryFn: () => getCleanupSettings(), refetchOnWindowFocus: false });
  // Until the choice was confirmed once, ticking changes only what will be confirmed
  const [draft, setDraft] = useState<string[]>();
  const reload = () => Promise.all(["cleanup-settings", "cleanup"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  const choose = useMutation({ mutationFn: (v: { users: string[]; mode: WatchedMode }) => chooseWatched({ data: v }), onSuccess: reload });
  const goOn = useMutation({ mutationFn: () => goOnWithoutServer(), onSuccess: reload });
  if (!data || (!data.configured && !data.serverGone)) return null;
  const chosen = (data.unchosen && draft) || data.users.filter((u) => u.chosen).map((u) => u.key);
  const manyServers = new Set(data.users.map((u) => u.server)).size > 1;

  return (
    <Panel className="flex flex-col gap-3 p-5">
      {data.serverGone ? (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span className="min-w-0 flex-grow basis-64 text-danger">{m.clean_serverGone()}</span>
          <Button size="sm" disabled={goOn.isPending} onClick={() => goOn.mutate()}>
            {m.sort_goOnWithout()}
          </Button>
        </div>
      ) : (
        <fieldset className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1 border-0 p-0">
          <legend className="mb-2 p-0 text-base font-semibold">{m.gone_people()}</legend>
          {data.users.map((u) => (
            <label key={u.key} className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(u.key)}
                disabled={choose.isPending}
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
      )}
      {data.error && <span className="text-[13px] text-danger">{localize(data.error)}</span>}
      {!data.serverGone && !data.error && chosen.length === 0 && <span className="text-[13px] text-accent">{m.gone_peopleNone()}</span>}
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
      {data.plex && <span className="text-[13px] text-muted">{m.clean_plex()}</span>}
      {data.neverOff && <span className="text-[13px] text-accent">{m.clean_neverOff()}</span>}
      {!data.serverGone && (data.unchosen || data.stale || data.newUsers.length > 0) && (
        <div className="flex flex-wrap items-center gap-3">
          {data.unchosen && <span className="min-w-0 flex-grow basis-64 text-[13px] text-ink">{m.gone_confirmFirst()}</span>}
          {data.stale && <span className="min-w-0 flex-grow basis-64 text-[13px] text-danger">{m.gone_stale()}</span>}
          <Button size="sm" disabled={choose.isPending} onClick={() => choose.mutate({ users: chosen, mode: data.mode })}>
            {m.gone_confirmChoice()}
          </Button>
        </div>
      )}
      <ErrorNote error={choose.error ?? goOn.error} />
    </Panel>
  );
}
