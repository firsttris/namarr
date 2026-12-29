/** "Wrong album": search for the release it really is, as films and series are matched anew. */
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useModalDialog } from "~/components/LibraryTitleModals";
import { Button, cx, ErrorNote, inputClass } from "~/components/ui";
import { assignAlbumFn, searchAlbumsFn } from "~/functions/music.functions";
import * as m from "~/paraglide/messages";

export function WrongAlbumDialog({
  albumId,
  initialQuery,
  currentReleaseId,
  onReassigned,
  onClose,
}: {
  albumId: number;
  initialQuery: string;
  currentReleaseId: string | null;
  onReassigned: (albumId: number) => void;
  onClose: () => void;
}) {
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const [query, setQuery] = useState(initialQuery);
  const search = useMutation({ mutationFn: (q: string) => searchAlbumsFn({ data: { query: q } }) });
  const apply = useMutation({
    mutationFn: (releaseId: string) => assignAlbumFn({ data: { albumId, releaseId } }),
    onSuccess: (result) => {
      onReassigned(result.albumId);
      dialog.current?.close();
    },
  });
  const ran = useRef(false);
  const run = search.mutate;
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (initialQuery.trim()) run(initialQuery.trim());
  }, [initialQuery, run]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-label={m.library_albumWrong()}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto w-[min(640px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex max-h-[82vh] flex-col gap-3 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-base font-semibold text-strong">{m.library_albumWrong()}</h2>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        <p className="m-0 text-xs text-muted">{m.library_albumWrongHint()}</p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) search.mutate(query.trim());
          }}
        >
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m.library_albumSearch()}
            className={cx(inputClass, "flex-grow")}
          />
          <Button type="submit" size="sm" variant="accent" disabled={search.isPending || !query.trim()}>
            {m.quasarr_search()}
          </Button>
        </form>
        <ErrorNote error={search.error ?? apply.error} />
        <div className="overflow-y-auto">
          {search.isPending ? (
            <p className="m-0 py-6 text-center text-sm text-muted">{m.common_loading()}</p>
          ) : search.data && search.data.length === 0 ? (
            <p className="m-0 py-6 text-center text-sm text-muted">{m.common_notFound()}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
              {(search.data ?? []).map((item) => {
                const current = item.id === currentReleaseId;
                return (
                  <li key={item.id} className="flex items-center gap-3 py-2.5">
                    <div className="flex min-w-0 flex-grow flex-col">
                      <span className="truncate text-sm font-medium text-strong">{item.title}</span>
                      <span className="truncate text-xs text-muted">
                        {[item.artist, item.year, item.tracks && m.library_songs({ n: item.tracks, count: item.tracks }), item.edition]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant={current ? "ghost" : "accent"}
                      disabled={current || apply.isPending}
                      onClick={() => apply.mutate(item.id)}
                    >
                      {current ? "✓" : m.library_reassignApply()}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </dialog>
  );
}
