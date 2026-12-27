import { getRouteApi, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ListIcon } from "~/components/icons";
import { LibraryCalendar } from "~/components/LibraryCalendar";
import { cx, Panel, segmentClass, segmentGroupClass } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { formatDay, parseView, type UpcomingView } from "~/lib/calendar";
import { localeOf } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

type UpcomingEpisode = Awaited<ReturnType<typeof getLibraryOverview>>["upcoming"][number];

const route = getRouteApi("/library");
const STORAGE_KEY = "namarr.library.upcoming";

const CalendarIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="2" y="3" width="12" height="11" rx="2" />
    <path d="M2 6.5h12M5.5 1.5V4M10.5 1.5V4" />
  </svg>
);

/** "Upcoming" as a list or a month. The choice is in the address and remembered in the browser. */
export function LibraryUpcoming({ upcoming }: { upcoming: UpcomingEpisode[] }) {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  // Read after the first render: the server does not know it
  const [stored, setStored] = useState<UpcomingView>();
  useEffect(() => {
    try {
      setStored(parseView(window.localStorage.getItem(STORAGE_KEY)));
    } catch {
      // ignore storage errors
    }
  }, []);
  const view = search.view ?? stored ?? "list";

  const change = (next: UpcomingView) => {
    setStored(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    void navigate({ search: { ...search, tab: "upcoming", view: next }, replace: true, resetScroll: false });
  };

  const views = [
    { id: "list" as const, label: m.library_viewList(), icon: <ListIcon size={14} /> },
    { id: "calendar" as const, label: m.library_viewCalendar(), icon: <CalendarIcon /> },
  ];
  const viewSwitch = (
    <div role="group" aria-label={m.library_viewMode()} className={cx(segmentGroupClass(), "ml-auto")}>
      {views.map((v) => (
        <button
          key={v.id}
          type="button"
          aria-pressed={view === v.id}
          onClick={() => change(v.id)}
          className={cx(segmentClass(view === v.id), "gap-1.5")}
        >
          {v.icon}
          {v.label}
        </button>
      ))}
    </div>
  );

  if (view === "calendar") return <LibraryCalendar viewSwitch={viewSwitch} />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex">{viewSwitch}</div>
      <UpcomingList upcoming={upcoming} />
    </div>
  );
}

function UpcomingList({ upcoming }: { upcoming: UpcomingEpisode[] }) {
  const locale = localeOf();
  return (
    <Panel className="flex flex-col">
      <div className="border-b border-row px-4 py-3 text-[13px] text-muted sm:px-5">{m.library_upcomingHint()}</div>
      {upcoming.length === 0 ? (
        <p className="m-0 px-5 py-4 text-[13px] text-muted">{m.library_upcomingEmpty()}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {upcoming.map((u) => (
            <li
              key={`${u.titleId}-${u.season}-${u.episode}`}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 border-0 border-b border-solid border-row px-4 py-3 text-sm sm:px-5"
            >
              <span className="w-28 flex-shrink-0 font-mono text-xs text-muted">
                {formatDay(u.airDate, locale, { dateStyle: "medium" })}
              </span>
              <Link to="/library/$titleId" params={{ titleId: String(u.titleId) }} className="font-medium text-strong">
                {u.seriesTitle}
              </Link>
              <span className="font-mono text-xs text-accent">
                S{String(u.season).padStart(2, "0")}E{String(u.episode).padStart(2, "0")}
              </span>
              {u.episodeTitle && <span className="min-w-0 truncate text-muted">{u.episodeTitle}</span>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
