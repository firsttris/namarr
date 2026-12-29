import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChevronIcon } from "~/components/icons";
import { Button, cx, ErrorNote, Panel, Poster } from "~/components/ui";
import { getLibraryCalendar } from "~/functions/calendar.functions";
import {
  addMonths,
  canStep,
  type DayEntry,
  dayEntries,
  episodeCodes,
  formatDay,
  hasPage,
  localToday,
  monthGrid,
  nextAfterMonth,
  type UpcomingSearch,
  weekStart,
} from "~/lib/calendar";
import { localeOf, useLang } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

const route = getRouteApi("/library");
/** More entries than this do not fit into a day; the last place then says how many more there are. */
const FIT = 3;

/** There (check) or missing (dashed circle): the shape says it, the colour only helps. */
function Mark({ entry, past }: { entry: Pick<DayEntry, "missing" | "episodes">; past: boolean }) {
  const have = entry.missing === 0;
  if (!have && !past) return null;
  const label = have
    ? m.library_calendarHave()
    : entry.episodes.length > 1
      ? m.library_missingCount({ n: entry.missing })
      : m.library_statusMissing();
  return (
    <span className={cx("inline-flex flex-shrink-0", have ? "text-ok" : "text-accent")} title={label}>
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        {have ? (
          <path d="M3 8.5l3.2 3L13 4.5" />
        ) : (
          <>
            <circle cx="8" cy="8" r="6.2" strokeWidth="1.5" strokeDasharray="3 2" />
            <path d="M8 4.8v3.8M8 11v.2" />
          </>
        )}
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  );
}

const codeOf = (e: DayEntry) => (e.kind === "film" ? m.library_calendarFilm() : episodeCodes(e.episodes));

/** To the title page at its season; a film that is not there leads to its film series, once it is out. */
function EntryLink({
  entry,
  out,
  className,
  title,
  children,
}: {
  entry: DayEntry;
  /** Its day has come. */
  out: boolean;
  className: string;
  title?: string;
  children: ReactNode;
}) {
  if (!hasPage(entry, out))
    return (
      <span className={cx(className, "cursor-default hover:bg-transparent")} title={title}>
        {children}
      </span>
    );
  return entry.titleId === null ? (
    <Link to="/library" search={{ tab: "overview", kind: "collections" }} className={className} title={title}>
      {children}
    </Link>
  ) : (
    <Link
      to="/library/$titleId"
      params={{ titleId: String(entry.titleId) }}
      search={{ season: entry.episodes[0]?.season }}
      className={className}
      title={title}
    >
      {children}
    </Link>
  );
}

