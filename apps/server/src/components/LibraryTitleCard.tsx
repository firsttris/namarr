/** A film or series large: the card over the wall, and the preview beside the list. */
import { Link } from "@tanstack/react-router";
import { LibraryGlow } from "~/components/LibraryGlow";
import { previewClass } from "~/components/LibraryList";
import { BigRating, FileFacts, type Hint, Picture, Wide } from "~/components/LibraryParts";
import { LibraryPopup } from "~/components/LibraryPopup";
import { buttonClass, cx } from "~/components/ui";
import { useTitleCard } from "~/lib/library-cards";
import type { Filtered } from "~/lib/library-health";
import { type HoverStore, useHover } from "~/lib/library-hover";
import { pictureSize } from "~/lib/library-pictures";
import * as m from "~/paraglide/messages";
import type { LibraryTitleSummary } from "~/server/library.server";

type Common = {
  titles: LibraryTitleSummary[];
  store: HoverStore;
  hintsOf: (t: LibraryTitleSummary) => Hint[];
  link: Filtered;
  onOpen: () => void;
};

const find = (titles: LibraryTitleSummary[], id: string | undefined) =>
  id === undefined ? undefined : titles.find((t) => String(t.id) === id);

/** The colours behind the page: of the title under the mouse or focus, else of the first one. */
export function TitleGlow({ titles, store }: Pick<Common, "titles" | "store">) {
  const over = useHover(store, (s) => s.over);
  const title = find(titles, over) ?? titles[0];
  const card = useTitleCard(title?.id);
  return <LibraryGlow src={card && title ? (pictureSize(card.backdrop, "w300") ?? pictureSize(title.poster, "w185")) : undefined} />;
}

function Head({ title, hints }: { title: LibraryTitleSummary; hints: Hint[] }) {
  return (
    <>
      <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-ink">
        {title.year && <span className="font-semibold text-strong">{title.year}</span>}
        {title.genres && <span>{title.genres.slice(0, 3).join(", ")}</span>}
      </span>
      <FileFacts title={title} hints={hints} />
    </>
  );
}

export function TitlePopup({ titles, store, hintsOf, link, onOpen }: Common) {
  const open = useHover(store, (s) => s.open);
  const title = find(titles, open?.id);
  const card = useTitleCard(title?.id);
  if (!open || !title) return null;
  return (
    <LibraryPopup anchor={open.anchor} store={store}>
      {/* The tile it opened from is the link for keyboard and screen reader, and says what there is to say */}
      <Link
        to="/library/$titleId"
        params={{ titleId: String(title.id) }}
        search={link}
        onClick={onOpen}
        tabIndex={-1}
        aria-hidden="true"
        className="block text-ink no-underline"
      >
        <span className="relative block aspect-video bg-panel-2">
          <Wide src={pictureSize(card?.backdrop, "w780")} fallback={pictureSize(title.poster, "w342")} title={title.title} />
          <span className="absolute inset-0 bg-linear-to-b from-transparent from-35% via-panel/80 via-75% to-panel" />
          <span className="absolute inset-x-5 bottom-3 flex items-end gap-4">
            <span className="min-w-0 flex-1 text-[30px] font-semibold leading-[1.05] tracking-tight text-balance text-strong">
              {title.title}
            </span>
            {card?.rating && <BigRating rating={card.rating} className="text-[32px]" />}
          </span>
        </span>
        <span className="flex flex-col gap-2.5 px-5 pt-1 pb-5">
          <Head title={title} hints={hintsOf(title)} />
          {card?.plot && <span className="line-clamp-6 text-[15px] leading-normal text-soft">{card.plot}</span>}
        </span>
      </Link>
    </LibraryPopup>
  );
}

/** Of the row under the mouse or focus, else of the first. */
export function TitlePreview({ titles, store, hintsOf, link, onOpen }: Common) {
  const over = useHover(store, (s) => s.over);
  const title = find(titles, over) ?? titles[0];
  const card = useTitleCard(title?.id);
  if (!title) return null;
  const poster = pictureSize(title.poster, "w342");
  return (
    <aside aria-label={title.title} className={previewClass}>
      <div className="relative aspect-video bg-panel-2">
        <Wide src={pictureSize(card?.backdrop, "w780")} fallback={poster} title={title.title} />
        <span className="absolute inset-0 bg-linear-to-b from-transparent from-35% via-panel/70 via-75% to-panel" />
      </div>
      <div className="relative flex flex-col gap-3.5 px-5 pb-5">
        <div className="-mt-20 grid grid-cols-[7.5rem_minmax(0,1fr)] items-end gap-4">
          <Picture src={poster} title={title.title} className="aspect-[2/3] w-full rounded-lg shadow-[0_8px_22px_var(--color-shadow)]" />
          <div className="flex flex-col gap-2 pb-1">
            <h2 className="m-0 text-2xl font-semibold leading-tight tracking-tight text-strong">{title.title}</h2>
            {card?.rating && <BigRating rating={card.rating} className="text-[32px]" />}
          </div>
        </div>
        <Head title={title} hints={hintsOf(title)} />
        {card?.plot && <p className="m-0 text-sm leading-relaxed text-soft">{card.plot}</p>}
        <Link
          to="/library/$titleId"
          params={{ titleId: String(title.id) }}
          search={link}
          onClick={onOpen}
          className={cx(buttonClass({ variant: "accent" }), "self-start no-underline")}
        >
          {m.library_openTitle()}
        </Link>
      </div>
    </aside>
  );
}
