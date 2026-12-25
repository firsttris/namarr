import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorNote, Panel } from "~/components/ui";
import { forgetMatch, getRemembered } from "~/functions/library.functions";
import * as m from "~/paraglide/messages";

const KEY = ["remembered"];
const NAMES: Record<string, string> = { tmdb: "TMDB", tvdb: "TheTVDB", tvmaze: "TVmaze", anidb: "AniDB", musicbrainz: "MusicBrainz" };

/** Settings → Metadata: matches chosen by hand and remembered; one remembered by mistake can go here. */
export function RememberedMatches() {
  const qc = useQueryClient();
  const matches = useQuery({ queryKey: KEY, queryFn: () => getRemembered() });
  const remove = useMutation({
    mutationFn: (id: number) => forgetMatch({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <Panel className="flex flex-col gap-3 p-5">
      <h2 className="m-0 text-base font-semibold">{m.settings_remembered()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.settings_rememberedHint()}</p>
      {matches.data?.length === 0 && <p className="m-0 text-[13px] text-dim">{m.settings_rememberedNone()}</p>}
      {Boolean(matches.data?.length) && (
        <ul className="m-0 flex max-h-96 list-none flex-col overflow-y-auto p-0">
          {matches.data!.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-0 border-b border-solid border-row py-2">
              <span className="min-w-0 flex-grow basis-40 text-sm [overflow-wrap:anywhere]">{o.pattern}</span>
              {o.title && <span className="min-w-0 text-[13px] text-soft [overflow-wrap:anywhere]">{o.title}</span>}
              <span className="text-xs text-muted">
                {NAMES[o.provider] ?? o.provider} <span className="font-mono">{o.externalId}</span>
              </span>
              <Button
                size="sm"
                aria-label={m.folders_remove({ name: o.pattern })}
                disabled={remove.isPending}
                onClick={() => remove.mutate(o.id)}
              >
                {m.common_remove()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={matches.error ?? remove.error} />
    </Panel>
  );
}
