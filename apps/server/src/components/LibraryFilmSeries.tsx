import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { QuasarrResults } from "~/components/QuasarrResults";
import { Button, cx, ErrorNote, Panel, StatusNote, tileStyle } from "~/components/ui";
import { type getLibraryOverview, searchFilmFn, setFilmSeriesIgnoredFn } from "~/functions/collection.functions";
import * as m from "~/paraglide/messages";

type Series = Awaited<ReturnType<typeof getLibraryOverview>>["filmSeries"][number];
type Film = Series["films"][number];

/** Series of films with a gap first; the complete and the ignored ones are folded away. */
export function LibraryFilmSeries({ series, canSearch }: { series: Series[]; canSearch: boolean }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<Film | null>(null);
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
  if (!series.length) return <Panel className="px-5 py-5 text-sm text-muted">{m.library_filmSeriesEmpty()}</Panel>;

  const gaps = series.filter((s) => !s.ignored && s.missing > 0);
  const complete = series.filter((s) => !s.ignored && !s.missing);
  const ignored = series.filter((s) => s.ignored);
  const list = (some: Series[]) => (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {some.map((s) => (
        <li key={s.id}>
          <Panel className="flex flex-col gap-3 px-4 py-4 sm:px-5">
            <div className="flex items-start gap-3">
              <div className="flex min-w-0 flex-grow flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="m-0 text-base font-semibold">{s.name}</h2>
                <span className="font-mono text-xs text-muted">
                  {m.library_filmSeriesProgress({ have: s.films.length - s.missing, total: s.films.length })}
                </span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={ignore.isPending}
                aria-label={s.ignored ? m.library_filmSeriesUnignore({ name: s.name }) : m.library_filmSeriesIgnore({ name: s.name })}
                onClick={() => ignore.mutate({ id: s.id, name: s.name, ignored: !s.ignored })}
              >
                {s.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}
              </Button>
            </div>
            <ol className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
              {s.films.map((film) => (
                <li key={film.id} className="flex min-w-0 flex-col gap-1.5">
                  {film.titleId ? (
                    <Link
                      to="/library/$titleId"
                      params={{ titleId: String(film.titleId) }}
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
                        <Button
                          size="sm"
                          aria-label={m.library_filmSearch({ title: film.title })}
                          onClick={() => {
                            setTarget(film);
                            search.mutate(film);
                          }}
                        >
                          {m.quasarr_search()}
                        </Button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ol>
          </Panel>
          {target && s.films.some((f) => f.id === target.id) && (
            <div className="mt-3">
              <QuasarrResults key={target.id} label={target.title} search={search} category="movies" onClose={() => setTarget(null)} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-[13px] text-muted">{m.library_filmSeriesHint()}</p>
      <ErrorNote error={ignore.error} />
      {done && (
        <StatusNote ref={note}>
          {done.ignored ? m.library_filmSeriesNowIgnored({ name: done.name }) : m.library_filmSeriesNowWatched({ name: done.name })}
        </StatusNote>
      )}
      {gaps.length ? (
        list(gaps)
      ) : (
        <Panel className="px-5 py-5 text-sm text-ok">
          {ignored.length ? m.library_filmSeriesNoGaps() : m.library_filmSeriesAllComplete()}
        </Panel>
      )}
      {complete.length > 0 && <Folded title={m.library_filmSeriesComplete({ n: complete.length })}>{list(complete)}</Folded>}
      {ignored.length > 0 && <Folded title={m.library_filmSeriesIgnored({ n: ignored.length })}>{list(ignored)}</Folded>}
    </div>
  );
}

function Folded({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details>
      <summary className="cursor-pointer py-2 text-sm pointer-coarse:py-3 font-semibold">{title}</summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

function Poster({ film, missing }: { film: Film; missing?: boolean }) {
  const shape = cx("aspect-[2/3] w-full rounded-lg border border-line-2", missing && "opacity-60 grayscale");
  return film.poster ? (
    <img src={film.poster} alt="" loading="lazy" className={cx(shape, "object-cover")} />
  ) : (
    <div
      aria-hidden="true"
      style={tileStyle(film.title)}
      className={cx(shape, "poster-tile flex items-center justify-center font-mono text-xl font-bold")}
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
