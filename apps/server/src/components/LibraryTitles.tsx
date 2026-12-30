/** The films and series of the overview in its three views: posters, cards, list. */
import { Link } from "@tanstack/react-router";
import { memo, useEffect, useMemo } from "react";
import type { ViewMode } from "~/components/LibraryBar";
import { Chunks } from "~/components/LibraryChunks";
import { letterId } from "~/components/LibraryLetters";
import { ListTable, listSplit, PREVIEW_FROM, rowClass, rowsClass } from "~/components/LibraryList";
import {
  BigRating,
  CARDS,
  Dot,
  FileFacts,
  Flags,
  HINT_TONE,
  type Hint,
  Picture,
  ProgressBar,
  ROWS,
  resolutionsOf,
  Star,
  type TitleFiltered,
  titleHints,
  WALL,
  Wide,
} from "~/components/LibraryParts";
import { TitleGlow, TitlePopup, TitlePreview } from "~/components/LibraryTitleCard";
import { cx } from "~/components/ui";
import type { getLibraryOverview } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { useMedia, useOnScreen, useTitleCard } from "~/lib/library-cards";
import type { Filtered } from "~/lib/library-health";
import { useHoverStore } from "~/lib/library-hover";
import { letterOf, type TitleSort } from "~/lib/library-list";
import { pictureSize } from "~/lib/library-pictures";
import * as m from "~/paraglide/messages";

export type OverviewTitle = Awaited<ReturnType<typeof getLibraryOverview>>["titles"][number];

type Shared = {
  titles: OverviewTitle[];
  anchor: (t: OverviewTitle) => string | undefined;
  hintsOf: (t: OverviewTitle) => Hint[];
  link: Filtered;
  onOpen: () => void;
};

const open = (t: OverviewTitle, { link, onOpen }: Pick<Shared, "link" | "onOpen">) =>
  ({ to: "/library/$titleId", params: { titleId: String(t.id) }, search: link, onClick: onOpen }) as const;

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
  sort,
  onSort,
}: TitleFiltered & {
  titles: OverviewTitle[];
  view: ViewMode;
  firstIdByLetter: Map<string, number>;
  /** What the titles are in: its articles do not count. */
  language: string;
  /** What a title is opened with, so that the way back leads to the same list. */
  link: Filtered;
  onOpen: () => void;
  /** IMDb's ratings are loaded. */
  rated: boolean;
  sort: TitleSort;
  onSort: (sort: TitleSort) => void;
}) {
  const shared: Shared = {
    titles,
    link,
    onOpen,
    anchor: (t) => {
      const letter = letterOf(t.title, language);
      return firstIdByLetter.get(letter) === t.id ? letterId(letter) : undefined;
    },
    hintsOf: useMemo(() => (t: OverviewTitle) => titleHints(t, { health, soundLanguage, format }), [health, soundLanguage, format]),
  };
  if (view === "poster") return <Wall {...shared} />;
  if (view === "compact") return <Cards {...shared} />;
  return <List {...shared} rated={rated} sort={sort} onSort={onSort} />;
});

function Wall(props: Shared) {
  const { titles, anchor, hintsOf } = props;
  const store = useHoverStore();
  // Another list moves the tiles: a card left open would stand beside the wrong one
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what it follows
  useEffect(() => store.close(), [titles, store]);
  return (
    <div className="@container">
      <TitleGlow titles={titles} store={store} />
      <div {...store.handlers(true)} className={cx("flex flex-col gap-y-5", WALL.poster)}>
        <Chunks items={titles} size={WALL.size} className={WALL.columns} height={WALL.height}>
          {(t) => <PosterTile key={t.id} title={t} anchor={anchor(t)} hints={hintsOf(t)} link={props.link} onOpen={props.onOpen} />}
        </Chunks>
      </div>
      <TitlePopup {...props} store={store} />
    </div>
  );
}

