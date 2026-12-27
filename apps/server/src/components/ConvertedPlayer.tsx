import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui";
import { playbackPositionFn } from "~/functions/playback.functions";
import * as m from "~/paraglide/messages";

/** 75 → "1:15", 3675 → "1:01:15". */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const min = Math.floor(s / 60) % 60;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(min)}:${two(s % 60)}` : `${min}:${two(s % 60)}`;
}

/** Keys on the time line, in seconds. */
const JUMPS: Record<string, number> = { ArrowLeft: -10, ArrowDown: -10, ArrowRight: 10, ArrowUp: 10, PageDown: -60, PageUp: 60 };
/** The time line rests this long before the stream starts anew: a drag or a held key is one seek. */
const SETTLE_MS = 400;

type Source = { start: number; position: number; n: number };

/**
 * The player for a file whose audio is converted live. Such a stream has no length and no byte ranges,
 * so it brings its own time line: a seek asks for a new stream from there, and the time shown is where
 * that stream began plus how long it has played. `onOriginal`: the way out when a browser refuses it.
 */
export function ConvertedPlayer({ fileId, duration, onOriginal }: { fileId: number; duration: number; onOriginal: () => void }) {
  const [viewer] = useState(() => Math.random().toString(36).slice(2, 12));
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [time, setTime] = useState(0);
  /** Where the time line is being moved to, until the stream starts there. */
  const [target, setTarget] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [error, setError] = useState<"busy" | "failed" | null>(null);
  /** Play or pause as the viewer wants it, across the restarts of the stream. */
  const wanted = useRef(true);
  const seeks = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(
    async (start: number, after?: number) => {
      const seek = ++seeks.current;
      setError(null);
      try {
        const found = await playbackPositionFn({ data: { fileId, start, after, viewer } });
        if (seek !== seeks.current) return;
        if (found.busy) setError("busy");
        else {
          setSource({ start: found.start, position: found.position, n: seek });
          setTime(found.position);
        }
      } catch {
        if (seek === seeks.current) setError("failed");
      }
      setTarget(null);
    },
    [fileId, viewer],
  );

  useEffect(() => {
    void load(0);
    return () => {
      clearTimeout(settle.current);
      seeks.current++;
    };
  }, [load]);

  // Removing the element alone does not end its request, and ffmpeg would go on: take the source away
  const attach = useCallback((element: HTMLVideoElement | null) => {
    video.current = element;
    return () => {
      queueMicrotask(() => {
        if (!element || element.isConnected) return;
        element.removeAttribute("src");
        element.load();
      });
    };
  }, []);

  const seekTo = (seconds: number) => {
    const to = Math.min(Math.max(0, seconds), Math.max(0, duration - 1));
    setTarget(to);
    clearTimeout(settle.current);
    // Forward, the keyframe must lie ahead of where the film is now
    settle.current = setTimeout(() => void load(to, to > time ? time : undefined), SETTLE_MS);
  };

  const toggle = () => {
    const element = video.current;
    if (!element) return;
    wanted.current = element.paused;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  };

  const shown = Math.min(target ?? time, duration);
  const position = m.library_playerPosition({ position: clock(shown), duration: clock(duration) });

  return (
    <div ref={box} className="flex flex-col gap-2 bg-panel [&:fullscreen]:justify-center [&:fullscreen]:p-3">
      {error ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-lg bg-panel-2 px-4 py-6 text-center text-sm text-accent">
          <p className="m-0">{error === "busy" ? m.library_playBusy() : m.library_playFailed()}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={() => void load(time)}>
              {m.library_playRetry()}
            </Button>
            <Button size="sm" onClick={onOriginal}>
              {m.library_playOriginal()}
            </Button>
          </div>
        </div>
      ) : (
        <video
          ref={attach}
          autoPlay={wanted.current}
          playsInline
          muted={muted}
          src={source ? `/api/library/files/${fileId}/stream?audio=aac&start=${source.start}&viewer=${viewer}&n=${source.n}` : undefined}
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onLoadedData={(e) => {
            e.currentTarget.volume = volume;
            setPlaying(!e.currentTarget.paused);
          }}
          onTimeUpdate={(e) => source && setTime(source.position + e.currentTarget.currentTime)}
          onError={() => source && setError("failed")}
          className="max-h-[70vh] min-h-40 w-full rounded-lg bg-black [:fullscreen>&]:max-h-none [:fullscreen>&]:min-h-0 [:fullscreen>&]:flex-1"
        />
      )}
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={Math.floor(duration)}
          step="any"
          value={shown}
          aria-label={m.library_playerSeek()}
          aria-valuetext={position}
          onChange={(e) => seekTo(Number(e.target.value))}
          onKeyDown={(e) => {
            const jump = JUMPS[e.key];
            const to = jump !== undefined ? shown + jump : e.key === "Home" ? 0 : e.key === "End" ? duration : undefined;
            if (to === undefined) return;
            e.preventDefault();
            seekTo(to);
          }}
          className="h-8 min-w-0 flex-grow cursor-pointer accent-accent-fill pointer-coarse:h-11"
        />
        <span className="font-mono text-xs whitespace-nowrap text-muted">
          {clock(shown)} / {clock(duration)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={toggle} disabled={!source || error !== null} className="min-w-24">
          {playing ? `❚❚ ${m.library_playerPause()}` : `▶ ${m.library_play()}`}
        </Button>
        <Button size="sm" variant={muted ? "marked" : "ghost"} aria-pressed={muted} onClick={() => setMuted(!muted)}>
          {m.library_playerMute()}
        </Button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          aria-label={m.library_playerVolume()}
          aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} %`}
          onChange={(e) => {
            const next = Number(e.target.value);
            setVolume(next);
            setMuted(false);
            if (video.current) video.current.volume = next;
          }}
          className="h-8 w-24 cursor-pointer accent-accent-fill pointer-coarse:h-11"
        />
        {typeof document !== "undefined" && document.fullscreenEnabled && (
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen())}
          >
            {m.library_playerFullscreen()}
          </Button>
        )}
      </div>
    </div>
  );
}
