/** The series of films a film belongs to: its parts, the one at hand marked, the missing ones to look for. */
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Poster } from "~/components/LibraryFilmSeries";
import { QuasarrResults } from "~/components/QuasarrResults";
import { Button, cx } from "~/components/ui";
import { type getTitleDetailFn, searchFilmFn } from "~/functions/collection.functions";
import type { Filtered } from "~/lib/library-health";
import * as m from "~/paraglide/messages";

type Series = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["collection"]>;
type Film = Series["films"][number];

export function FilmCollection({
  series,
  titleId,
  canSearch,
  link,
}: {
  series: Series;
  titleId: number;
  canSearch: boolean;
  link: Filtered;
}) {
  const [target, setTarget] = useState<Film>();
  const search = useMutation({ mutationFn: (film: Film) => searchFilmFn({ data: { filmId: film.id } }) });
  const name = (film: Film) => (
    <span className="flex flex-col pt-2 leading-snug">
      <span className="text-sm font-medium text-strong [overflow-wrap:anywhere]">{film.title}</span>
      <span className="text-sm text-muted">
        {[film.year, !film.titleId && m.library_statusMissing().toLowerCase()].filter(Boolean).join(", ")}
      </span>
    </span>
  );
  return (
    <section className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
        <h2 className="m-0 text-[19px] font-semibold text-strong">{series.name}</h2>
        <span className="text-sm text-muted">
          {m.library_filmSeriesProgress({ have: series.films.length - series.missing, total: series.films.length })}
        </span>
      </div>
      <ol className="m-0 grid list-none grid-cols-3 gap-3 p-0 sm:grid-cols-[repeat(auto-fill,150px)] sm:gap-5">
        {series.films.map((film) => {
          const here = film.titleId === titleId;
          return (
            <li key={film.id} className="flex min-w-0 flex-col">
              {here ? (
                <div aria-current="true">
                  <div className="rounded-lg outline-2 outline-offset-[3px] outline-accent">
                    <Poster film={film} />
                  </div>
                  {name(film)}
                  <span className="sr-only">{m.library_collectionCurrent()}</span>
                </div>
              ) : film.titleId ? (
                <Link to="/library/$titleId" params={{ titleId: String(film.titleId) }} search={link} className="block no-underline">
                  <Poster film={film} />
                  {name(film)}
                </Link>
              ) : (
                <>
                  <Poster film={film} missing />
                  {name(film)}
                  {canSearch && (
                    <Button
                      size="sm"
                      className={cx("mt-2 w-full")}
                      aria-label={m.library_filmSearch({ title: film.title })}
                      onClick={() => {
                        if (search.isPending && target?.id === film.id) return;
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
          );
        })}
      </ol>
      {target && (
        <QuasarrResults key={target.id} label={target.title} search={search} category="movies" onClose={() => setTarget(undefined)} />
      )}
    </section>
  );
}