function PosterTile({
  title: t,
  anchor,
  hints,
  link,
  onOpen,
}: {
  title: OverviewTitle;
  anchor?: string;
  hints: Hint[];
  link: Filtered;
  onOpen: () => void;
}) {
  const series = t.kind === "series" && t.totalEpisodes > 0;
  const wrong = hints.find((h) => h.id === "wrong");
  return (
    <Link
      {...open(t, { link, onOpen })}
      id={anchor}
      data-card={t.id}
      className="group block min-w-0 scroll-mt-4 rounded-[10px] text-ink no-underline"
    >
      <span className="relative block aspect-[2/3] overflow-hidden rounded-[10px] bg-panel-2 shadow-[0_5px_14px_var(--color-shadow)]">
        <Picture src={pictureSize(t.poster, "w342")} title={t.title} className="h-full w-full" />
        <Flags hints={hints.filter((h) => h.id !== "wrong" && h.id !== "upcoming")} />
        <ProgressBar title={t} />
      </span>
      <span className="mt-2 flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-strong" title={t.title}>
          {t.title}
        </span>
        {wrong && <Dot label={wrong.text} />}
      </span>
      <span className="flex justify-between gap-2 text-[13px] text-soft">
        {series ? (
          <span className="truncate">
            <span className="sm:hidden">
              {t.haveEpisodes}/{t.totalEpisodes}
            </span>
            <span className="max-sm:hidden">{m.library_episodesShort({ have: t.haveEpisodes, total: t.totalEpisodes })}</span>
          </span>
        ) : (
          <span>{t.year ?? "—"}</span>
        )}
        {t.rating !== undefined && <Star rating={t.rating} />}
      </span>
      {hints.some((h) => h.id === "upcoming") && <span className="sr-only">{m.library_upcomingCount({ n: t.upcomingCount })}</span>}
    </Link>
  );
}

function Cards(props: Shared) {
  const { titles, anchor, hintsOf } = props;
  const store = useHoverStore();
  return (
    <div>
      <TitleGlow titles={titles} store={store} />
      <div {...store.handlers(false)} className="flex flex-col gap-3.5">
        <Chunks items={titles} size={CARDS.size} className={CARDS.columns} height={CARDS.height}>
          {(t) => <Card key={t.id} title={t} anchor={anchor(t)} hints={hintsOf(t)} link={props.link} onOpen={props.onOpen} />}
        </Chunks>
      </div>
    </div>
  );
}

/** Over a card's picture: dark (or in the light theme light) where the text stands. */
export const cardShade =
  "absolute inset-0 bg-[linear-gradient(90deg,color-mix(in_srgb,var(--color-panel)_96%,transparent),color-mix(in_srgb,var(--color-panel)_90%,transparent)_50%,color-mix(in_srgb,var(--color-panel)_62%,transparent))]";

export const cardClass =
  "group relative block scroll-mt-4 overflow-hidden rounded-[14px] bg-panel text-ink no-underline ring-1 ring-line-2 ring-inset [text-shadow:0_1px_8px_var(--color-panel)] hover:ring-2 hover:ring-line-hover";

function Card({
  title: t,
  anchor,
  hints,
  link,
  onOpen,
}: {
  title: OverviewTitle;
  anchor?: string;
  hints: Hint[];
  link: Filtered;
  onOpen: () => void;
}) {
  const [ref, seen] = useOnScreen();
  const card = useTitleCard(t.id, seen);
  const poster = pictureSize(t.poster, "w342");
  return (
    <Link {...open(t, { link, onOpen })} id={anchor} ref={ref} data-card={t.id} className={cardClass}>
      {/* Only once it is known whether there is a wide picture, so that no other one is loaded first */}
      {card && <Wide src={pictureSize(card.backdrop, "w780")} fallback={poster} title={t.title} />}
      <span className={cardShade} />
      <span className="relative grid h-52 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-4 p-4 sm:h-59 sm:grid-cols-[8.375rem_minmax(0,1fr)] sm:gap-4.5">
        <Picture src={poster} title={t.title} className="aspect-[2/3] w-full rounded-lg" />
        <span className="flex h-full min-w-0 flex-col gap-1.5 pt-0.5">
          <span className="flex items-start gap-3">
            <span className="line-clamp-2 min-w-0 flex-1 text-lg font-semibold leading-tight text-strong sm:text-[21px]" title={t.title}>
              {t.title}
            </span>
            {card?.rating && <BigRating rating={card.rating} className="text-2xl sm:text-[26px]" />}
          </span>
          <span className="flex flex-wrap gap-x-3.5 text-[13px] text-ink">
            {t.year && <span className="font-semibold text-strong">{t.year}</span>}
            {t.genres && <span className="truncate">{t.genres.slice(0, 3).join(", ")}</span>}
          </span>
          {card?.plot && <span className="mt-1 line-clamp-3 text-sm text-soft">{card.plot}</span>}
          <FileFacts title={t} hints={hints} className="mt-auto" />
        </span>
      </span>
      {t.kind === "series" && <ProgressBar title={t} />}
    </Link>
  );
}