export function LibraryCalendar({ viewSwitch }: { viewSwitch: ReactNode }) {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { lang } = useLang();
  const locale = localeOf(lang);
  // The viewer's day, which the server does not know: set after the first render
  const [today, setToday] = useState<string>();
  useEffect(() => {
    const look = () => setToday(localToday());
    look();
    // A page left open over midnight
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  const month = search.month ?? today?.slice(0, 7);
  const weeks = month ? monthGrid(month, weekStart(lang)) : [];
  const from = weeks[0]?.[0] ?? "";
  const to = weeks.at(-1)?.[6] ?? "";
  const query = useQuery({
    queryKey: ["library", "calendar", from, to],
    queryFn: () => getLibraryCalendar({ data: { from, to } }),
    placeholderData: keepPreviousData,
    enabled: Boolean(month),
  });

  const panel = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The day just chosen, to be brought into view once it is what the panel shows
  const [reveal, setReveal] = useState<{ day: string; focus: boolean }>();
  const loaded = Boolean(query.data) && !query.isPlaceholderData;
  useEffect(() => {
    if (reveal && query.isError) setReveal(undefined);
    if (!reveal || reveal.day !== search.day || !loaded || !panel.current) return;
    setReveal(undefined);
    if (reveal.focus) panel.current.focus({ preventScroll: true });
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    panel.current.closest("section")?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [reveal, search.day, loaded, query.isError]);

  if (!month || !today)
    return (
      <Panel className="min-h-96" aria-busy="true">
        {viewSwitch}
      </Panel>
    );

  const days = new Map(
    weeks
      .flat()
      .map((day) => [
        day,
        dayEntries(query.data?.episodes.filter((e) => e.date === day) ?? [], query.data?.films.filter((f) => f.date === day) ?? []),
      ]),
  );
  const change = (next: UpcomingSearch) =>
    void navigate({ search: { ...search, tab: "upcoming", view: "calendar", ...next }, replace: true, resetScroll: false });
  const show = (next: string | undefined) => change({ month: next, day: undefined });
  const open = (day: string, from: HTMLElement) => {
    opener.current = from;
    setReveal({ day, focus: true });
    change({ day });
  };
  // Narrow: the list is below the grid; the focus stays on the day
  const pick = (day: string) => {
    setReveal({ day, focus: false });
    change({ day });
  };
  const jump = (next: string) => {
    show(next.slice(0, 7));
    // The button goes away with the empty month
    heading.current?.focus();
  };
  const close = () => {
    change({ day: undefined });
    // After a reload there is no button that opened it
    (opener.current ?? heading.current)?.focus();
  };

  const inMonth = (day: string) => day.startsWith(month);
  const busyDays = weeks.flat().filter((d) => inMonth(d) && days.get(d)!.length > 0);
  const chosen = search.day && days.has(search.day) ? search.day : undefined;
  // A narrow screen always shows one day: today or the next one with something on it
  const shown = chosen ?? busyDays.find((d) => d >= today) ?? busyDays.at(-1) ?? (inMonth(today) ? today : `${month}-01`);

  const title = formatDay(`${month}-01`, locale, { month: "long", year: "numeric" });
  const longDay = (day: string) => formatDay(day, locale, { weekday: "long", day: "numeric", month: "long" });
  const nextDay = nextAfterMonth(
    weeks.flat().filter((d) => days.get(d)!.length > 0),
    month,
    query.data?.next,
  );
  const marked = weeks.flat().some((d) => days.get(d)!.some((e) => d < today || e.missing === 0));

  return (
    <div className="@container flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center gap-1 @xl:w-auto">
          <Button
            aria-label={m.library_calendarPrev()}
            title={m.library_calendarPrev()}
            disabled={!canStep(month, -1)}
            onClick={() => show(addMonths(month, -1))}
          >
            <span className="rotate-90">
              <ChevronIcon size={16} />
            </span>
          </Button>
          <h2
            ref={heading}
            tabIndex={-1}
            aria-live="polite"
            aria-atomic="true"
            className="m-0 min-w-0 flex-grow text-center text-lg font-semibold @xl:min-w-48"
          >
            {title}
          </h2>
          <Button
            aria-label={m.library_calendarNext()}
            title={m.library_calendarNext()}
            disabled={!canStep(month, 1)}
            onClick={() => show(addMonths(month, 1))}
          >
            <span className="-rotate-90">
              <ChevronIcon size={16} />
            </span>
          </Button>
        </div>
        <Button
          onClick={() => {
            setToday(localToday());
            show(undefined);
          }}
        >
          {m.library_calendarToday()}
        </Button>
        {viewSwitch}
      </div>

      <ErrorNote error={query.error} onRetry={() => void query.refetch()} />

      <Panel className="overflow-hidden" aria-busy={!loaded && !query.error}>
        {loaded && busyDays.length === 0 && (
          <div className="flex flex-wrap items-center gap-3 border-b border-row px-4 py-3 text-[13px] text-muted sm:px-5">
            <span className="flex-grow">{!nextDay && to >= today ? m.library_upcomingEmpty() : m.library_calendarEmpty()}</span>
            {nextDay && (
              <Button size="sm" onClick={() => jump(nextDay)}>
                {m.library_calendarJump({ month: formatDay(nextDay, locale, { month: "long", year: "numeric" }) })}
              </Button>
            )}
          </div>
        )}
        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr>
              {weeks[0]!.map((day) => (
                <th key={day} scope="col" className="bg-panel-3 py-2 text-xs font-semibold tracking-[0.05em] text-dim uppercase">
                  <span aria-hidden="true">{formatDay(day, locale, { weekday: "short" }).replace(".", "")}</span>
                  <span className="sr-only">{formatDay(day, locale, { weekday: "long" })}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week[0]}>
                {week.map((day) => {
                  const entries = days.get(day)!;
                  const visible = entries.length > FIT ? FIT - 1 : entries.length;
                  const past = day < today;
                  const isToday = day === today;
                  const number = (
                    <span
                      // In a day's button the name says the date
                      aria-hidden={entries.length > 0 ? true : undefined}
                      className={cx(
                        "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 font-mono text-xs",
                        isToday
                          ? "bg-accent-fill font-bold text-accent-ink"
                          : !inMonth(day)
                            ? "text-faint"
                            : past
                              ? "text-muted"
                              : "font-semibold text-strong",
                      )}
                    >
                      {Number(day.slice(8))}
                    </span>
                  );
                  const todayNote = isToday && <span className="sr-only"> ({m.library_calendarToday()})</span>;
                  return (
                    <td
                      key={day}
                      aria-current={isToday ? "date" : undefined}
                      className={cx(
                        "border-0 border-t border-l border-solid border-row p-0 align-top first:border-l-0 @xl:h-28",
                        !inMonth(day) && "bg-bg",
                        chosen === day && "bg-hover",
                      )}
                    >
                      {/* Wide: the entries in the day */}
                      <div className="hidden min-w-0 flex-col gap-1 p-1.5 @xl:flex">
                        {entries.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={chosen === day}
                            onClick={(e) => open(day, e.currentTarget)}
                            className="cursor-pointer self-start rounded-full border-0 bg-transparent p-0 hover:ring-1 hover:ring-line-hover"
                          >
                            {number}
                            <span className="sr-only"> {m.library_calendarDay({ date: longDay(day), n: entries.length })}</span>
                            {todayNote}
                          </button>
                        ) : (
                          <span className="self-start">
                            {number}
                            {todayNote}
                          </span>
                        )}
                        {entries.length > 0 && (
                          <ul className="m-0 flex list-none flex-col gap-1 p-0">
                            {entries.slice(0, visible).map((entry) => (
                              <li key={entry.key} className="flex min-w-0">
                                <EntryLink
                                  entry={entry}
                                  out={day <= today}
                                  title={`${entry.title} · ${codeOf(entry)}`}
                                  className="flex min-w-0 flex-grow flex-wrap items-center gap-x-1.5 rounded-md p-0.5 text-ink no-underline hover:bg-hover hover:text-strong @4xl:flex-nowrap @4xl:items-start"
                                >
                                  <span className="order-2 flex-shrink-0 @4xl:order-none">
                                    <Poster title={entry.title} src={entry.poster ?? undefined} size="sm" />
                                  </span>
                                  <span className="contents min-w-0 flex-col @4xl:flex">
                                    <span className="order-1 w-full truncate text-xs leading-4 font-medium @4xl:line-clamp-2 @4xl:whitespace-normal @4xl:[overflow-wrap:anywhere]">
                                      {entry.title}
                                    </span>
                                    <span className="order-3 flex min-w-0 flex-1 flex-col items-start font-mono text-[10px] leading-4 text-muted @4xl:flex-row @4xl:items-center @4xl:gap-1 @4xl:text-[11px]">
                                      <span className="min-w-0 [overflow-wrap:anywhere]">{codeOf(entry)}</span>
                                      <Mark entry={entry} past={past} />
                                    </span>
                                  </span>
                                </EntryLink>
                              </li>
                            ))}
                          </ul>
                        )}
                        {entries.length > visible && (
                          <button
                            type="button"
                            aria-expanded={chosen === day}
                            onClick={(e) => open(day, e.currentTarget)}
                            className="min-h-6 cursor-pointer self-start rounded-md border-0 pointer-coarse:min-h-11 bg-chip px-2 text-[11px] font-semibold text-chip-ink hover:text-strong"
                          >
                            {m.library_calendarMore({ n: entries.length - visible })}
                            <span className="sr-only">, {longDay(day)}</span>
                          </button>
                        )}
                      </div>
                      {/* Narrow: a marker per day, the chosen one is listed below */}
                      <button
                        type="button"
                        aria-pressed={shown === day}
                        onClick={() => pick(day)}
                        className={cx(
                          "relative flex h-18 w-full cursor-pointer flex-col items-center gap-1 border-0 bg-transparent px-0 pt-1 @xl:hidden",
                          shown === day && "bg-hover ring-2 ring-accent ring-inset",
                        )}
                      >
                        <span aria-hidden="true">{number}</span>
                        <span className="sr-only"> {m.library_calendarDay({ date: longDay(day), n: entries.length })}</span>
                        {todayNote}
                        {past && entries.some((x) => x.missing > 0) && (
                          <span className="absolute top-0.5 right-0.5 flex">
                            <Mark entry={{ missing: 1, episodes: [] }} past />
                          </span>
                        )}
                        {entries.length > 0 && (
                          <span className="relative flex" aria-hidden="true">
                            <Poster title={entries[0]!.title} src={entries[0]!.poster ?? undefined} size="sm" />
                            {entries.length > 1 && (
                              <span className="absolute -right-2.5 -bottom-1 rounded-full border border-line-2 bg-panel px-1 font-mono text-[10px] leading-4 text-strong">
                                +{entries.length - 1}
                              </span>
                            )}
                          </span>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      {marked && (
        <p aria-hidden="true" className="m-0 flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Mark entry={{ missing: 0, episodes: [] }} past /> {m.library_calendarHave()}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Mark entry={{ missing: 1, episodes: [] }} past /> {m.library_statusMissing()}
          </span>
        </p>
      )}

      {loaded && (
        <DayPanel
          day={shown}
          entries={days.get(shown)!}
          heading={longDay(shown)}
          past={shown < today}
          out={shown <= today}
          headingRef={panel}
          onClose={chosen ? close : undefined}
          className={chosen ? undefined : "@xl:hidden"}
        />
      )}
    </div>
  );
}

/** Everything of one day, with the names of the episodes. */
function DayPanel({
  day,
  entries,
  heading,
  past,
  out,
  headingRef,
  onClose,
  className,
}: {
  day: string;
  entries: DayEntry[];
  heading: string;
  past: boolean;
  out: boolean;
  headingRef: React.Ref<HTMLHeadingElement>;
  onClose?: () => void;
  className?: string;
}) {
  const id = `calendar-day-${day}`;
  return (
    <Panel aria-labelledby={id} className={cx("flex scroll-my-4 flex-col", className)}>
      <div className="flex items-center gap-3 border-b border-row px-4 py-2.5 sm:px-5">
        <h3 id={id} ref={headingRef} tabIndex={-1} className="m-0 flex-grow text-sm font-semibold">
          {heading}
        </h3>
        {/* A narrow screen always has a day open */}
        {onClose && (
          <span className="hidden @xl:block">
            <Button size="sm" onClick={onClose}>
              {m.common_close()}
            </Button>
          </span>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="m-0 px-4 py-3 text-[13px] text-muted sm:px-5">{m.library_calendarNothing()}</p>
      ) : (
        <ul className="m-0 grid list-none gap-x-6 p-0 @4xl:grid-cols-2">
          {entries.map((entry) => (
            <li key={entry.key} className="flex min-w-0 gap-3 px-4 py-3 sm:px-5">
              <Poster title={entry.title} src={entry.poster ?? undefined} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <EntryLink entry={entry} out={out} className="text-sm font-medium text-strong [overflow-wrap:anywhere]">
                  {entry.title}
                </EntryLink>
                <span className="flex items-center gap-1.5 font-mono text-xs text-accent">
                  {codeOf(entry)}
                  <Mark entry={entry} past={past} />
                </span>
                {entry.episodes.length === 1 && entry.episodes[0]!.episodeTitle && (
                  <span className="text-[13px] text-muted [overflow-wrap:anywhere]">{entry.episodes[0]!.episodeTitle}</span>
                )}
                {entry.episodes.length > 1 && (
                  <ol className="m-0 flex list-none flex-col p-0 pt-1 text-[13px] text-muted">
                    {entry.episodes.map((e) => (
                      <li key={`${e.season}x${e.episode}`} className="flex min-w-0 items-center gap-2">
                        <span className="flex-shrink-0 font-mono text-xs">E{String(e.episode).padStart(2, "0")}</span>
                        <span className="min-w-0 truncate">{e.episodeTitle}</span>
                        <Mark entry={{ missing: e.have ? 0 : 1, episodes: [e] }} past={past} />
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
