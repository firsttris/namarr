/** The albums of the overview in its three views. */
import { Link } from "@tanstack/react-router";
import { memo } from "react";
import { AlbumCover } from "~/components/AlbumCover";
import type { ViewMode } from "~/components/LibraryBar";
import { letterId } from "~/components/LibraryLetters";
import { cx, Panel } from "~/components/ui";
import type { Filtered } from "~/lib/library-health";
import { type AlbumIssue, albumIssue } from "~/lib/library-music";
import * as m from "~/paraglide/messages";
import type { AlbumSummary } from "~/server/music-overview.server";

/** "9/12 Lieder" with a sure release, else "9 Lieder". */
export const songCount = (a: AlbumSummary) =>
  a.total === null ? m.library_songs({ n: a.songs, count: a.songs }) : m.library_songsOfTotal({ have: a.songs, total: a.total });

export const issueText = (a: AlbumSummary, issue: AlbumIssue): string =>
  ({
    missing: () => m.library_albumMissing({ n: a.missing, count: a.missing }),
    duplicates: () => m.library_duplicatesBadge({ n: a.duplicates, count: a.duplicates }),
    wrong: () => m.library_filterWrong(),
    cover: () => m.library_badgeNoCover(),
    tags: () => m.library_badgeTagsMissing(),
    ignored: () => m.library_ignoredBadge(),
  })[issue]();

const tone: Record<AlbumIssue, string> = {
  missing: "text-accent",
  duplicates: "text-danger",
  wrong: "text-accent",
  cover: "text-ink",
  tags: "text-ink",
  ignored: "text-dim",
};

function State({ album }: { album: AlbumSummary }) {
  const issue = albumIssue(album);
  return (
    <span className={cx("rounded bg-panel-2 px-1.5 py-0.5 font-medium", issue ? tone[issue] : "text-ok")}>
      {issue ? issueText(album, issue) : `✓ ${m.library_statusOk()}`}
    </span>
  );
}

export const LibraryAlbums = memo(function LibraryAlbums({
  albums,
  view,
  firstIdByLetter,
  link,
  onOpen,
}: {
  albums: AlbumSummary[];
  view: ViewMode;
  /** By id: the letter whose first album it is. */
  firstIdByLetter: Map<number, string>;
  link: Filtered;
  onOpen: () => void;
}) {
  const anchor = (a: AlbumSummary) => {
    const letter = firstIdByLetter.get(a.id);
    return letter === undefined ? undefined : letterId(letter);
  };
  const open = { to: "/library/album/$albumId", search: link, onClick: onOpen } as const;
  // Thousands of tiles: the browser draws those in view only
  const lazy = "[content-visibility:auto]";
  if (view === "poster")
    return (
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
        {albums.map((a) => {
          const issue = albumIssue(a);
          return (
            <Link
              key={a.id}
              {...open}
              params={{ albumId: String(a.id) }}
              id={anchor(a)}
              className={cx(
                lazy,
                "group flex scroll-mt-4 flex-col overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 [contain-intrinsic-size:auto_16rem] hover:-translate-y-0.5 hover:border-line-hover hover:shadow-md",
              )}
            >
              <div className="relative">
                <AlbumCover album={a} className="w-full" />
                {issue && (
                  <span
                    className={cx(
                      "pointer-events-none absolute top-2 right-2 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium shadow-sm",
                      issue === "missing"
                        ? "bg-accent-fill font-semibold text-accent-ink"
                        : cx("border border-line-2 bg-bg/90", tone[issue]),
                    )}
                  >
                    {issueText(a, issue)}
                  </span>
                )}
              </div>
              <div className="flex flex-col gap-0.5 p-2.5">
                <div className="truncate text-sm font-semibold text-strong" title={a.title}>
                  {a.title}
                </div>
                <div className="truncate text-xs text-ink">{a.artist}</div>
                <div className="flex items-center justify-between gap-2 font-mono text-xs text-muted">
                  <span>{a.year ?? "—"}</span>
                  <span className="truncate">{songCount(a)}</span>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    );
  if (view === "compact")
    return (
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
        {albums.map((a) => (
          <Link
            key={a.id}
            {...open}
            params={{ albumId: String(a.id) }}
            id={anchor(a)}
            className={cx(
              lazy,
              "group flex scroll-mt-4 overflow-hidden rounded-xl border border-line-2 bg-panel text-ink no-underline transition duration-150 [contain-intrinsic-size:auto_6rem] hover:-translate-y-0.5 hover:border-line-hover hover:shadow-sm",
            )}
          >
            <AlbumCover album={a} className="w-24 flex-shrink-0 self-start sm:w-28" />
            <div className="flex min-w-0 flex-grow flex-col justify-between gap-1.5 p-3">
              <div className="flex flex-col gap-0.5">
                <div className="truncate text-sm font-semibold text-strong" title={a.title}>
                  {a.title}
                </div>
                <div className="truncate text-xs text-ink">{a.artist}</div>
                <div className="font-mono text-xs text-muted">{[a.year, songCount(a)].filter(Boolean).join(" · ")}</div>
              </div>
              <div className="text-[11px]">
                <State album={a} />
              </div>
            </div>
          </Link>
        ))}
      </div>
    );
  const columns = "grid grid-cols-[2.75rem_minmax(0,1fr)] sm:grid-cols-[2.75rem_minmax(0,1.6fr)_3.5rem_minmax(0,1fr)_6.5rem_7rem_9rem]";
  return (
    <Panel className="overflow-hidden">
      <div
        className={cx(
          columns,
          "items-center gap-3 border-b border-row bg-panel-2/70 px-4 py-2 text-[11px] font-semibold tracking-wider text-muted uppercase sm:px-5",
        )}
      >
        <span aria-hidden="true" />
        <span>{m.library_colAlbum()}</span>
        <span className="hidden text-right sm:inline">{m.library_colYear()}</span>
        <span className="hidden sm:inline">{m.library_colArtist()}</span>
        <span className="hidden sm:inline">{m.library_colSongs()}</span>
        <span className="hidden sm:inline">{m.library_colFormat()}</span>
        <span className="hidden text-right sm:inline">{m.library_colStatus()}</span>
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
        {albums.map((a) => (
          <li key={a.id} id={anchor(a)} className={cx(lazy, "scroll-mt-4 [contain-intrinsic-size:auto_4rem]")}>
            <Link
              {...open}
              params={{ albumId: String(a.id) }}
              className={cx(
                columns,
                "group items-center gap-x-3 px-4 py-2.5 text-sm text-ink no-underline transition hover:bg-hover sm:px-5",
              )}
            >
              <AlbumCover album={a} className="w-11 rounded" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium text-strong group-hover:text-accent">{a.title}</span>
                <span className="truncate text-xs text-muted sm:hidden">
                  {[a.artist, a.year, songCount(a)].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="hidden text-right font-mono text-xs text-muted sm:inline">{a.year ?? "—"}</span>
              <span className="hidden truncate text-xs sm:inline">{a.artist}</span>
              <span className="hidden font-mono text-xs text-muted sm:inline">{songCount(a)}</span>
              <span className="hidden truncate font-mono text-xs text-muted sm:inline">{a.formats.join(", ").toUpperCase()}</span>
              <span className="col-start-2 text-[11px] sm:col-start-auto sm:text-right">
                <State album={a} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
});
