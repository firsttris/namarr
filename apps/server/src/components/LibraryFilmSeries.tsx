import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ViewMode } from "~/components/LibraryBar";
import { LibraryGlow } from "~/components/LibraryGlow";
import { letterId } from "~/components/LibraryLetters";
import { Wide } from "~/components/LibraryParts";
import { QuasarrResults } from "~/components/QuasarrResults";
import { Button, cx, ErrorNote, Panel, StatusNote, tileStyle } from "~/components/ui";
import { type getLibraryOverview, searchFilmFn, setFilmSeriesIgnoredFn } from "~/functions/collection.functions";
import { useOnScreen, useTitleCard } from "~/lib/library-cards";
import type { Filtered } from "~/lib/library-health";
import { type HoverStore, useHover, useHoverStore } from "~/lib/library-hover";
import { type CollectionState, letterOf } from "~/lib/library-list";
import { pictureSize } from "~/lib/library-pictures";
import * as m from "~/paraglide/messages";

type Series = Awaited<ReturnType<typeof getLibraryOverview>>["filmSeries"][number];
type Film = Series["films"][number];

const linkButton =
  "cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] font-medium text-accent hover:underline min-h-8 pointer-coarse:min-h-11";

/** The series of films of one state, in the three views of the overview. */
export function LibraryFilmSeries({
  series,
  total,
  ignored: ignoredTotal,
  state,
  filtered,
  view,
  canSearch,
  firstByLetter,
  language,
  link,
  onOpen,
}: {
  series: Series[];
  /** Of all states, before any filter. */
  total: number;
  ignored: number;
  state: CollectionState;
  filtered: boolean;
  view: ViewMode;
  canSearch: boolean;
  firstByLetter: Map<string, string>;
  language: string;
  link: Filtered;
  onOpen: () => void;
}) {
  const qc = useQueryClient();
  const hover = useHoverStore();
  const [target, setTarget] = useState<{ series: string; film: Film }>();
  const search = useMutation({ mutationFn: (film: Film) => searchFilmFn({ data: { filmId: film.id } }) });
  const ignore = useMutation({
    mutationFn: ({ id, ignored }: { id: string; name: string; ignored: boolean }) => setFilmSeriesIgnoredFn({ data: { id, ignored } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["library", "overview"] }),
  });
  // The button that was pressed moves away with its series
  const note = useRef<HTMLDivElement>(null);
  const done = ignore.isSuccess ? ignore.variables : undefined;
  useEffect(() => {
    if (done) note.current?.focus();
  }, [done]);
  if (!total) return <Panel className="px-5 py-5 text-sm text-muted">{m.library_filmSeriesEmpty()}</Panel>;

  const find = (s: Series, film: Film) => {
    setTarget({ series: s.id, film });
    search.mutate(film);
  };
  const anchor = (s: Series) => {
    const letter = letterOf(s.name, language);
    return firstByLetter.get(letter) === s.id ? letterId(letter) : undefined;
  };
  /** A box of posters, large in the view of posters, small in that of cards. */
  const box = (s: Series, small: boolean) => {
    return (
      <Box s={s}>
        <div className="flex items-center gap-2.5">
          <h2 className="m-0 min-w-0 flex-1 truncate text-xl font-semibold tracking-tight text-strong" title={s.name}>
            {s.name}
          </h2>
          {ignoreButton(s)}
        </div>
        <div className="mt-0.5 mb-3 flex flex-wrap items-center gap-1 text-[13px] text-ink">
          {s.films.map((film) => (
            <span key={film.id} aria-hidden="true" className={cx("h-[5px] w-[22px] rounded-full", film.titleId ? "bg-ok" : "bg-line-3")} />
          ))}
          <span className="ml-1.5">{m.library_filmSeriesProgress({ have: owned(s), total: s.films.length })}</span>
        </div>
        <ol
          // As many side by side as the box has room for; they shrink to fit, and further films go on below
          style={
            {
              "--few": Math.min(s.films.length, 4),
              "--some": Math.min(s.films.length, 6),
              "--many": Math.min(s.films.length, 8),
              "--poster": small ? "4.875rem" : "8.25rem",
            } as React.CSSProperties
          }
          className="m-0 grid list-none grid-cols-[repeat(var(--few),minmax(0,var(--poster)))] gap-2.5 p-0 @min-[27rem]:grid-cols-[repeat(var(--some),minmax(0,var(--poster)))] @min-[36rem]:grid-cols-[repeat(var(--many),minmax(0,var(--poster)))]"
        >
          {s.films.map((film) => {
            const name = film.year ? `${film.title} (${film.year})` : film.title;
            const year = <span className="mt-1.5 block text-center text-[13px] text-ink">{film.year}</span>;
            const searchable = !film.titleId && canSearch && !s.ignored;
            const search = searchable && (
              <button
                type="button"
                aria-label={m.library_filmSearch({ title: film.title })}
                onClick={() => find(s, film)}
                className={cx(
                  "min-h-8 w-full cursor-pointer overflow-hidden rounded-lg border-0 p-0 text-xs [text-shadow:none] font-semibold whitespace-nowrap pointer-coarse:min-h-11",
                  "bg-strong text-bg hover:bg-accent-fill hover:text-accent-ink",
                  small ? "mt-1.5 block" : "absolute inset-x-1 bottom-9 w-auto @min-[36rem]:text-[13px]",
                )}
              >
                {m.quasarr_search()}
              </button>
            );
            return (
              <li key={film.id} className="relative min-w-0" title={name}>
                {film.titleId ? (
                  <Link
                    to="/library/$titleId"
                    params={{ titleId: String(film.titleId) }}
                    search={link}
                    onClick={onOpen}
                    aria-label={name}
                    className="block rounded-lg text-ink no-underline"
                  >
                    <Poster film={film} small={small} />
                    {year}
                  </Link>
                ) : (
                  <>
                    <Poster film={film} missing small={small} />
                    <span className="sr-only">{`${film.title}: ${m.library_statusMissing()}`}</span>
                    {year}
                    {search}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </Box>
    );
  };
  const ignoreButton = (s: Series) => (
    <Button
      size="sm"
      variant="ghost"
      disabled={ignore.isPending}
      aria-label={s.ignored ? m.library_filmSeriesUnignore({ name: s.name }) : m.library_filmSeriesIgnore({ name: s.name })}
      onClick={() => ignore.mutate({ id: s.id, name: s.name, ignored: !s.ignored })}
    >
      {s.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}
    </Button>
  );
  /** The missing films by name; without a place to search only the names. */
  const missing = (s: Series) => {
    const gone = s.films.filter((f) => !f.titleId);
    if (!gone.length) return <span className="text-[13px] text-ok">{m.library_collectionComplete()}</span>;
    const searchable = canSearch && !s.ignored;
    return (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
        {searchable ? m.library_filmsSearch() : m.library_filmsMissing()}
        {gone.map((film) => {
          const name = film.year ? `${film.title} (${film.year})` : film.title;
          return searchable ? (
            <button
              key={film.id}
              type="button"
              aria-label={m.library_filmSearch({ title: name })}
              onClick={() => find(s, film)}
              className={linkButton}
            >
              {name}
            </button>
          ) : (
            <span key={film.id} className="text-ink">
              {name}
            </span>
          );
        })}
      </span>
    );
  };
  const results = (s: Series) =>
    target?.series === s.id && (
      <QuasarrResults
        key={target.film.id}
        label={target.film.title}
        search={search}
        category="movies"
        onClose={() => setTarget(undefined)}
      />
    );

  const owned = (s: Series) => s.films.length - s.missing;
  return (
    <div className="flex flex-col gap-4">
      <Glow series={series} store={hover} />
      <p className="m-0 text-[13px] text-muted">{m.library_filmSeriesHint()}</p>
      <ErrorNote error={ignore.error} />
      {done && (
        <StatusNote ref={note}>
          {done.ignored ? m.library_filmSeriesNowIgnored({ name: done.name }) : m.library_filmSeriesNowWatched({ name: done.name })}
        </StatusNote>
      )}
      {series.length === 0 ? (
        state === "incomplete" && !filtered ? (
          <Panel className="px-5 py-5 text-sm text-ok">
            {ignoredTotal ? m.library_filmSeriesNoGaps() : m.library_filmSeriesAllComplete()}
          </Panel>
        ) : (
          <Panel className="px-5 py-6 text-center text-sm text-muted">{m.library_noMatches()}</Panel>
        )
      ) : view !== "list" ? (
        // Dense: what follows the results fills the place next to their series
        <ul {...hover.handlers(false)} className="m-0 grid list-none grid-flow-row-dense grid-cols-1 gap-4 p-0 lg:grid-cols-2">
          {series.flatMap((s) => [
            <li key={s.id} id={anchor(s)} data-card={s.id} className="min-w-0 scroll-mt-4">
              {box(s, view === "compact")}
            </li>,
            target?.series === s.id && (
              <li key={`${s.id} results`} className="lg:col-span-2">
                {results(s)}
              </li>
            ),
          ])}
        </ul>
      ) : (
        <Panel className="overflow-hidden">
          <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
            {series.map((s) => (
              <li key={s.id} id={anchor(s)} className="scroll-mt-4 px-4 py-2.5 sm:px-5">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 lg:grid-cols-[minmax(0,1.4fr)_8rem_7rem_minmax(0,2.2fr)_6rem]">
                  <h2 className="m-0 text-sm font-medium text-strong">{s.name}</h2>
                  <span className="font-mono text-xs text-muted">
                    {m.library_filmSeriesProgress({ have: owned(s), total: s.films.length })}
                  </span>
                  <span aria-hidden="true" className="col-span-2 h-1.5 overflow-hidden rounded-full bg-line-2 lg:col-span-1">
                    <span
                      className={cx("block h-full rounded-full", s.missing ? "bg-accent-fill" : "bg-ok")}
                      style={{ width: `${(owned(s) / s.films.length) * 100}%` }}
                    />
                  </span>
                  {missing(s)}
                  <span className="justify-self-end">{ignoreButton(s)}</span>
                </div>
                {target?.series === s.id && <div className="mt-3">{results(s)}</div>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

/** The film a series of films takes its picture from: the first the library has. */
const pictured = (s: Series | undefined) => s?.films.find((f) => f.titleId);

/** The wide picture at the right, running out to the left. */
function Box({ s, children }: { s: Series; children: React.ReactNode }) {
  const [ref, seen] = useOnScreen();
  const film = pictured(s);
  const card = useTitleCard(film?.titleId, seen);
  return (
    <section ref={ref} className="relative h-full overflow-hidden rounded-2xl border border-line-2 bg-panel">
      <div className="absolute inset-y-0 right-0 left-[22%] [mask-image:linear-gradient(90deg,transparent,#000_75%)]">
        {(card || (seen && !film)) && (
          <Wide src={pictureSize(card?.backdrop, "w780")} fallback={pictureSize(film?.poster ?? s.poster, "w342")} title={s.name} />
        )}
      </div>
      <div className="absolute inset-0 bg-linear-to-b from-panel/40 via-panel/20 to-panel/60" />
      <div className="@container relative px-5 pt-4 pb-3.5 [text-shadow:0_1px_8px_var(--color-panel)]">{children}</div>
    </section>
  );
}

function Glow({ series, store }: { series: Series[]; store: HoverStore }) {
  const over = useHover(store, (h) => h.over);
  const shown = series.find((s) => s.id === over) ?? series[0];
  const film = pictured(shown);
  const card = useTitleCard(film?.titleId);
  const poster = pictureSize(film?.poster ?? shown?.poster, "w185");
  return <LibraryGlow src={film && !card ? undefined : (pictureSize(card?.backdrop, "w300") ?? poster)} />;
}

export function Poster({ film, missing, small }: { film: Pick<Film, "title" | "poster">; missing?: boolean; small?: boolean }) {
  const shape = cx("aspect-[2/3] w-full rounded-lg shadow-[0_6px_16px_var(--color-shadow)]", missing && "brightness-60 grayscale");
  return film.poster ? (
    <img
      src={pictureSize(film.poster, small ? "w185" : "w342")}
      alt=""
      width={342}
      height={513}
      loading="lazy"
      decoding="async"
      className={cx(shape, "object-cover")}
    />
  ) : (
    <div
      aria-hidden="true"
      style={tileStyle(film.title)}
      className={cx(shape, "poster-tile flex overflow-hidden p-1.5 font-semibold break-words", small ? "text-xs" : "text-base")}
    >
      {film.title}
    </div>
  );
}