function List(props: Shared & { rated: boolean; sort: TitleSort; onSort: (sort: TitleSort) => void }) {
  const { titles, anchor, hintsOf, rated } = props;
  const store = useHoverStore(true);
  const wide = useMedia(PREVIEW_FROM);
  const layout = rated
    ? "sm:grid-cols-[2rem_minmax(0,1.7fr)_2.75rem_minmax(0,1.2fr)_2.75rem_4.25rem_minmax(0,0.9fr)]"
    : "sm:grid-cols-[2rem_minmax(0,1.7fr)_2.75rem_minmax(0,1.2fr)_4.25rem_minmax(0,0.9fr)]";
  return (
    <div className={listSplit}>
      <TitleGlow titles={titles} store={store} />
      <div {...store.handlers(false)} className="min-w-0">
        <ListTable<TitleSort>
          layout={layout}
          sort={props.sort}
          onSort={props.onSort}
          columns={[
            { label: m.library_colTitle() },
            { label: m.library_colYear(), sort: "year" },
            { label: m.library_colGenre() },
            ...(rated ? [{ label: m.library_colRating(), sort: "rating" as const }] : []),
            { label: m.library_colResolution() },
            { label: m.library_colHint() },
          ]}
        >
          <Chunks items={titles} size={ROWS.size} className={rowsClass} height={ROWS.height} room={false}>
            {(t) => {
              const episodes = t.kind === "series" && t.totalEpisodes > 0 ? `${t.haveEpisodes}/${t.totalEpisodes}` : undefined;
              const hints = hintsOf(t);
              return (
                <Link key={t.id} id={anchor(t)} {...open(t, props)} data-card={t.id} className={cx(rowClass, layout)}>
                  <Picture src={pictureSize(t.poster, "w185")} title={t.title} className="row-span-2 h-9 w-6 rounded sm:row-span-1" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium text-strong group-hover:text-accent" title={t.title}>
                      {t.title}
                    </span>
                    {/* The preview and the phone have no room of their own for them */}
                    <span className="truncate text-xs text-muted xl:hidden">
                      <span className="sm:hidden">{t.year ? `${t.year}${episodes ? " · " : ""}` : ""}</span>
                      {episodes && m.library_episodesShort({ have: t.haveEpisodes, total: t.totalEpisodes })}
                    </span>
                  </span>
                  <span className="hidden sm:inline">{t.year ?? "—"}</span>
                  <span className="hidden truncate sm:inline">{t.genres?.slice(0, 2).join(", ")}</span>
                  {rated && (
                    <span className="hidden sm:inline">
                      {t.rating !== undefined && (
                        <span className="font-semibold text-accent">
                          {t.rating.toLocaleString(localeOf(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                        </span>
                      )}
                    </span>
                  )}
                  <span className="hidden truncate sm:inline">{resolutionsOf(t)}</span>
                  <span className="col-start-2 flex gap-x-2 overflow-hidden text-xs whitespace-nowrap sm:col-start-auto sm:line-clamp-2 sm:whitespace-normal">
                    {hints.map((h) => (
                      <span key={h.id} className={cx("font-medium", HINT_TONE[h.id])}>
                        {h.text}
                      </span>
                    ))}
                  </span>
                </Link>
              );
            }}
          </Chunks>
        </ListTable>
      </div>
      {wide && <TitlePreview {...props} store={store} />}
    </div>
  );
}
