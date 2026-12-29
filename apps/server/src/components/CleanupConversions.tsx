/** How "Shrink" is getting on, above the table: what is refused or fails would otherwise only show on its title. */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { seasonName } from "~/components/CleanupDelete";
import { Button, Panel } from "~/components/ui";
import { listConversionsFn } from "~/functions/convert.functions";
import type { CleanupSearch } from "~/lib/cleanup";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import type { CleanupOverview } from "~/server/cleanup.server";

/** The last conversion that had been queued when the line was closed. */
const CLOSED = "namarr.cleanup.conversionsClosed";

function closedUpTo(): number {
  try {
    return Number(localStorage.getItem(CLOSED)) || 0;
  } catch {
    return 0;
  }
}

/** Every conversion in the queue: it does not say from where a file was sent. */
export function CleanupConversions({ data, search }: { data: CleanupOverview; search: CleanupSearch }) {
  const localize = useLocalize();
  const [closed, setClosed] = useState(closedUpTo);
  const { data: queue } = useQuery({
    queryKey: ["convert"],
    queryFn: () => listConversionsFn(),
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.state === "running") ? 5000 : false),
  });
  const items = queue?.items.filter((i) => i.id > closed && i.state !== "cancelled") ?? [];
  if (!items.length) return null;
  const done = items.filter((i) => i.state === "done" || i.state === "kept").length;
  const failed = items.filter((i) => i.state === "failed");

  const titleOf = (fileId: number) => {
    const film = data.films.find((f) => f.versions.some((v) => v.files.includes(fileId)));
    if (film) return { id: film.id, name: film.year ? `${film.title} (${film.year})` : film.title };
    for (const series of data.series) {
      const season = series.seasons.find((s) => s.files.includes(fileId));
      if (season) return { id: series.id, name: `${series.title}, ${seasonName(season.season)}` };
    }
  };
  const close = () => {
    const last = Math.max(...items.map((i) => i.id));
    try {
      localStorage.setItem(CLOSED, String(last));
    } catch {
      // Without storage it stays closed until the page is loaded anew
    }
    setClosed(last);
  };

  return (
    <Panel className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 text-[13px] sm:px-5">
      <div className="flex min-w-0 flex-grow basis-64 flex-wrap items-center gap-x-4 gap-y-1">
        <span role="status" className="text-strong">
          {m.clean_convertDone({ done, total: items.length })}
        </span>
        {failed.length > 0 && (
          <details className="min-w-0 open:basis-full">
            <summary className="cursor-pointer text-accent pointer-coarse:py-3">{m.clean_convertFailed({ n: failed.length })}</summary>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 pt-2 [overflow-wrap:anywhere]">
              {failed.map((i) => {
                const title = titleOf(i.fileId);
                return (
                  <li key={i.id}>
                    {title ? (
                      <Link
                        to="/library/$titleId"
                        params={{ titleId: String(title.id) }}
                        search={{ from: "cleanup", ...search }}
                        className="font-medium pointer-coarse:py-3"
                      >
                        {title.name}
                      </Link>
                    ) : (
                      <span className="font-medium">{i.file}</span>
                    )}
                    <span className="block text-muted">
                      {title && `${i.file}: `}
                      {localize(i.reason ?? "")}
                    </span>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </div>
      <Button size="sm" onClick={close}>
        {m.tasks_hide()}
      </Button>
    </Panel>
  );
}
