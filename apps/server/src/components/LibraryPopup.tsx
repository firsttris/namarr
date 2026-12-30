/** The large card over the wall of posters: beside its tile, within the window, without moving anything. */
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { HoverStore } from "~/lib/library-hover";

/** How far it reaches over its tile, and how near it comes to the window's edge. */
const OVER = 10;
const EDGE = 8;

export function LibraryPopup({ anchor, store, children }: { anchor: HTMLElement; store: HoverStore; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = ref.current!;
    const place = () => {
      const tile = anchor.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = card;
      const window_ = { width: document.documentElement.clientWidth, height: window.innerHeight };
      const right = tile.left - OVER + width > window_.width - EDGE;
      const left = Math.max(EDGE, Math.min(right ? tile.right + OVER - width : tile.left - OVER, window_.width - EDGE - width));
      const top = Math.max(EDGE, Math.min(tile.top - OVER, window_.height - EDGE - height));
      card.style.left = `${left + window.scrollX}px`;
      card.style.top = `${top + window.scrollY}px`;
    };
    place();
    // The plot arrives after it: it grows and may have to move up
    const resized = new ResizeObserver(place);
    resized.observe(card);
    return () => resized.disconnect();
  }, [anchor]);
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: nothing to operate here, only the mouse over a link's picture
    <div
      ref={ref}
      data-popup=""
      // A press on it must not take the focus from the tile, which would close it before the click arrives
      onMouseDown={(e) => e.preventDefault()}
      onPointerEnter={store.stay}
      onPointerLeave={store.closeSoon}
      className="absolute z-50 max-h-[calc(100dvh-1rem)] w-[min(33.75rem,calc(100vw-1rem))] overflow-hidden rounded-[18px] border border-line-2 bg-panel shadow-[0_30px_80px_var(--color-shadow)]"
    >
      {children}
    </div>,
    document.body,
  );
}
