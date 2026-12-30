import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ViewMode } from "~/components/LibraryBar";
import { letterId } from "~/components/LibraryLetters";
import { QuasarrResults } from "~/components/QuasarrResults";
import { Button, cx, ErrorNote, Panel, StatusNote, tileStyle } from "~/components/ui";
import { type getLibraryOverview, searchFilmFn, setFilmSeriesIgnoredFn } from "~/functions/collection.functions";
import type { Filtered } from "~/lib/library-health";
import { type CollectionState, letterOf } from "~/lib/library-list";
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
  const head = (s: Series) => (
    <>
      <h2 className="m-0 text-base font-semibold">{s.name}</h2>
      <span className="font-mono text-xs text-muted">
        {m.library_filmSeriesProgress({ have: s.films.length - s.missing, total: s.films.length })}
      </span>
    </>
  );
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
      ) : view === "poster" ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {series.map((s) => (
            <li key={s.id} id={anchor(s)} className="scroll-mt-4">
              <Panel className="flex flex-col gap-3 px-4 py-4 sm:px-5">
                <div className="flex items-start gap-3">
                  <div className="flex min-w-0 flex-grow flex-wrap items-center gap-x-3 gap-y-1">{head(s)}</div>
                  {ignoreButton(s)}
                </div>
                <ol className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
                  {s.films.map((film) => (
                    <li key={film.id} className="flex min-w-0 flex-col gap-1.5">
                      {film.titleId ? (
                        <Link
                          to="/library/$titleId"
                          params={{ titleId: String(film.titleId) }}
                          search={link}
                          onClick={onOpen}
                          className="flex flex-col gap-1.5 text-ink no-underline hover:text-accent"
                        >
                          <Poster film={film} />
                          <Caption film={film} />
                          <span className="text-[11px] text-ok">✓ {m.library_filmOwned()}</span>
                        </Link>
                      ) : (
                        <>
                          <Poster film={film} missing />
                          <Caption film={film} />
                          <span className="text-[11px] font-medium text-accent">{m.library_statusMissing()}</span>
                          {canSearch && !s.ignored && (
                            <Button size="sm" aria-label={m.library_filmSearch({ title: film.title })} onClick={() => find(s, film)}>
                              {m.quasarr_search()}
                            </Button>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ol>
              </Panel>
              {target?.series === s.id && <div className="mt-3">{results(s)}</div>}
            </li>
          ))}
        </ul>
      ) : view === "compact" ? (
        // Dense: what follows the results fills the place next to their series
        <ul className="m-0 grid list-none grid-flow-row-dense gap-3 p-0 lg:grid-cols-2">
          {series.flatMap((s) => [
            <li key={s.id} id={anchor(s)} className="scroll-mt-4">
              <Panel className="flex h-full flex-col gap-2 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex min-w-0 flex-grow flex-wrap items-center gap-x-3 gap-y-1">{head(s)}</div>
                  {ignoreButton(s)}
                </div>
                <ol className="m-0 flex list-none flex-wrap gap-2 p-0">
                  {s.films.map((film) => {
                    const small = (
                      <>
                        <Poster film={film} missing={!film.titleId} small />
                        <span className={cx("mt-1 block text-center font-mono text-[11px]", film.titleId ? "text-muted" : "text-accent")}>
                          {film.year}
                        </span>
                      </>
                    );
                    return (
                      <li key={film.id} className="w-14" title={film.title}>
                        {film.titleId ? (
                          <Link
                            to="/library/$titleId"
                            params={{ titleId: String(film.titleId) }}
                            search={link}
                            onClick={onOpen}
                            aria-label={film.title}
                            className="block no-underline"
                          >
                            {small}
                          </Link>
                        ) : (
                          small
                        )}
                      </li>
                    );
                  })}
                </ol>
                {missing(s)}
              </Panel>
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

export function Poster({ film, missing, small }: { film: Pick<Film, "title" | "poster">; missing?: boolean; small?: boolean }) {
  const shape = cx("aspect-[2/3] w-full rounded-lg border border-line-2", missing && "opacity-60 grayscale");
  return film.poster ? (
    <img src={film.poster} alt="" loading="lazy" className={cx(shape, "object-cover")} />
  ) : (
    <div
      aria-hidden="true"
      style={tileStyle(film.title)}
      className={cx(shape, "poster-tile flex items-center justify-center font-mono font-bold", small ? "text-sm" : "text-xl")}
    >
      {film.title.slice(0, 2).toUpperCase()}
    </div>
  );
}

function Caption({ film }: { film: Film }) {
  return (
    <span className="text-[13px] leading-snug font-medium">
      {film.title} {film.year && <span className="font-mono text-xs font-normal text-muted">{film.year}</span>}
    </span>
  );
}
