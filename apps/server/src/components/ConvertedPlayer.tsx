import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui";
import { playbackPositionFn } from "~/functions/playback.functions";
import { pct } from "~/lib/format";
import * as m from "~/paraglide/messages";

/** 75 → "1:15", 3675 → "1:01:15". */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const min = Math.floor(s / 60) % 60;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(min)}:${two(s % 60)}` : `${min}:${two(s % 60)}`;
}

export type Clip = { from: number; until: number };

/** Keys on the time line, in seconds. */
const JUMPS: Record<string, number> = { ArrowLeft: -10, ArrowDown: -10, ArrowRight: 10, ArrowUp: 10, PageDown: -60, PageUp: 60 };
/** The time line rests this long before the stream starts anew: a drag or a held key is one seek. */
const SETTLE_MS = 400;

type Source = { start: number; position: number; n: number };

/** `picture`: the stream plays, but the browser has no decoder for its picture. */
type Problem = "busy" | "failed" | "picture";

/** A subtitle file shown in the preview, with times counted from `from` seconds. */
export type PreviewSubtitle = { src: (from: number) => string; label: string };

export function SubtitleLine({ subtitle, from }: { subtitle: PreviewSubtitle; from: number }) {
  const src = subtitle.src(from);
  return (
    <track
      key={src}
      kind="subtitles"
      label={subtitle.label}
      src={src}
      default
      ref={(track) => {
        if (track) track.track.mode = "showing";
      }}
    />
  );
}

/** How far a range is filled, for `.range` in styles.css. */
const filled = (share: number) => ({ "--filled": `${share * 100}%` }) as CSSProperties;

/**
 * The player for a file whose audio is converted live. Such a stream has no length and no byte ranges,
 * so it brings its own time line: a seek asks for a new stream from there, and the time shown is where
 * that stream began plus how long it has played. `onOriginal`: the way out when a browser refuses it.
 */
export function ConvertedPlayer({
  fileId,
  duration,
  codec,
  onOriginal,
  clip,
  subtitle,
}: {
  /** Only this stretch of the film: from there, and paused at its end. */
  clip?: Clip;
  subtitle?: PreviewSubtitle;
  fileId: number;
  duration: number;
  codec: string;
  onOriginal: () => void;
}) {
  const [viewer] = useState(() => Math.random().toString(36).slice(2, 12));
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const line = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [time, setTime] = useState(0);
  /** Where the time line is being moved to, until the stream starts there. */
  const [target, setTarget] = useState<number | null>(null);
  /** Play or pause as the viewer wants it, also while a stream loads and across its restarts. */
  const [wanted, setWanted] = useState(true);
  const [loading, setLoading] = useState(true);
  const [ended, setEnded] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** Width to height of the picture: keeps the dialog's size while the next stream loads. */
  const [ratio, setRatio] = useState(16 / 9);
  const [fullscreen, setFullscreen] = useState(false);
  const stopped = useRef(false);
  const seeks = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Without a source: trying again must not ask for the stream that failed. */
  const fail = useCallback((what: Problem) => {
    setProblem(what);
    setSource(null);
    setLoading(false);
    setTarget(null);
  }, []);

  const load = useCallback(
    async (start: number, after?: number) => {
      const seek = ++seeks.current;
      setProblem(null);
      setEnded(false);
      setLoading(true);
      try {
        const found = await playbackPositionFn({ data: { fileId, start, after, viewer } });
        if (seek !== seeks.current) return;
        if (found.busy) return fail("busy");
        // The stream before may have ended or failed meanwhile
        setEnded(false);
        setProblem(null);
        setSource({ start: found.start, position: found.position, n: seek });
        setTime(found.position);
        setTarget(null);
      } catch {
        if (seek === seeks.current) fail("failed");
      }
    },
    [fileId, viewer, fail],
  );

  useEffect(() => {
    void load(clip?.from ?? 0);
    return () => {
      clearTimeout(settle.current);
      seeks.current++;
    };
  }, [load, clip?.from]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  // The buttons leave with the picture: a focus one of them had goes on to the message
  useEffect(() => {
    if (problem && document.activeElement === document.body) alert.current?.focus();
  }, [problem]);

  // Removing the element alone does not end its request, and ffmpeg would go on: take the source away
  const attach = useCallback((element: HTMLVideoElement | null) => {
    video.current = element;
    return () => {
      video.current = null;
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
    // An answer still on its way to an earlier jump is out of date
    seeks.current++;
    // Forward, the keyframe must lie ahead of where the film is now
    settle.current = setTimeout(() => void load(to, to > time ? time : undefined), SETTLE_MS);
  };

  const play = (element: HTMLVideoElement) =>
    element.play().catch((err: DOMException) => {
      // The browser wants a click first; an aborted start only means that the next stream is coming
      if (err.name === "NotAllowedError") setWanted(false);
    });

  const playing = wanted && !ended;
  const toggle = () => {
    setWanted(!playing);
    if (ended) void load(0);
    else if (playing) video.current?.pause();
    else if (video.current && source) void play(video.current);
  };

  const shown = Math.min(target ?? time, duration);
  const position = m.library_playerPosition({ position: clock(shown), duration: clock(duration) });
  const loudness = muted ? 0 : volume;

  return (
    <>
      <div ref={box} className="flex flex-col gap-2 bg-panel fullscreen:justify-center fullscreen:p-3">
        {problem ? (
          <div
            ref={alert}
            role="alert"
            tabIndex={-1}
            className="grid grid-cols-1 rounded-lg bg-panel-2 text-center text-sm text-accent *:col-start-1 *:row-start-1"
          >
            {/* As high as the picture was, or higher if the message needs it */}
            <div style={{ aspectRatio: ratio }} className="max-h-[min(70vh,calc(100dvh-16rem))] w-full" />
            <div className="flex flex-col items-center justify-center gap-3 px-4 py-6">
              <p className="m-0">
                {problem === "busy" ? m.library_playBusy() : problem === "picture" ? m.library_playNoPicture() : m.library_playFailed()}
              </p>
              {problem !== "picture" && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      line.current?.focus();
                      void load(time);
                    }}
                  >
                    {m.library_playRetry()}
                  </Button>
                  <Button size="sm" onClick={onOriginal}>
                    {m.library_playOriginal()}
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="relative flex min-h-0 in-fullscreen:flex-1">
            <video
              ref={attach}
              autoPlay={wanted}
              playsInline
              preload="auto"
              muted={muted}
              src={
                source ? `/api/library/files/${fileId}/stream?audio=aac&start=${source.start}&viewer=${viewer}&n=${source.n}` : undefined
              }
              onClick={toggle}
              onPlay={() => setWanted(true)}
              // Paused from outside, e.g. by a media key; the end of the film pauses too
              onPause={(e) => !e.currentTarget.ended && setWanted(false)}
              onEnded={() => setEnded(true)}
              onWaiting={() => setLoading(true)}
              onPlaying={() => setLoading(false)}
              onCanPlay={() => setLoading(false)}
              // A browser that loads nothing before play is not loading
              onSuspend={() => setLoading(false)}
              onLoadedData={(e) => {
                const element = e.currentTarget;
                // The sound alone plays without an error
                if (!element.videoWidth) return fail("picture");
                setRatio(element.videoWidth / element.videoHeight);
                element.volume = volume;
                setLoading(false);
                if (wanted && element.paused) void play(element);
              }}
              onTimeUpdate={(e) => {
                if (!source || !e.currentTarget.isConnected) return;
                const at = source.position + e.currentTarget.currentTime;
                setTime(at);
                // Once: playing on from there is up to the viewer
                if (clip && !stopped.current && at >= clip.until) {
                  stopped.current = true;
                  e.currentTarget.pause();
                  setWanted(false);
                }
              }}
              onError={() => source && fail("failed")}
              style={{ aspectRatio: ratio }}
              className="max-h-[min(70vh,calc(100dvh-16rem))] min-h-32 w-full rounded-lg bg-black in-fullscreen:max-h-none"
            >
              {/* The stream begins at `position`: the lines count from there */}
              {subtitle && source && <SubtitleLine subtitle={subtitle} from={source.position} />}
            </video>
            <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm">
              {loading && <span className="rounded-lg bg-panel px-3 py-1.5 text-ink">{m.common_loading()}</span>}
            </div>
          </div>
        )}
        {problem !== "picture" && (
          <div className="flex items-center gap-3">
            <input
              ref={line}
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
              style={filled(shown / duration)}
              className="range h-8 min-w-0 flex-grow pointer-coarse:h-11"
            />
            <span className="font-mono text-xs whitespace-nowrap text-muted">
              {clock(shown)} / {clock(duration)}
            </span>
          </div>
        )}
        {!problem && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={toggle} className="min-w-24">
              {playing ? `❚❚ ${m.library_playerPause()}` : `▶ ${m.library_play()}`}
            </Button>
            <div className="flex min-w-30 flex-1 items-center gap-2">
              <Button size="sm" variant={muted ? "marked" : "ghost"} aria-pressed={muted} onClick={() => setMuted(!muted)}>
                {m.library_playerMute()}
              </Button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={loudness}
                aria-label={m.library_playerVolume()}
                aria-valuetext={pct(loudness)}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolume(next);
                  setMuted(false);
                  if (video.current) video.current.volume = next;
                }}
                style={filled(loudness)}
                className="range h-8 w-24 min-w-0 pointer-coarse:h-11"
              />
            </div>
            {typeof document !== "undefined" && document.fullscreenEnabled && (
              <Button
                size="sm"
                variant={fullscreen ? "marked" : "ghost"}
                aria-pressed={fullscreen}
                onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen())}
              >
                {m.library_playerFullscreen()}
              </Button>
            )}
          </div>
        )}
      </div>
      {!problem && <p className="m-0 text-xs text-muted">{m.library_playConverting({ codec: codec.toUpperCase() })}</p>}
    </>
  );
}
