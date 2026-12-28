import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { cx, segmentClass, segmentGroupClass } from "~/components/ui";
import * as m from "~/paraglide/messages";

/**
 * Two still pictures of the same frame over each other, with a divider to drag or a switch between them, and a zoom
 * into a detail. Still pictures, because browsers do not play every format.
 */

const ZOOMS = [1, 2, 4] as const;
/** One press of an arrow key moves this share of what is hidden. */
const STEP = 0.08;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

const chip = "pointer-events-none absolute top-2 rounded-md bg-black/70 px-2 py-1 text-xs font-medium text-white";

function Segments<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className={cx(segmentGroupClass("sm"), "m-0 min-w-0 self-center")}>
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          className={cx(segmentClass(o.value === value, "sm"), "px-3")}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

export function SampleCompare({ old, next, label }: { old: string; next: string; label: string }) {
  const [mode, setMode] = useState<"slider" | "switch">("slider");
  const [split, setSplit] = useState(50);
  const [showNew, setShowNew] = useState(true);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1);
  const [at, setAt] = useState({ x: 0.5, y: 0.5 });
  const [ratio, setRatio] = useState(16 / 9);

  /** `dx`, `dy`: how far the picture is pulled, in widths and heights of the view. */
  const pull = (dx: number, dy: number) => {
    if (zoom > 1) setAt((p) => ({ x: clamp(p.x - dx / (zoom - 1)), y: clamp(p.y - dy / (zoom - 1)) }));
  };
  /** Where a finger came down: it may be about to scroll the page. */
  const touched = useRef({ x: 0, y: 0 });
  /** Pressed or dragged on the picture: the whole picture moves the divider, a zoomed one itself. */
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (zoom > 1) return pull(e.movementX / box.width, e.movementY / box.height);
    // A finger moves the divider only once it clearly goes sideways
    const sideways = Math.abs(e.clientX - touched.current.x) > Math.abs(e.clientY - touched.current.y);
    if (mode === "slider" && (e.pointerType !== "touch" || sideways)) setSplit(Math.round(clamp((e.clientX - box.left) / box.width) * 100));
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const arrow = arrows[e.key];
    if (!arrow || zoom === 1) return;
    e.preventDefault();
    setAt((p) => ({ x: clamp(p.x + arrow[0] * STEP), y: clamp(p.y + arrow[1] * STEP) }));
  };

  const picture = (src: string, alt: string, onLoad?: (ratio: number) => void) => (
    <img
      src={src}
      alt={alt}
      draggable={false}
      onLoad={(e) => onLoad?.(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
      className="absolute max-w-none select-none"
      style={{
        width: `${zoom * 100}%`,
        height: `${zoom * 100}%`,
        left: `${-at.x * (zoom - 1) * 100}%`,
        top: `${-at.y * (zoom - 1) * 100}%`,
      }}
    />
  );
  const share = mode === "slider" ? split : showNew ? 0 : 100;

  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-label={`${label}. ${m.sample_viewer()}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable to move the zoomed picture with the keys
        tabIndex={0}
        onKeyDown={keys}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          touched.current = { x: e.clientX, y: e.clientY };
          if (zoom === 1 && e.pointerType !== "touch") drag(e);
        }}
        onPointerMove={drag}
        data-testid="sample-view"
        className={cx(
          "relative w-full overflow-hidden rounded-lg bg-black",
          zoom > 1 ? "cursor-grab touch-none" : mode === "slider" && "cursor-ew-resize touch-pan-y",
        )}
        style={{ aspectRatio: ratio, maxHeight: "60vh", maxWidth: `calc(60vh * ${ratio})`, marginInline: "auto" }}
      >
        {picture(old, m.sample_old(), setRatio)}
        {/* The new one from the divider to the right, so that the old one is on the left */}
        <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 0 0 ${share}%)` }}>
          {picture(next, m.sample_new())}
        </div>
        {mode === "slider" && (
          <div aria-hidden="true" className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white" style={{ left: `${split}%` }} />
        )}
        {(mode === "slider" || !showNew) && <span className={cx(chip, "left-2")}>{m.sample_old()}</span>}
        {(mode === "slider" || showNew) && <span className={cx(chip, "right-2")}>{m.sample_new()}</span>}
      </div>
      {mode === "slider" && (
        <input
          type="range"
          className="range h-8 w-full pointer-coarse:h-11"
          style={{ "--filled": `${split}%` } as React.CSSProperties}
          min={0}
          max={100}
          value={split}
          aria-label={m.sample_divider()}
          aria-valuetext={`${split} %`}
          onChange={(e) => setSplit(Number(e.target.value))}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Segments
          label={m.sample_mode()}
          value={mode}
          onChange={setMode}
          options={[
            { value: "slider", label: m.sample_slider() },
            { value: "switch", label: m.sample_switch() },
          ]}
        />
        {mode === "switch" && (
          <Segments
            label={m.sample_switch()}
            value={showNew ? "new" : "old"}
            onChange={(v) => setShowNew(v === "new")}
            options={[
              { value: "old", label: m.sample_old() },
              { value: "new", label: m.sample_new() },
            ]}
          />
        )}
        <Segments
          label={m.sample_zoom()}
          value={zoom}
          onChange={setZoom}
          options={ZOOMS.map((z) => ({ value: z, label: z === 1 ? m.sample_zoomFit() : `${z}×` }))}
        />
      </div>
    </div>
  );
}
