import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type PlayTarget, useModalDialog } from "~/components/LibraryTitleModals";
import { Button, buttonClass, ErrorNote, inputClass } from "~/components/ui";
import { openInPlayerFn, type PlayerLink, playerLinkFn } from "~/functions/playback.functions";
import { androidIntent, type Device, deviceOf, linkFor, playlist, VLC_ANDROID, VLC_STORE, vlcIos } from "~/lib/player";
import * as m from "~/paraglide/messages";

/** Opens a video in VLC, mpv and the like: the player fetches the unchanged file over a secret link. */
export function ExternalPlayerDialog({ file, onClose }: { file: PlayTarget; onClose: () => void }) {
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  // A new link at every opening; it is not kept when the dialog closes
  const link = useQuery({
    queryKey: ["library", "player", file.id],
    queryFn: () => playerLinkFn({ data: { fileId: file.id } }),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-labelledby="player-title"
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto w-[min(520px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 id="player-title" className="m-0 text-base font-semibold text-strong">
              {m.player_title()}
            </h2>
            <span className="truncate text-xs text-muted">{file.label}</span>
          </div>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        {link.isPending ? (
          <p className="m-0 py-4 text-center text-sm text-muted">{m.common_loading()}</p>
        ) : link.data ? (
          <Ways file={file} link={link.data} />
        ) : (
          <ErrorNote error={link.error} onRetry={() => void link.refetch()} />
        )}
      </div>
    </dialog>
  );
}

function Ways({ file, link }: { file: PlayTarget; link: PlayerLink }) {
  const [device] = useState<Device>(() => deviceOf(navigator));
  const url = linkFor(link.path, window.location.origin, link.publicUrl);
  const name = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  const local = useMutation({ mutationFn: () => openInPlayerFn({ data: { fileId: file.id } }) });
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const primary = buttonClass({ variant: "accent", className: "text-center" });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Plain http has no clipboard API: the old way, from the field
      field.current?.select();
      if (!document.execCommand("copy")) return;
    }
    setCopied(true);
  };

  return (
    <>
      <div className="flex flex-col gap-2">
        {link.local ? (
          <Button variant="accent" disabled={local.isPending} onClick={() => local.mutate()}>
            {m.player_openHere()}
          </Button>
        ) : device === "android" ? (
          <>
            <a href={androidIntent(url, file.label)} className={primary}>
              {m.player_choose()}
            </a>
            <a href={androidIntent(url, file.label, VLC_ANDROID)} className={buttonClass({ className: "text-center" })}>
              {m.player_openVlc()}
            </a>
          </>
        ) : device === "ios" ? (
          <a href={vlcIos(url)} className={primary}>
            {m.player_openVlc()}
          </a>
        ) : (
          <a
            href={`data:audio/x-mpegurl;charset=utf-8,${encodeURIComponent(playlist(url, file.label, link.duration))}`}
            download={`${name}.m3u`}
            className={primary}
          >
            {m.player_playlist()}
          </a>
        )}
        <ErrorNote error={local.error} />
      </div>
      <div className="flex items-center gap-2">
        <input
          ref={field}
          readOnly
          value={url}
          aria-label={m.player_link()}
          onFocus={(e) => e.target.select()}
          className={`${inputClass} min-w-0 flex-1 font-mono text-xs`}
        />
        <Button onClick={() => void copy()}>{m.player_copy()}</Button>
      </div>
      <p role="status" className="sr-only">
        {copied ? m.player_copied() : ""}
      </p>
      {copied && (
        <p aria-hidden="true" className="m-0 text-xs text-ok">
          {m.player_copied()}
        </p>
      )}
      <p className="m-0 text-xs text-muted">
        {link.local ? m.player_hintLocal() : device === "desktop" ? m.player_hintPlaylist() : m.player_hintApp()}{" "}
        <a
          href={device === "android" ? VLC_STORE : "https://www.videolan.org/vlc/"}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent"
        >
          {m.player_getVlc()}
        </a>
      </p>
      <p className="m-0 text-xs text-muted">{m.player_secret()}</p>
    </>
  );
}
