/** The films and series of the overview in its three views. */
import { Link } from "@tanstack/react-router";
import { memo } from "react";
import type { ViewMode } from "~/components/LibraryBar";
import { letterId } from "~/components/LibraryLetters";
import { cx, Panel, tileStyle } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { affected, type Filtered, type HealthFilter, languageName } from "~/lib/library-health";
import { letterOf } from "~/lib/library-list";
import { formatName } from "~/lib/library-savings";
import * as m from "~/paraglide/messages";

export type OverviewTitle = Awaited<ReturnType<typeof getLibraryOverview>>["titles"][number];

/** Upgrades TMDB w185 thumbnails to crisp w342 cover art for the poster grid; leaves other sources untouched. */
const posterUrl = (url: string | null) => (url ? url.replace("/t/p/w185/", "/t/p/w342/") : null);

const hasIssues = (t: OverviewTitle) => t.missingCount > 0 || t.duplicateCount > 0 || t.wrongNameCount > 0 || t.health.damaged > 0;

export const LibraryTitles = memo(function LibraryTitles({
  titles,
  view,
  firstIdByLetter,
  language,
  link,
  onOpen,
  health,
  soundLanguage,
  format,
  rated,
}: {
  titles: OverviewTitle[];
  view: ViewMode;
  firstIdByLetter: Map<string, number>;
  /** What the titles are in: its articles do not count. */
  language: string;
  /** What a title is opened with, so that the way back leads to the same list. */
  link: Filtered;
  onOpen: () => void;
  health?: HealthFilter;
  /** The language looked for in sound and subtitles. */
  soundLanguage: string;
  format?: string;
  /** IMDb's ratings are loaded. */
  rated: boolean;
}) {
  const nameOf = (code: string) => languageName(code, localeOf());
  const inFormat = (t: OverviewTitle) => t.health.formats.find((f) => f.codec === format)?.files ?? 0;
  const columns = rated
    ? "sm:grid-cols-[minmax(0,1fr)_4.5rem_3.5rem_8.5rem_minmax(7rem,auto)_1rem] xl:grid-cols-[minmax(0,1.6fr)_4.5rem_3.5rem_minmax(0,1fr)_7rem_3rem_5rem_13rem_1rem]"
    : "sm:grid-cols-[minmax(0,1fr)_4.5rem_3.5rem_8.5rem_minmax(7rem,auto)_1rem] xl:grid-cols-[minmax(0,1.6fr)_4.5rem_3.5rem_minmax(0,1fr)_7rem_5rem_13rem_1rem]";
  const conditionBadge = (t: OverviewTitle, style: "poster" | "flat") => {
    const badge = style === "poster" ? "rounded-md border border-line-2 bg-bg/90 font-mono text-[11px]" : "rounded bg-panel-2";
    const n = health ? affected(t.health, health, soundLanguage) : 0;
    const label = {
      audio: m.library_badgeAudio({ n, language: nameOf(soundLanguage) }),
      subtitles: m.library_badgeSubtitles({ n }),
      untagged: m.library_badgeUntagged({ n }),
      lowres: m.library_badgeLowRes({ n }),
    };
    return (
      <>
        {health && health !== "damaged" && t.fileCount > 1 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-ink")}>{label[health]}</span>
        )}
        {format && t.fileCount > 1 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-ink")}>
            {inFormat(t)} × {formatName(format)}
          </span>
        )}
        {t.health.damaged > 0 && (
          <span className={cx(badge, "px-1.5 py-0.5 font-medium text-danger")}>{m.library_damagedBadge({ n: t.health.damaged })}</span>
        )}
      </>
    );
  };
  return view === "poster" ? (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
      {titles.map((t) => {
        const cover = posterUrl(t.poster);
        const letter = letterOf(t.title, language);
        const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
        const pct = t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : 100;
        const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
        return (
          <Link
            key={t.id}
            id={isFirstOfLetter ? letterId(letter) : undefined}
            to="/library/$titleId"
            params={{ titleId: String(t.id) }}
            search={link}
            onClick={onOpen}
            className="group flex scroll-mt-4 flex-col overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 hover:-translate-y-0.5 hover:border-line-hover hover:shadow-md"
          >
            <div className="relative aspect-[2/3] w-full overflow-hidden bg-panel-2">
              {cover ? (
                <img
                  src={cover}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                />
              ) : (
                <div
                  style={tileStyle(t.title)}
                  className="poster-tile flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center"
                >
                  <span className="font-mono text-2xl font-bold tracking-tight">{t.title.slice(0, 2).toUpperCase()}</span>
                  <span className="line-clamp-2 text-[11px] opacity-75">{t.title}</span>
                </div>
              )}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/50 to-transparent" />
              <div className="pointer-events-none absolute top-2 right-2 flex flex-col items-end gap-1">
                {conditionBadge(t, "poster")}
                {t.missingCount > 0 && (
                  <span className="rounded-md bg-accent-fill px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent-ink shadow-sm">
                    {m.library_missingCount({ n: t.missingCount })}
                  </span>
                )}
                {t.duplicateCount > 0 && (
                  <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-danger backdrop-blur-xs">
                    {m.library_duplicatesBadge({ n: t.duplicateCount, count: t.duplicateCount })}
                  </span>
                )}
                {t.wrongNameCount > 0 && (
                  <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink backdrop-blur-xs">
                    {m.library_wrongBadge({ n: t.wrongNameCount, count: t.wrongNameCount })}
                  </span>
                )}
                {t.ignored && (
                  <span className="rounded-md border border-line-2 bg-bg/90 px-1.5 py-0.5 text-[11px] font-medium text-muted backdrop-blur-xs">
                    {m.library_ignoredBadge()}
                  </span>
                )}
              </div>
              {t.kind === "series" && t.totalEpisodes > 0 && (
                <div className="absolute right-0 bottom-0 left-0 h-1 bg-black/50">
                  <div className={cx("h-full transition-all", complete ? "bg-ok" : "bg-accent-fill")} style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
            <div className="flex flex-col gap-0.5 p-2.5">
              <div className="truncate text-sm font-semibold text-strong" title={t.title}>
                {t.title}
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted">
                <span className="font-mono">{t.year ?? "—"}</span>
                <span className="truncate font-mono">
                  {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_fileCount({ n: t.fileCount })}
                </span>
              </div>
              {t.upcomingCount > 0 && <div className="text-[11px] text-info">{m.library_upcomingCount({ n: t.upcomingCount })}</div>}
            </div>
          </Link>
        );
      })}
    </div>
  ) : view === "compact" ? (
    <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
      {titles.map((t) => {
        const cover = posterUrl(t.poster);
        const letter = letterOf(t.title, language);
        const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
        const pct = t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : 100;
        const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
        return (
          <Link
            key={t.id}
            id={isFirstOfLetter ? letterId(letter) : undefined}
            to="/library/$titleId"
            params={{ titleId: String(t.id) }}
            search={link}
            onClick={onOpen}
            className="group flex scroll-mt-4 overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 hover:-translate-y-0.5 hover:border-line-hover hover:shadow-sm"
          >
            <div className="relative aspect-[2/3] w-20 flex-shrink-0 overflow-hidden bg-panel-2 sm:w-24">
              {cover ? (
                <img
                  src={cover}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                />
              ) : (
                <div
                  style={tileStyle(t.title)}
                  className="poster-tile flex h-full w-full items-center justify-center font-mono text-lg font-bold"
                >
                  {t.title.slice(0, 2).toUpperCase()}
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-grow flex-col justify-between gap-2.5 p-3.5">
              <div className="flex flex-col gap-1">
                <div className="line-clamp-2 text-sm font-semibold leading-snug text-strong" title={t.title}>
                  {t.title}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px]">
                    {t.kind === "series" ? m.library_kindSeriesOne() : m.library_kindMovieOne()}
                  </span>
                  {t.year && <span className="font-mono">{t.year}</span>}
                  <span>·</span>
                  <span className="font-mono">
                    {t.kind === "series"
                      ? m.library_episodesProgress({ have: t.haveEpisodes, total: t.totalEpisodes })
                      : m.library_fileCount({ n: t.fileCount })}
                  </span>
                </div>
                {t.genres && <div className="truncate text-xs text-muted">{t.genres.slice(0, 3).join(", ")}</div>}
              </div>

              <div className="flex flex-col gap-2">
                {t.kind === "series" && t.totalEpisodes > 0 && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                    <div
                      className={cx("h-full rounded-full transition-all", complete ? "bg-ok" : "bg-accent-fill")}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {conditionBadge(t, "flat")}
                  {!hasIssues(t) && !t.ignored && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-ok">✓ {m.library_statusOk()}</span>
                  )}
                  {t.missingCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                      {m.library_missingCount({ n: t.missingCount })}
                    </span>
                  )}
                  {t.upcomingCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 text-info">{m.library_upcomingCount({ n: t.upcomingCount })}</span>
                  )}
                  {t.duplicateCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-danger">
                      {m.library_duplicatesBadge({ n: t.duplicateCount, count: t.duplicateCount })}
                    </span>
                  )}
                  {t.wrongNameCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                      {m.library_wrongBadge({ n: t.wrongNameCount, count: t.wrongNameCount })}
                    </span>
                  )}
                  {t.ignored && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-dim">{m.library_ignoredBadge()}</span>}
                </div>
              </div>
            </div>
          </Link>
        );
      })}
    </div>
  ) : (
    <Panel className="overflow-hidden">
      <div
        className={cx(
          columns,
          "grid grid-cols-[minmax(0,1fr)] items-center gap-3 border-b border-row bg-panel-2/70 px-4 py-2 text-[11px] font-semibold tracking-wider text-muted uppercase sm:px-5",
        )}
      >
        <span>{m.library_colTitle()}</span>
        <span className="hidden sm:inline">{m.library_colKind()}</span>
        <span className="hidden text-right sm:inline">{m.library_colYear()}</span>
        <span className="hidden xl:inline">{m.library_colGenre()}</span>
        <span className="hidden sm:inline">{m.library_colProgress()}</span>
        {rated && <span className="hidden text-right xl:inline">{m.library_colRating()}</span>}
        <span className="hidden xl:inline">{m.library_colResolution()}</span>
        <span className="hidden text-right sm:inline">{m.library_colStatus()}</span>
        <span className="hidden sm:inline" aria-hidden="true" />
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {titles.map((t) => {
          const letter = letterOf(t.title, language);
          const isFirstOfLetter = firstIdByLetter.get(letter) === t.id;
          const pct =
            t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : 100;
          const complete = t.kind === "series" && t.totalEpisodes > 0 && t.missingCount === 0 && !t.ignored;
          return (
            <li key={t.id} id={isFirstOfLetter ? letterId(letter) : undefined} className="scroll-mt-4">
              <Link
                to="/library/$titleId"
                params={{ titleId: String(t.id) }}
                search={link}
                onClick={onOpen}
                className={cx(
                  columns,
                  "group grid grid-cols-[minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm text-ink no-underline transition hover:bg-hover sm:px-5",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  {t.poster ? (
                    <img src={t.poster} alt="" className="h-11 w-7.5 flex-shrink-0 rounded object-cover shadow-xs" loading="lazy" />
                  ) : (
                    <div
                      style={tileStyle(t.title)}
                      className="poster-tile flex h-11 w-7.5 flex-shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold"
                    >
                      {t.title.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium text-strong group-hover:text-accent">{t.title}</span>
                    <span className="text-xs text-muted sm:hidden">
                      {t.year ? `${t.year} · ` : ""}
                      {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_fileCount({ n: t.fileCount })}
                    </span>
                  </div>
                </div>

                <span className="hidden sm:inline">
                  <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted">
                    {t.kind === "series" ? m.library_kindSeriesOne() : m.library_kindMovieOne()}
                  </span>
                </span>

                <span className="hidden text-right font-mono text-xs text-muted sm:inline">{t.year ?? "—"}</span>

                <span className="hidden truncate text-xs text-muted xl:inline">{t.genres?.slice(0, 2).join(", ")}</span>

                <div className="hidden flex-col gap-1 sm:flex">
                  <span className="font-mono text-xs text-muted">
                    {t.kind === "series" ? `${t.haveEpisodes}/${t.totalEpisodes}` : m.library_fileCount({ n: t.fileCount })}
                  </span>
                  {t.kind === "series" && t.totalEpisodes > 0 && (
                    <div className="h-1 w-full overflow-hidden rounded-full bg-panel-2">
                      <div className={cx("h-full rounded-full", complete ? "bg-ok" : "bg-accent-fill")} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>

                {rated && (
                  <span className="hidden text-right font-mono text-xs font-semibold xl:inline">
                    {t.rating?.toLocaleString(localeOf(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                  </span>
                )}
                <span className="hidden truncate font-mono text-xs text-muted xl:inline">
                  {t.health.resolutions.map((r) => r.resolution).join(", ")}
                </span>

                <div className="flex flex-wrap items-center gap-1 pl-10.5 text-[11px] sm:justify-end sm:pl-0">
                  {conditionBadge(t, "flat")}
                  {!hasIssues(t) && !t.ignored && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-ok">✓ {m.library_statusOk()}</span>
                  )}
                  {t.missingCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                      {m.library_missingCount({ n: t.missingCount })}
                    </span>
                  )}
                  {t.duplicateCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-danger">
                      {m.library_duplicatesBadge({ n: t.duplicateCount, count: t.duplicateCount })}
                    </span>
                  )}
                  {t.wrongNameCount > 0 && (
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-medium text-accent">
                      {m.library_wrongBadge({ n: t.wrongNameCount, count: t.wrongNameCount })}
                    </span>
                  )}
                  {t.ignored && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-dim">{m.library_ignoredBadge()}</span>}
                </div>

                <span className="hidden text-right text-muted transition group-hover:translate-x-0.5 group-hover:text-strong sm:inline">
                  ›
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
});
