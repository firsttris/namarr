/** The albums of the overview in its three views: covers, cards, list. */
import { Link } from "@tanstack/react-router";
import { memo, useEffect } from "react";
import type { ViewMode } from "~/components/LibraryBar";
import { Chunks } from "~/components/LibraryChunks";
import { LibraryGlow } from "~/components/LibraryGlow";
import { letterId } from "~/components/LibraryLetters";
import { ListTable, listSplit, PREVIEW_FROM, previewClass, rowClass, rowsClass } from "~/components/LibraryList";
import { CARDS, Dot, Flags, HINT_TONE, type Hint, ROWS, Songs, WALL, Wide } from "~/components/LibraryParts";
import { LibraryPopup } from "~/components/LibraryPopup";
import { cardClass, cardShade } from "~/components/LibraryTitles";
import { buttonClass, cx } from "~/components/ui";
import { useAlbumCard, useMedia, useOnScreen } from "~/lib/library-cards";
import type { Filtered } from "~/lib/library-health";
import { type HoverStore, useHover, useHoverStore } from "~/lib/library-hover";
import type { AlbumSort } from "~/lib/library-list";
import { albumIssue } from "~/lib/library-music";
import * as m from "~/paraglide/messages";
import type { AlbumSummary } from "~/server/music-overview.server";

/** "9/12 Lieder" with a sure release, else "9 Lieder". */
export const songCount = (a: AlbumSummary) =>
  a.total === null ? m.library_songs({ n: a.songs, count: a.songs }) : m.library_songsOfTotal({ have: a.songs, total: a.total });

/** What is most amiss; a wrong name next to something else has its dot besides. */
export function albumHints(a: AlbumSummary): Hint[] {
  const issue = albumIssue(a);
  const text = {
    missing: () => m.library_albumMissing({ n: a.missing, count: a.missing }),
    duplicates: () => m.library_duplicatesBadge({ n: a.duplicates, count: a.duplicates }),
    wrong: () => m.library_filterWrong(),
    cover: () => m.library_badgeNoCover(),
    tags: () => m.library_badgeTagsMissing(),
    ignored: () => m.library_ignoredBadge(),
  };
  const hints: Hint[] = issue ? [{ id: issue, text: text[issue]() }] : [];
  if (a.wrongNames && issue !== "wrong") hints.push({ id: "wrong", text: text.wrong() });
  return hints;
}

const coverOf = (a: AlbumSummary) => (a.cover ? `/api/library/albums/${a.id}/cover?v=${a.version}` : undefined);

const formatsOf = (a: AlbumSummary) => a.formats.join(", ").toUpperCase();

