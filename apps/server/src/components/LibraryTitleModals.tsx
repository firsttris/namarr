import type { ProbeInfo } from "@namarr/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type Clip, ConvertedPlayer, type PreviewSubtitle, SubtitleLine } from "~/components/ConvertedPlayer";
import { Button, cx, ErrorNote, inputClass, segmentClass, segmentGroupClass } from "~/components/ui";
import { playingFn } from "~/functions/checksums.functions";
import { listTitleImagesFn, reassignTitleFn, searchReassignTitleFn, setTitleArtworkFn } from "~/functions/collection.functions";
import { playbackFn } from "~/functions/playback.functions";
import { localeOf } from "~/lib/i18n";
import { audioText, trackNotes, videoDetails } from "~/lib/tracks";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export type PlayTarget = { id: number; label: string; path: string; quality: string | null; size: number };

export function useModalDialog(onClose: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);
  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialog.current) dialog.current?.close();
  };
  return { dialog, handleBackdropClick, onClose };
}

/** Codecs some browsers play themselves in an MP4 (Safari, Edge), by their name for `canPlayType`. */
const NATIVE_AUDIO: Record<string, string> = { ac3: "ac-3", eac3: "ec-3" };

function playsItself(codec: string, file: string): boolean {
  const name = NATIVE_AUDIO[codec];
  if (!name || !/\.(?:mp4|m4v|mov)$/i.test(file)) return false;
  return document.createElement("video").canPlayType(`audio/mp4; codecs="${name}"`) === "probably";
}

