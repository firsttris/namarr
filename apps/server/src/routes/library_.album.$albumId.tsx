import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AlbumCover } from "~/components/AlbumCover";
import { Button, buttonClass, cx, ErrorNote, Panel } from "~/components/ui";
import { WrongAlbumDialog } from "~/components/WrongAlbumDialog";
import { getAlbumDetailFn, renameAlbumsFn, setAlbumIgnoredFn } from "~/functions/music.functions";
import { type Filtered, filteredSearch } from "~/lib/library-health";
import type { Search } from "~/lib/search";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { Song, SongState } from "~/server/music-overview.server";

export const Route = createFileRoute("/library_/album/$albumId")({
  validateSearch: (s: Search): Filtered => filteredSearch(s),
  loader: ({ params }) => getAlbumDetailFn({ data: { albumId: Number(params.albumId) } }),
  component: AlbumPage,
});

const STATE: Record<SongState, (song: Song) => string> = {
  ok: () => m.library_songOk(),
  copies: (s) => m.library_songCopies({ n: s.files.length }),
  wrong: () => m.library_filterWrong(),
  tags: () => m.library_badgeTagsMissing(),
  damaged: () => m.library_musicDamaged(),
  missing: () => m.library_songMissing(),
};
const TONE: Record<SongState, string> = {
  ok: "text-ok",
  copies: "text-danger",
  wrong: "text-accent",
  tags: "text-accent",
  damaged: "text-danger",
  missing: "text-accent",
};

const clock = (seconds: number) => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);

function AlbumPage() {
  const initial = Route.useLoaderData();
  const { albumId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const id = Number(albumId);
  const { data: album } = useQuery({
    queryKey: ["library", "album", id],
    queryFn: () => getAlbumDetailFn({ data: { albumId: id } }),
    initialData: initial,
  });
  const [wrongAlbum, setWrongAlbum] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["library"] });
  const ignore = useMutation({
    mutationFn: (ignored: boolean) => setAlbumIgnoredFn({ data: { albumId: id, ignored } }),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: (v: { tags: boolean; cover: boolean }) => renameAlbumsFn({ data: { albumIds: [id], ...v } }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });

  const back = (
    <div>
      <Link
        to="/library"
        search={{ tab: "overview", ...search }}
        resetScroll={false}
        className={buttonClass({ variant: "ghost", size: "sm" })}
      >
        ‹ {m.library_title()}
      </Link>
    </div>
  );
  if (!album) {
    return (
      <div className="flex flex-col gap-5">
        {back}
        <Panel className="p-5 text-sm text-muted">{m.common_notFound()}</Panel>
      </div>
    );
  }
  // A cover is only fetched for an album the source knows
  const needsCover = !album.cover && album.sure;
  const toCorrect = album.wrongNames > 0 || album.tagsMissing > 0 || needsCover;
  const songs =
    album.total === null
      ? m.library_songs({ n: album.songs, count: album.songs })
      : m.library_albumSongsOfTotal({ have: album.songs, total: album.total });
  const discs = new Set(album.songList.map((s) => s.disc ?? 1)).size > 1;
  const columns = "grid grid-cols-[2.5rem_minmax(0,1fr)_auto] sm:grid-cols-[2.5rem_minmax(0,1.2fr)_3.5rem_minmax(0,1fr)_7rem]";

  return (
    <div className="flex flex-col gap-5">
      {back}
      <Panel className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4 p-4 sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[1fr_auto] sm:gap-x-6 sm:gap-y-3 sm:p-7">
        <AlbumCover album={album} className="w-full self-start rounded-xl border border-line-2 shadow-lg sm:row-span-2" />
        <div className="flex min-w-0 flex-col gap-2 self-center sm:gap-3 sm:self-end">
          <div className="flex flex-col gap-1">
            <h1 className="m-0 text-2xl font-bold tracking-tight text-strong sm:text-3xl">
              {album.year ? `${album.title} (${album.year})` : album.title}
            </h1>
            <p className="m-0 text-sm text-ink">{album.artist}</p>
          </div>
          <p className="m-0 text-xs text-ink">{[songs, album.formats.join(", ").toUpperCase(), formatBytes(album.size)].join(", ")}</p>
          {album.folders.map((f) => (
            <p key={f} className="m-0 font-mono text-xs break-all text-muted">
              {f}
            </p>
          ))}
        </div>
        {/* On phones below cover and text, over the whole card: the column next to the cover is too narrow */}
        <div className="col-span-2 flex min-w-0 flex-col gap-2 sm:col-span-1 sm:col-start-2">
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {toCorrect && (
              <Button
                size="sm"
                variant="accent"
                disabled={rename.isPending}
                onClick={() => rename.mutate({ tags: album.tagsMissing > 0, cover: needsCover })}
              >
                {m.library_albumFix()}
              </Button>
            )}
            <Button size="sm" onClick={() => setWrongAlbum(true)}>
              {m.library_albumWrong()}
            </Button>
            <Button size="sm" disabled={ignore.isPending} onClick={() => ignore.mutate(!album.ignored)}>
              {album.ignored ? m.library_albumUnignore() : m.library_albumIgnore()}
            </Button>
          </div>
          <ErrorNote error={rename.error ?? ignore.error} />
        </div>
      </Panel>

      <Panel className="overflow-hidden">
        <h2 className="sr-only">{m.library_songsHeading()}</h2>
        <div
          className={cx(
            columns,
            "items-center gap-3 border-b border-row bg-panel-2/70 px-4 py-2 text-[11px] font-semibold tracking-wider text-muted uppercase sm:px-5",
          )}
        >
          <span>{m.library_colNumber()}</span>
          <span>{m.library_colSongTitle()}</span>
          <span className="hidden text-right sm:inline">{m.library_colLength()}</span>
          <span className="hidden sm:inline">{m.library_colFile()}</span>
          <span className="text-right">{m.library_colStatus()}</span>
        </div>
        <ol className="m-0 flex list-none flex-col divide-y divide-row p-0">
          {album.songList.map((s) => (
            <li
              key={`${s.disc}-${s.number}-${s.title}-${s.files[0]}`}
              className={cx(columns, "items-center gap-3 px-4 py-2.5 text-sm sm:px-5")}
            >
              <span className="font-mono text-xs text-muted">
                {s.number === null ? "" : discs ? `${s.disc ?? 1}-${s.number}` : s.number}
              </span>
              <span className={cx("min-w-0 truncate", s.state === "missing" ? "text-muted" : "text-strong")}>{s.title}</span>
              <span className="hidden text-right font-mono text-xs text-muted sm:inline">{s.length === null ? "—" : clock(s.length)}</span>
              <span className="hidden min-w-0 flex-col font-mono text-xs text-muted sm:flex">
                {s.files.length
                  ? s.files.map((f) => (
                      <span key={f} className="truncate" title={f}>
                        {nameOf(f)}
                      </span>
                    ))
                  : m.library_songNoFile()}
              </span>
              <span className={cx("text-right text-xs font-medium", TONE[s.state])}>{STATE[s.state](s)}</span>
            </li>
          ))}
        </ol>
      </Panel>

      {wrongAlbum && (
        <WrongAlbumDialog
          albumId={id}
          initialQuery={album.title}
          currentReleaseId={album.releaseId}
          onClose={() => setWrongAlbum(false)}
          onReassigned={(next) => {
            void refresh();
            if (next !== id) void navigate({ to: "/library/album/$albumId", params: { albumId: String(next) }, search, replace: true });
          }}
        />
      )}
    </div>
  );
}