/** The square cover; without one a tile with a note sign. */
function Cover({ album, className }: { album: AlbumSummary; className?: string }) {
  const src = coverOf(album);
  return (
    <span className={cx("relative block aspect-square overflow-hidden bg-panel-2", className)}>
      <span className="absolute inset-0 flex items-center justify-center text-muted">
        <svg viewBox="0 0 24 24" className="h-2/5 w-2/5 opacity-60" fill="currentColor" aria-hidden="true">
          <path d="M9 4v10.6A3.5 3.5 0 1 0 11 18V8.3l8-1.8v6.1A3.5 3.5 0 1 0 21 16V2Z" />
        </svg>
      </span>
      {src && (
        <img
          src={src}
          alt=""
          width={342}
          height={342}
          loading="lazy"
          decoding="async"
          // A picture that cannot be shown is shown as none
          onError={(e) => e.currentTarget.remove()}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}

type Shared = {
  albums: AlbumSummary[];
  anchor: (a: AlbumSummary) => string | undefined;
  link: Filtered;
  onOpen: () => void;
};

const open = (a: AlbumSummary, { link, onOpen }: Pick<Shared, "link" | "onOpen">) =>
  ({ to: "/library/album/$albumId", params: { albumId: String(a.id) }, search: link, onClick: onOpen }) as const;

export const LibraryAlbums = memo(function LibraryAlbums({
  albums,
  view,
  firstIdByLetter,
  link,
  onOpen,
  sort,
  onSort,
}: {
  albums: AlbumSummary[];
  view: ViewMode;
  /** By id: the letter whose first album it is. */
  firstIdByLetter: Map<number, string>;
  link: Filtered;
  onOpen: () => void;
  sort: AlbumSort;
  onSort: (sort: AlbumSort) => void;
}) {
  const shared: Shared = {
    albums,
    link,
    onOpen,
    anchor: (a) => {
      const letter = firstIdByLetter.get(a.id);
      return letter === undefined ? undefined : letterId(letter);
    },
  };
  if (view === "poster") return <Wall {...shared} />;
  if (view === "compact") return <Cards {...shared} />;
  return <List {...shared} sort={sort} onSort={onSort} />;
});

const find = (albums: AlbumSummary[], id: string | undefined) => (id === undefined ? undefined : albums.find((a) => String(a.id) === id));

function AlbumGlow({ albums, store }: { albums: AlbumSummary[]; store: HoverStore }) {
  const over = useHover(store, (s) => s.over);
  const album = find(albums, over) ?? albums[0];
  return <LibraryGlow src={album && coverOf(album)} />;
}

function Facts({ album, hints }: { album: AlbumSummary; hints: Hint[] }) {
  return (
    <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-ink">
      {album.year && <span className="font-semibold text-strong">{album.year}</span>}
      <span>{formatsOf(album)}</span>
      <span>{songCount(album)}</span>
      {hints.map((h) => (
        <span key={h.id} className={cx("font-medium", HINT_TONE[h.id])}>
          {h.text}
        </span>
      ))}
    </span>
  );
}

function Wall(props: Shared) {
  const { albums, anchor } = props;
  const store = useHoverStore();
  // Another list moves the tiles: a card left open would stand beside the wrong one
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what it follows
  useEffect(() => store.close(), [albums, store]);
  return (
    <div className="@container">
      <AlbumGlow albums={albums} store={store} />
      <div {...store.handlers(true)} className={cx("flex flex-col gap-y-5", WALL.cover)}>
        <Chunks items={albums} size={WALL.size} className={WALL.columns} height={WALL.height}>
          {(a) => {
            const hints = albumHints(a);
            const wrong = hints.find((h) => h.id === "wrong");
            return (
              <Link
                key={a.id}
                {...open(a, props)}
                id={anchor(a)}
                data-card={a.id}
                className="group block min-w-0 scroll-mt-4 rounded-[10px] text-ink no-underline"
              >
                <span className="relative block overflow-hidden rounded-[10px] shadow-[0_5px_14px_var(--color-shadow)]">
                  <Cover album={a} />
                  <Flags hints={hints.filter((h) => h.id !== "wrong")} />
                </span>
                <span className="mt-2 flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-strong" title={a.title}>
                    {a.title}
                  </span>
                  {wrong && <Dot label={wrong.text} />}
                </span>
                <span className="flex justify-between gap-2 text-[13px] text-soft">
                  <span className="truncate">{a.artist}</span>
                  <span className="whitespace-nowrap">{formatsOf(a)}</span>
                </span>
              </Link>
            );
          }}
        </Chunks>
      </div>
      <Popup {...props} store={store} />
    </div>
  );
}

/** The cover on its own blurred colours. */
function CoverWide({ album, className, cover }: { album: AlbumSummary; className: string; cover: string }) {
  return (
    <span className={cx("relative block overflow-hidden bg-panel-2", className)}>
      <Wide src={undefined} fallback={coverOf(album)} title={album.title} />
      <span className="absolute inset-0 bg-linear-to-b from-panel/20 via-panel/50 via-60% to-panel" />
      <Cover album={album} className={cx("absolute rounded-lg shadow-[0_8px_22px_var(--color-shadow)]", cover)} />
    </span>
  );
}

function Popup({ albums, store, ...rest }: Shared & { store: HoverStore }) {
  const shown = useHover(store, (s) => s.open);
  const album = find(albums, shown?.id);
  const card = useAlbumCard(album?.id);
  if (!shown || !album) return null;
  return (
    <LibraryPopup anchor={shown.anchor} store={store}>
      <Link {...open(album, rest)} tabIndex={-1} aria-hidden="true" className="block text-ink no-underline">
        <span className="relative block">
          <CoverWide album={album} className="h-57.5" cover="top-5 left-5 w-46.5" />
          <span className="absolute right-5 bottom-6 left-57 flex flex-col gap-1.5">
            <span className="line-clamp-3 text-[28px] font-semibold leading-[1.05] tracking-tight text-strong">{album.title}</span>
            <span className="truncate">{album.artist}</span>
          </span>
        </span>
        <span className="flex flex-col gap-2.5 px-5 pt-1 pb-5">
          <Facts album={album} hints={albumHints(album)} />
          {card && <Songs songs={card.songs} />}
        </span>
      </Link>
    </LibraryPopup>
  );
}

function Cards(props: Shared) {
  const { albums, anchor } = props;
  const store = useHoverStore();
  return (
    <div>
      <AlbumGlow albums={albums} store={store} />
      <div {...store.handlers(false)} className="flex flex-col gap-3.5">
        <Chunks items={albums} size={CARDS.size} className={CARDS.columns} height={CARDS.height}>
          {(a) => <Card key={a.id} album={a} anchor={anchor(a)} link={props.link} onOpen={props.onOpen} />}
        </Chunks>
      </div>
    </div>
  );
}

function Card({ album: a, anchor, link, onOpen }: { album: AlbumSummary; anchor?: string; link: Filtered; onOpen: () => void }) {
  const [ref, seen] = useOnScreen();
  const card = useAlbumCard(a.id, seen);
  return (
    <Link {...open(a, { link, onOpen })} id={anchor} ref={ref} data-card={a.id} className={cardClass}>
      {seen && <Wide src={undefined} fallback={coverOf(a)} title={a.title} />}
      <span className={cardShade} />
      <span className="relative grid h-52 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-4 p-4 sm:h-59 sm:grid-cols-[10.75rem_minmax(0,1fr)] sm:gap-4.5">
        <Cover album={a} className="rounded-lg" />
        <span className="flex h-full min-w-0 flex-col gap-1.5 pt-0.5">
          <span className="line-clamp-2 text-lg font-semibold leading-tight text-strong sm:text-[21px]" title={a.title}>
            {a.title}
          </span>
          <span className="flex flex-wrap gap-x-3.5 text-[13px] text-ink">
            {a.year && <span className="font-semibold text-strong">{a.year}</span>}
            <span className="truncate">{a.artist}</span>
          </span>
          {card && <Songs songs={card.songs.slice(0, 3)} />}
          <span className="mt-auto flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-ink">
            <span>{formatsOf(a)}</span>
            <span>{songCount(a)}</span>
            {albumHints(a).map((h) => (
              <span key={h.id} className={cx("font-medium", HINT_TONE[h.id])}>
                {h.text}
              </span>
            ))}
          </span>
        </span>
      </span>
    </Link>
  );
}

const LAYOUT = "sm:grid-cols-[2rem_minmax(0,1.6fr)_2.5rem_minmax(0,1.4fr)_3rem_3.25rem_minmax(0,0.9fr)]";

function List(props: Shared & { sort: AlbumSort; onSort: (sort: AlbumSort) => void }) {
  const { albums, anchor } = props;
  const store = useHoverStore(true);
  const wide = useMedia(PREVIEW_FROM);
  return (
    <div className={listSplit}>
      <AlbumGlow albums={albums} store={store} />
      <div {...store.handlers(false)} className="min-w-0">
        <ListTable<AlbumSort>
          layout={LAYOUT}
          sort={props.sort}
          onSort={props.onSort}
          columns={[
            { label: m.library_colAlbum() },
            { label: m.library_colYear(), sort: "year" },
            { label: m.library_colArtist() },
            { label: m.library_colSongs() },
            { label: m.library_colFormat() },
            { label: m.library_colHint() },
          ]}
        >
          <Chunks items={albums} size={ROWS.size} className={rowsClass} height={ROWS.height} room={false}>
            {(a) => (
              <Link key={a.id} id={anchor(a)} {...open(a, props)} data-card={a.id} className={cx(rowClass, LAYOUT)}>
                <Cover album={a} className="row-span-2 w-8 rounded sm:row-span-1" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium text-strong group-hover:text-accent" title={a.title}>
                    {a.title}
                  </span>
                  <span className="truncate text-xs text-muted sm:hidden">
                    {[a.artist, a.year, songCount(a)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="hidden sm:inline">{a.year ?? "—"}</span>
                <span className="hidden truncate sm:inline">{a.artist}</span>
                <span className="hidden sm:inline">{a.total === null ? a.songs : `${a.songs}/${a.total}`}</span>
                <span className="hidden truncate sm:inline">{formatsOf(a)}</span>
                <span className="col-start-2 flex gap-x-2 overflow-hidden text-xs whitespace-nowrap sm:col-start-auto sm:line-clamp-2 sm:whitespace-normal">
                  {albumHints(a).map((h) => (
                    <span key={h.id} className={cx("font-medium", HINT_TONE[h.id])}>
                      {h.text}
                    </span>
                  ))}
                </span>
              </Link>
            )}
          </Chunks>
        </ListTable>
      </div>
      {wide && <Preview {...props} store={store} />}
    </div>
  );
}

function Preview({ albums, store, ...rest }: Shared & { store: HoverStore }) {
  const over = useHover(store, (s) => s.over);
  const album = find(albums, over) ?? albums[0];
  const card = useAlbumCard(album?.id);
  if (!album) return null;
  return (
    <aside aria-label={album.title} className={previewClass}>
      <CoverWide album={album} className="h-55" cover="top-6 left-1/2 w-32 -translate-x-1/2" />
      <div className="relative -mt-12 flex flex-col gap-3.5 px-5 pb-5">
        <div>
          <h2 className="m-0 text-2xl font-semibold leading-tight tracking-tight text-strong">{album.title}</h2>
          <div className="text-sm">{album.artist}</div>
        </div>
        <Facts album={album} hints={albumHints(album)} />
        {card && <Songs songs={card.songs} />}
        <Link {...open(album, rest)} className={cx(buttonClass({ variant: "accent" }), "self-start no-underline")}>
          {m.library_openTitle()}
        </Link>
      </div>
    </aside>
  );
}
