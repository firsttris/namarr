import { type ReactNode, useEffect, useRef, useState } from "react";
import { needsBetter, wantedAudio } from "~/components/FileCondition";
import { ChevronIcon } from "~/components/icons";
import { type FileActions, LibraryFiles, type TitleFile } from "~/components/LibraryFileCard";
import { Menu, type MenuEntry } from "~/components/Menu";
import { Button, buttonClass, cx, ErrorNote, Panel } from "~/components/ui";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { bestFirst, hasCopies, isBroken } from "~/lib/library-copies";
import { fileMatches, lacks, languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Detail = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>;
type Season = Detail["seasons"][number];
type Episode = Season["episodes"][number];
export type SeasonView = number | "issues";

const two = (n: number) => String(n).padStart(2, "0");
export const episodeCode = (ep: Pick<Episode, "season" | "episode">) => `S${two(ep.season)}E${two(ep.episode)}`;
const languagesOf = (f: TitleFile) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))];

/**
 * One season at a time, one line per episode; `issues` gathers the episodes of all seasons that need a look. What there is
 * to a file unfolds below its line.
 */
export function LibrarySeasons(props: {
  seasons: Season[];
  files: TitleFile[];
  title: string;
  view?: SeasonView;
  onView: (view: SeasonView) => void;
  actions: FileActions;
  canSearch: boolean;
  onSearchSeason: (season: Season) => void;
  onSearchEpisode: (episode: Episode) => void;
  onIgnoreSeason: (season: Season) => void;
  /** Unset without ffprobe. */
  onRemoveTracks?: (season: Season, fileIds: number[]) => void;
  onIgnoreEpisode: (episode: Episode) => void;
  ignoring: boolean;
  /** Further actions of a season, first in its menu. */
  seasonItems?: (season: number) => MenuEntry[];
  /** What runs for a season or was found about it, below its head. */
  below?: (season: number) => ReactNode;
  /** Which seasons stand on the page. */
  onShown?: (seasons: number[]) => void;
  /** Seasons whose files do not fit their episodes. */
  doubtful?: Detail["doubtful"];
  /** What went wrong with one of the rows. */
  error: unknown;
  /** What a search found, below the season or episode it was for. */
  resultsAt: (at: string) => ReactNode;
}) {
  const { seasons, actions } = props;
  const { language, filtered, tooShort } = actions;
  const { health } = filtered;
  const isWorse = (f: TitleFile) => needsBetter(f, wantedAudio(language, filtered), tooShort[f.id]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const { format } = filtered;
  const meets = (f: TitleFile) => Boolean(health && fileMatches(f, health, filtered.language ?? language, Boolean(tooShort[f.id])));
  // A chosen format asks for its files, not for what is wrong
  const bad = (f: TitleFile) => (format ? f.media?.videoCodec === format && (!health || meets(f)) : isWorse(f) || meets(f));
  // A wrong name is no reason of its own: often all of them have one, and one button at the top fixes them together
  const needsLook = (ep: Episode) => (!format && (ep.status === "missing" || hasCopies(ep.files))) || ep.files.some(bad);
  const issues = new Map(seasons.map((s) => [s.season, s.episodes.filter(needsLook)]));
  // What was ignored here stays in sight, so that it can be taken back
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const collected = (s: Season) => s.episodes.filter((ep) => needsLook(ep) || touched.has(episodeCode(ep)));
  // Specials, and what no list of episodes knows
  const listed = new Set(seasons.flatMap((s) => s.episodes.flatMap((ep) => ep.files.map((f) => f.id))));
  const others = props.files.filter((f) => !listed.has(f.id));
  const byEpisode = new Map<string, TitleFile[]>();
  for (const f of others) {
    const key = f.episode === null ? `file ${f.id}` : `${f.season}x${f.episode}`;
    byEpisode.set(key, [...(byEpisode.get(key) ?? []), f]);
  }
  const groups = [...byEpisode.values()];
  const badGroups = groups.filter((g) => (!format && hasCopies(g)) || g.some(bad));
  const count = badGroups.length + [...issues.values()].reduce((n, eps) => n + eps.length, 0);
  // When most of it needs a look (another language, just begun), a season says more than one long list
  const isAsked = Boolean(health || format) || filtered.filter === "incomplete" || filtered.filter === "duplicates";
  const isException = count > 0 && (isAsked || count * 2 <= seasons.reduce((n, s) => n + s.episodes.length, groups.length));
  // Chosen once: the page must not jump to a season when the last problem is solved
  const [start] = useState<SeasonView>(() =>
    isException ? "issues" : (seasons.find((s) => s.season > 0)?.season ?? seasons[0]?.season ?? "issues"),
  );
  const view = props.view === "issues" || seasons.some((s) => s.season === props.view) ? props.view! : start;
  const shown = seasons.filter((s) => (view === "issues" ? collected(s).length : s.season === view));
  const shownKey = shown.map((s) => s.season).join();
  const { onShown } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: told when the seasons on the page change
  useEffect(() => onShown?.(shownKey ? shownKey.split(",").map(Number) : []), [shownKey]);

  const section = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // On a phone the bar is one line: the chosen season may be out of sight in it
  useEffect(() => {
    const chosen = bar.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (chosen) bar.current!.scrollLeft = chosen.offsetLeft - bar.current!.clientWidth / 2;
  }, []);
  const show = (id: SeasonView) => {
    setTouched(new Set());
    props.onView(id);
    // From the middle of a long season to the start of the next one
    if (section.current && section.current.getBoundingClientRect().top < 0) section.current.scrollIntoView();
  };
  const toggle = (code: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  const counted = (n: number) => (format ? m.library_matchesLabel({ n }) : m.library_issuesLabel({ n }));
  const many = seasons.length > 4;
  const chip = (id: SeasonView, name: string, about: string, n: number, season?: Season) => (
    <button
      key={id}
      type="button"
      aria-pressed={view === id}
      onClick={() => show(id)}
      className={cx(
        "relative flex h-11.5 min-w-11.5 flex-shrink-0 cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-[10px] border px-4.5 text-sm whitespace-nowrap transition-colors",
        view === id
          ? "border-strong bg-panel font-semibold text-strong"
          : "border-line-2 bg-card font-medium text-muted hover:bg-hover hover:text-strong",
      )}
    >
      <span>
        {season && many && <span className="sr-only">{m.library_seasonWord()} </span>}
        {name}
        {about && <span className="sr-only"> ({about})</span>}
      </span>
      {n > 0 && (
        <span aria-hidden="true" className="rounded-full bg-panel-2 px-1.5 font-mono text-[11px] font-semibold text-accent">
          {n}
        </span>
      )}
      {season && !season.ignored && <Progress season={season} className="absolute inset-x-0 bottom-0 h-[3px]" />}
    </button>
  );

  return (
    <section ref={section} className="[&_button]:scroll-my-20 flex flex-col gap-3">
      <div className={cx("sticky top-0 z-20 -mx-1 flex flex-col gap-2 bg-bg px-1 py-2", !seasons.length && "hidden")}>
        <div
          ref={bar}
          role="group"
          aria-label={m.library_seasons()}
          className="relative flex items-center gap-1.5 overflow-x-auto p-0.5 sm:flex-wrap"
        >
          {chip("issues", format ? m.library_matches() : m.library_issues(), count ? counted(count) : "", count)}
          <span aria-hidden="true" className="mx-1 flex-shrink-0 text-xs text-muted">
            {many && m.library_seasons()}
          </span>
          {seasons.map((s) => {
            const n = issues.get(s.season)!.length;
            const about = [m.library_episodesProgress({ have: s.haveCount, total: s.totalAiredCount }), n && counted(n)];
            return chip(s.season, many ? String(s.season) : m.library_season({ n: s.season }), about.filter(Boolean).join(", "), n, s);
          })}
        </div>
        <ErrorNote error={props.error} />
      </div>
      {view === "issues" && count > 0 && (
        <p className="m-0 text-xs text-muted">
          {format
            ? m.library_matchesHint({ format: formatName(format) })
            : m.library_issuesHint({ language: languageName(wantedAudio(language, filtered), localeOf()) })}
        </p>
      )}
      {!shown.length && seasons.length > 0 && !badGroups.length && (
        <Panel className={cx("px-5 py-5 text-sm", format ? "text-muted" : "text-ok")}>
          {format ? m.library_matchesNone({ format: formatName(format) }) : m.library_issuesNone()}
        </Panel>
      )}
      {shown.map((s) => {
        const files = s.episodes.flatMap((ep) => ep.files);
        const items: MenuEntry[] = [
          ...(props.seasonItems?.(s.season) ?? []),
          props.onRemoveTracks &&
            files.some((f) => /\.mkv$/i.test(f.path)) && {
              label: m.remove_action(),
              onSelect: () => props.onRemoveTracks?.(s, [...new Set(files.map((f) => f.id))]),
            },
          "line",
          view !== "issues" && {
            label: s.ignored ? m.library_unignoreSeason() : m.library_ignoreSeason(),
            disabled: props.ignoring,
            onSelect: () => props.onIgnoreSeason(s),
          },
        ];
        return (
          <section key={s.season} className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3">
              <h2 className="m-0 text-[19px] font-semibold text-strong">{m.library_season({ n: s.season })}</h2>
              <span className="text-sm text-muted">{m.library_episodesProgress({ have: s.haveCount, total: s.totalAiredCount })}</span>
              {view !== "issues" && differing(s) > 0 && (
                <span className="text-sm text-muted">{m.library_namesDiffer({ n: differing(s) })}</span>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
                {props.canSearch && s.missingCount > 0 && !s.ignored && (
                  <Button size="sm" aria-label={`${m.quasarr_searchSeason()}: ${s.season}`} onClick={() => props.onSearchSeason(s)}>
                    {m.quasarr_searchSeason()}
                  </Button>
                )}
                {items.some((x) => x && x !== "line") && (
                  <Menu
                    label={m.nav_more()}
                    ariaLabel={`${m.nav_more()}: ${m.library_season({ n: s.season })}`}
                    className={buttonClass({ size: "sm" })}
                    items={items}
                  />
                )}
              </div>
            </div>
            <Doubt hint={props.doubtful?.find((d) => d.season === s.season)} />
            <div className="flex flex-col gap-3 pb-3 empty:hidden">
              {props.below?.(s.season)}
              {props.resultsAt(`S${s.season}`)}
            </div>
            <ul className="m-0 flex list-none flex-col divide-y divide-line border-0 border-y border-solid border-line p-0">
              {(view === "issues" ? collected(s) : s.episodes).map((ep) => {
                const code = episodeCode(ep);
                const better = ep.files.length > 0 && ep.files.every(isWorse);
                const sorted = ep.files.length ? bestFirst(ep.files, wantedAudio(language, filtered), tooShort, actions.long).files : [];
                // With `format`, the file of that format is shown and says which one it has
                const file = sorted.find((f) => !format || bad(f)) ?? ep.files[0];
                return (
                  // A season of hundreds: what is out of sight is not laid out or painted
                  <li key={code} className="flex flex-col [contain-intrinsic-size:auto_125px] [content-visibility:auto]">
                    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_2.75rem] items-center gap-x-3 gap-y-1 px-0.5 py-3 sm:grid-cols-[11rem_minmax(0,1fr)_auto_2.75rem] sm:gap-x-5">
                      <Still
                        ep={ep}
                        play={
                          sorted[0] &&
                          (() => {
                            const f = sorted[0]!;
                            const label = `${props.title} ${code}${ep.title ? ` – ${ep.title}` : ""}`;
                            actions.play({ id: f.id, label, path: f.path, quality: f.quality, size: f.size });
                          })
                        }
                      />
                      <div className="flex min-w-0 flex-col" title={ep.title ?? undefined}>
                        <span className="flex flex-col text-[15px] font-medium sm:flex-row sm:flex-wrap sm:gap-x-2.5 sm:text-base">
                          <span className="font-normal text-muted">{m.library_episodeNumber({ n: ep.episode })}</span>
                          <span className={cx("min-w-0 [overflow-wrap:anywhere]", file ? "text-strong" : "text-muted")}>
                            {ep.title ?? "—"}
                          </span>
                        </span>
                        <span className="mt-0.5 text-[13px] text-muted">
                          {file ? <FileFacts file={file} format={Boolean(format)} /> : aired(ep)}
                        </span>
                      </div>
                      <div className="col-span-2 col-start-2 row-start-2 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 empty:hidden sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:justify-end">
                        {ep.files.length ? <Badges ep={ep} actions={actions} /> : <Status ep={ep} />}
                        {ep.status !== "have" && (
                          <span className="flex gap-2">
                            {props.canSearch && ep.status === "missing" && (
                              <Button size="sm" aria-label={`${m.quasarr_search()}: ${code}`} onClick={() => props.onSearchEpisode(ep)}>
                                {m.quasarr_search()}
                              </Button>
                            )}
                            {/* Not `disabled` meanwhile, that would drop the focus */}
                            <Button
                              size="sm"
                              aria-disabled={props.ignoring}
                              aria-label={`${ep.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}: ${code}`}
                              onClick={() => {
                                if (props.ignoring) return;
                                setTouched((prev) => new Set(prev).add(code));
                                props.onIgnoreEpisode(ep);
                              }}
                            >
                              {ep.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}
                            </Button>
                          </span>
                        )}
                      </div>
                      {ep.files.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={open.has(code)}
                          aria-label={m.library_episodeFile({ code, title: ep.title ?? "" }).trim()}
                          onClick={() => toggle(code)}
                          className="col-start-3 row-start-1 flex size-11 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-strong sm:col-start-4"
                        >
                          <ChevronIcon direction={open.has(code) ? "up" : "down"} />
                        </button>
                      )}
                    </div>
                    {open.has(code) && (
                      <div className="pt-0.5 pb-5 sm:pl-49">
                        <LibraryFiles
                          files={ep.files}
                          label={`${props.title} ${code}${ep.title ? ` – ${ep.title}` : ""}`}
                          actions={actions}
                        >
                          {props.canSearch && better && (
                            <Button
                              size="sm"
                              variant="accent"
                              aria-label={`${m.library_betterVersion()}: ${code}`}
                              onClick={() => props.onSearchEpisode(ep)}
                            >
                              {m.library_betterVersion()}
                            </Button>
                          )}
                        </LibraryFiles>
                      </div>
                    )}
                    {props.resultsAt(code)}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {others.length > 0 && (
        <Panel>
          <details open={badGroups.length > 0 || !seasons.length || others.some((f) => f.season === props.view)}>
            <summary className="cursor-pointer px-4 py-3 text-base font-semibold text-strong sm:px-5">
              {m.library_otherFiles({ n: others.length })}
            </summary>
            <ul className="m-0 flex list-none flex-col divide-y divide-row border-0 border-t border-solid border-row p-0">
              {groups.map((g) => (
                <li key={g[0]!.id} className="px-4 py-3 sm:px-5">
                  <LibraryFiles files={g} label={props.title} actions={actions} />
                </li>
              ))}
            </ul>
          </details>
        </Panel>
      )}
    </section>
  );
}

/** The button next to it, "Check the content", is where to find out. */
function Doubt({ hint }: { hint?: Detail["doubtful"][number] }) {
  if (!hint) return null;
  return (
    <div role="note" className="border-b border-row px-4 py-2.5 text-[13px] text-accent-soft sm:px-5">
      {hint.long > 0 && <p className="m-0">{m.library_doubtLong({ n: hint.long, times: hint.times })}</p>}
      {hint.parts > 0 && <p className="m-0">{m.library_doubtParts({ n: hint.parts })}</p>}
    </div>
  );
}

const differing = (s: Season) => s.episodes.filter((ep) => ep.files.some((f) => f.wrongTarget)).length;

/** How much of a season is there; the numbers are next to it or in the label. */
function Progress({ season, className }: { season: Season; className: string }) {
  const share = season.totalAiredCount ? Math.min(100, (season.haveCount / season.totalAiredCount) * 100) : 100;
  return (
    <span aria-hidden="true" className={cx("block bg-line-2", className)}>
      <span className={cx("block h-full", season.missingCount ? "bg-accent-fill" : "bg-ok")} style={{ width: `${share}%` }} />
    </span>
  );
}

/** The picture of an episode, a neutral tile where there is none; of one that is there, a click plays it. */
function Still({ ep, play }: { ep: Episode; play?: () => void }) {
  const frame = "relative block aspect-video w-full overflow-hidden rounded-[9px] border-0 bg-panel-2 p-0";
  const picture = ep.still && (
    <img
      src={ep.still}
      alt=""
      loading="lazy"
      className={cx("absolute inset-0 h-full w-full object-cover", !play && "brightness-50 grayscale")}
    />
  );
  if (!play) return <div className={frame}>{picture}</div>;
  return (
    <button
      type="button"
      aria-label={m.library_playEpisode({ title: ep.title ?? episodeCode(ep) })}
      onClick={play}
      className={cx(frame, "group cursor-pointer")}
    >
      {picture}
      <span
        aria-hidden="true"
        className="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-bg/80 pl-0.5 text-[13px] text-strong group-hover:bg-bg"
      >
        ▶
      </span>
    </button>
  );
}

const date = (day: string) => new Intl.DateTimeFormat(localeOf(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(day));

/** In place of the facts of a file: when an episode without one aired, or will. */
const aired = (ep: Episode) =>
  !ep.airDate
    ? ""
    : ep.status === "upcoming"
      ? m.library_airsOn({ date: date(ep.airDate) })
      : m.library_airedOn({ date: date(ep.airDate) });

/** Why an episode without a file has none. */
function Status({ ep }: { ep: Episode }) {
  return (
    <span className={cx("text-[13px] font-medium", ep.status === "missing" ? "text-accent" : "text-muted")}>
      {ep.status === "missing"
        ? m.library_statusMissing()
        : ep.status === "upcoming"
          ? m.library_statusUpcoming()
          : m.library_statusIgnored()}
    </span>
  );
}

/** Only what is wrong: an episode without a note is fine. */
function Badges({ ep, actions }: { ep: Episode; actions: FileActions }) {
  const { filtered } = actions;
  const { health } = filtered;
  const language = wantedAudio(actions.language, filtered);
  const matches = ep.files.some((f) => health && fileMatches(f, health, filtered.language ?? actions.language, false));
  const damaged = ep.files.some((f) => f.media?.problem || actions.tooShort[f.id] || isBroken(f));
  const noAudio = ep.files.every((f) => f.media && f.media.audio.length > 0 && lacks(languagesOf(f), language));
  const badge = "text-[13px] font-medium";
  return (
    <>
      {ep.files.some((f) => f.wrongTarget) && <span className={cx(badge, "text-accent")}>{m.library_filterWrong()}</span>}
      {damaged && <span className={cx(badge, "text-danger")}>{m.library_damagedOne()}</span>}
      {noAudio && (
        <span className={cx(badge, "text-accent")}>{m.library_healthAudio({ language: languageName(language, localeOf()) })}</span>
      )}
      {health === "subtitles" && matches && (
        <span className={cx(badge, "text-accent")}>
          {m.library_healthSubtitles({ language: languageName(filtered.language ?? actions.language, localeOf()) })}
        </span>
      )}
      {health === "untagged" && matches && <span className={cx(badge, "text-accent")}>{m.library_healthUntagged()}</span>}
      {hasCopies(ep.files) && <span className={cx(badge, "text-danger")}>{m.library_fileCount({ n: ep.files.length })}</span>}
    </>
  );
}

/** One line: quality, languages, size. With `format`, which one it is in. */
function FileFacts({ file, format }: { file: TitleFile; format: boolean }) {
  const locale = localeOf();
  const languages = languagesOf(file).flatMap((l) => (l && l !== "und" ? [languageName(l, locale)] : []));
  return [
    format && file.media?.videoCodec && formatName(file.media.videoCodec),
    file.media?.resolution ?? file.quality,
    new Intl.ListFormat(locale, { type: "conjunction" }).format(languages),
    formatBytes(file.size, locale),
  ]
    .filter(Boolean)
    .join(", ");
}