export function VideoPreviewDialog({
  file,
  clip,
  subtitle,
  onClose,
  onExternal,
}: {
  file: PlayTarget;
  /** Only this stretch of the film. */
  clip?: Clip;
  /** Shown over the picture, as it would be after a change. */
  subtitle?: PreviewSubtitle;
  onClose: () => void;
  /** Unset where another player would not show what is being looked at. */
  onExternal?: () => void;
}) {
  const stopped = useRef(false);
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const [failed, setFailed] = useState(false);
  // Asked anew at every opening: ffmpeg may have been installed, the file may have changed
  const plan = useQuery({
    queryKey: ["library", "playback", file.id],
    queryFn: () => playbackFn({ data: { fileId: file.id } }),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [original, setOriginal] = useState(false);
  const direct = useRef<HTMLVideoElement>(null);
  // The nightly file check waits while a video plays here, not while the dialog is only open
  useEffect(() => {
    const sign = () => {
      if ([...document.querySelectorAll("video")].some((v) => !v.paused && !v.ended)) void playingFn().catch(() => {});
    };
    // Media events do not bubble
    document.addEventListener("playing", sign, true);
    const timer = setInterval(sign, 30_000);
    return () => {
      document.removeEventListener("playing", sign, true);
      clearInterval(timer);
    };
  }, []);
  // The button that led to the original is gone, the focus goes on to the player
  useEffect(() => {
    if (original) direct.current?.focus();
  }, [original]);
  const alert = useRef<HTMLParagraphElement>(null);
  // And from the player that had it to the message in its place
  useEffect(() => {
    if (failed && document.activeElement === document.body) alert.current?.focus();
  }, [failed]);
  const converted = !original && plan.data?.convert && !playsItself(plan.data.codec, file.path) ? plan.data : undefined;
  const silent = plan.data && !plan.data.convert ? plan.data.silent : undefined;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-label={file.label}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto w-[min(960px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="m-0 truncate text-base font-semibold text-strong">{file.label}</h2>
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
              <span className="break-all">{file.path}</span>
              {file.quality && <span>· {file.quality}</span>}
              <span>· {formatBytes(file.size)}</span>
            </div>
          </div>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        {plan.isPending ? (
          <p className="m-0 py-8 text-center text-sm text-muted">{m.common_loading()}</p>
        ) : converted ? (
          <ConvertedPlayer
            key={file.id}
            fileId={file.id}
            duration={converted.duration}
            codec={converted.codec}
            subtitle={subtitle}
            onOriginal={() => setOriginal(true)}
            clip={clip}
          />
        ) : failed ? (
          <p ref={alert} role="alert" tabIndex={-1} className="m-0 rounded-lg bg-panel-2 px-4 py-6 text-center text-sm text-accent">
            {m.library_playUnsupported()}
          </p>
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: local user media preview without sidecar WebVTT tracks
          <video
            key={file.id}
            ref={direct}
            controls
            autoPlay
            playsInline
            preload="metadata"
            src={`/api/library/files/${file.id}/stream`}
            onLoadedMetadata={(e) => {
              if (clip) e.currentTarget.currentTime = clip.from;
            }}
            onTimeUpdate={(e) => {
              if (!clip || stopped.current || e.currentTarget.currentTime < clip.until) return;
              stopped.current = true;
              e.currentTarget.pause();
            }}
            onError={() => setFailed(true)}
            className="max-h-[70vh] w-full rounded-lg bg-black"
          >
            {subtitle && <SubtitleLine subtitle={subtitle} from={0} />}
          </video>
        )}
        {!plan.isPending && !converted && !failed && (
          <p className="m-0 text-xs text-muted">
            {silent
              ? m.library_playNoConvert({ codec: silent.toUpperCase() })
              : original && plan.data?.convert
                ? m.library_playOriginalHint({ codec: plan.data.codec.toUpperCase() })
                : m.library_playHint()}
          </p>
        )}
        {onExternal && !plan.isPending && (
          <Button size="sm" variant={failed ? "accent" : "ghost"} className="self-start" onClick={onExternal}>
            {m.player_title()}
          </Button>
        )}
      </div>
    </dialog>
  );
}

export function ArtworkPickerDialog({
  titleId,
  currentPoster,
  currentBackdrop,
  onSaved,
  onClose,
}: {
  titleId: number;
  currentPoster: string | null;
  currentBackdrop?: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const [tab, setTab] = useState<"posters" | "backdrops">("posters");

  const images = useQuery({
    queryKey: ["library", "title", titleId, "images"],
    queryFn: () => listTitleImagesFn({ data: { titleId } }),
  });

  const save = useMutation({
    mutationFn: (patch: { poster?: string | null; backdrop?: string | null }) => setTitleArtworkFn({ data: { titleId, ...patch } }),
    onSuccess: () => {
      onSaved();
      dialog.current?.close();
    },
  });

  const items = tab === "posters" ? (images.data?.posters ?? []) : (images.data?.backdrops ?? []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-label={m.library_changeArtwork()}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto w-[min(860px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex max-h-[82vh] flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="m-0 text-base font-semibold text-strong">{m.library_changeArtwork()}</h2>
            <div role="group" aria-label={m.library_changeArtwork()} className={segmentGroupClass()}>
              <button
                type="button"
                aria-pressed={tab === "posters"}
                onClick={() => setTab("posters")}
                className={segmentClass(tab === "posters")}
              >
                {m.library_artworkPosters()}
                {images.data?.posters.length ? (
                  <span className="ml-1.5 font-mono text-[11px] opacity-75">{images.data.posters.length}</span>
                ) : null}
              </button>
              <button
                type="button"
                aria-pressed={tab === "backdrops"}
                onClick={() => setTab("backdrops")}
                className={segmentClass(tab === "backdrops")}
              >
                {m.library_artworkBackdrops()}
                {images.data?.backdrops.length ? (
                  <span className="ml-1.5 font-mono text-[11px] opacity-75">{images.data.backdrops.length}</span>
                ) : null}
              </button>
            </div>
          </div>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>

        <ErrorNote error={images.error ?? save.error} />

        <div className="overflow-y-auto pr-1">
          {images.isLoading ? (
            <p className="m-0 py-8 text-center text-sm text-muted">{m.common_loading()}</p>
          ) : items.length === 0 ? (
            <p className="m-0 py-8 text-center text-sm text-muted">{m.library_artworkEmpty()}</p>
          ) : tab === "posters" ? (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
              {items.map((img) => {
                const active = currentPoster === img.url;
                return (
                  <button
                    key={img.url}
                    type="button"
                    disabled={save.isPending}
                    onClick={() => save.mutate({ poster: img.url })}
                    className={cx(
                      "group relative cursor-pointer overflow-hidden rounded-lg border bg-panel-2 p-0 text-left transition hover:-translate-y-0.5",
                      active ? "border-accent ring-2 ring-accent/50" : "border-line-2 hover:border-line-hover",
                    )}
                  >
                    <img src={img.preview} alt="" loading="lazy" className="aspect-[2/3] w-full object-cover" />
                    <div className="flex items-center justify-between px-2 py-1 font-mono text-[10px] text-muted">
                      <span>{img.language ? img.language.toUpperCase() : "—"}</span>
                      <span>
                        {img.width}×{img.height}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {items.map((img) => {
                const active = currentBackdrop === img.url;
                return (
                  <button
                    key={img.url}
                    type="button"
                    disabled={save.isPending}
                    onClick={() => save.mutate({ backdrop: img.url })}
                    className={cx(
                      "group relative cursor-pointer overflow-hidden rounded-lg border bg-panel-2 p-0 text-left transition hover:-translate-y-0.5",
                      active ? "border-accent ring-2 ring-accent/50" : "border-line-2 hover:border-line-hover",
                    )}
                  >
                    <img src={img.preview} alt="" loading="lazy" className="aspect-video w-full object-cover" />
                    <div className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[11px] text-muted">
                      <span>{img.language ? img.language.toUpperCase() : "—"}</span>
                      <span>
                        {img.width}×{img.height}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}

export function ReassignTitleDialog({
  titleId,
  initialQuery,
  currentExternalId,
  onReassigned,
  onClose,
}: {
  titleId: number;
  initialQuery: string;
  currentExternalId: string;
  onReassigned: (newTitleId: number) => void;
  onClose: () => void;
}) {
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const [query, setQuery] = useState(initialQuery);

  const search = useMutation({
    mutationFn: (q: string) => searchReassignTitleFn({ data: { titleId, query: q } }),
  });

  const apply = useMutation({
    mutationFn: (externalId: string) => reassignTitleFn({ data: { titleId, externalId } }),
    onSuccess: ({ titleId: nextId }) => {
      onReassigned(nextId);
      dialog.current?.close();
    },
  });

  const ranInitial = useRef(false);
  const runSearch = search.mutate;
  useEffect(() => {
    if (ranInitial.current) return;
    ranInitial.current = true;
    const trimmed = initialQuery.trim();
    if (trimmed) runSearch(trimmed);
  }, [initialQuery, runSearch]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-label={m.library_reassignTitle()}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto w-[min(640px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex max-h-[82vh] flex-col gap-3 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-base font-semibold text-strong">{m.library_reassignTitle()}</h2>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        <p className="m-0 text-xs text-muted">{m.library_reassignHint()}</p>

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
            placeholder={m.library_reassignSearch()}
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
                const isCurrent = item.id === currentExternalId;
                return (
                  <li key={item.id} className="flex items-center gap-3 py-2.5">
                    {item.poster ? (
                      <img src={item.poster} alt="" className="h-14 w-9.5 flex-shrink-0 rounded object-cover" />
                    ) : (
                      <div className="poster-tile flex h-14 w-9.5 flex-shrink-0 items-center justify-center rounded font-mono text-xs font-bold">
                        {item.title.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="flex min-w-0 flex-grow flex-col">
                      <span className="truncate text-sm font-medium text-strong">{item.title}</span>
                      <span className="truncate text-xs text-muted">
                        {[item.year, item.originalTitle, `#${item.id}`].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant={isCurrent ? "ghost" : "accent"}
                      disabled={isCurrent || apply.isPending}
                      onClick={() => apply.mutate(item.id)}
                    >
                      {isCurrent ? "✓" : m.library_reassignApply()}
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

export function ProbeTrackSummary({ state }: { state: { loading?: boolean; available?: boolean; info?: ProbeInfo; error?: string } }) {
  if (state.loading) {
    return <div className="rounded-lg bg-panel-2/60 px-3 py-2 text-xs text-muted">{m.library_tracksLoading()}</div>;
  }
  if (state.error) {
    return <div className="rounded-lg bg-panel-2/60 px-3 py-2 text-xs text-danger">{state.error}</div>;
  }
  if (state.available === false) {
    return <div className="rounded-lg bg-panel-2/60 px-3 py-2 text-xs text-muted">{m.library_tracksUnavailable()}</div>;
  }
  const info = state.info;
  if (!info) {
    return <div className="rounded-lg bg-panel-2/60 px-3 py-2 text-xs text-muted">{m.library_tracksEmpty()}</div>;
  }

  const videoParts = [info.resolution, info.videoCodec, ...videoDetails(info, localeOf())].filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-line-2/60 bg-panel-2/50 px-3 py-2 text-xs">
      {videoParts.length > 0 && (
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-muted">{m.library_tracksVideo()}:</span>
          <span className="font-mono text-strong">{videoParts.join(" · ")}</span>
        </div>
      )}
      {info.audio.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-muted">{m.library_tracksAudio()}:</span>
          {info.audio.map((a, idx) => {
            const label = [[a.language?.toUpperCase(), audioText(a, localeOf())].filter(Boolean).join(" "), ...trackNotes(a)].join(" · ");
            return (
              <span
                key={`${idx}-${label}`}
                className="max-w-full rounded bg-panel px-1.5 py-0.5 font-mono text-[11px] text-ink [overflow-wrap:anywhere]"
              >
                {label}
              </span>
            );
          })}
        </div>
      )}
      {info.subtitles && info.subtitles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-muted">{m.library_tracksSubs()}:</span>
          {info.subtitles.map((s, idx) => {
            const label = `${(s.language ?? "und").toUpperCase()}${s.forced ? " forced" : ""}`;
            return (
              <span key={`${idx}-${label}`} className="rounded bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted">
                {label}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
