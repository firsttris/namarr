/** The square picture of an album; without one a neutral tile with a note sign. */
import { useState } from "react";
import { cx } from "~/components/ui";
import type { AlbumSummary } from "~/server/music-overview.server";

export function AlbumCover({ album, className }: { album: Pick<AlbumSummary, "id" | "cover" | "version">; className?: string }) {
  // A picture that cannot be shown is shown as none
  const [broken, setBroken] = useState<number>();
  const shown = album.cover && broken !== album.version;
  return (
    <div className={cx("aspect-square overflow-hidden bg-panel-2", className)}>
      {shown ? (
        <img
          src={`/api/library/albums/${album.id}/cover?v=${album.version}`}
          alt=""
          loading="lazy"
          onError={() => setBroken(album.version)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-muted">
          <svg viewBox="0 0 24 24" className="h-2/5 w-2/5 opacity-60" fill="currentColor" aria-hidden="true">
            <path d="M9 4v10.6A3.5 3.5 0 1 0 11 18V8.3l8-1.8v6.1A3.5 3.5 0 1 0 21 16V2Z" />
          </svg>
        </div>
      )}
    </div>
  );
}
