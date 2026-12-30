/**
 * Which tile of a view the mouse or the focus is on, and whose card is open. Held outside React's tree of the tiles:
 * thousands of them are not drawn again because the mouse moves. Tiles say who they are with `data-card`.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";

/** Before the card of a tile opens under the mouse. */
const OPEN_AFTER_MS = 300;
/** Time to get from the tile onto its card. */
const CLOSE_AFTER_MS = 120;

export type Hover = { over?: string; open?: { id: string; anchor: HTMLElement } };

function createHover(keep: boolean) {
  let state: Hover = {};
  const listeners = new Set<() => void>();
  const set = (next: Partial<Hover>) => {
    if (Object.entries(next).every(([key, value]) => state[key as keyof Hover] === value)) return;
    state = { ...state, ...next };
    for (const l of listeners) l();
  };
  let opening: { id: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  const forget = () => {
    clearTimeout(opening?.timer);
    opening = undefined;
  };
  const stay = () => {
    clearTimeout(closing);
    closing = undefined;
  };
  const close = () => {
    forget();
    stay();
    set({ open: undefined });
  };
  const closeSoon = () => {
    forget();
    if (state.open && closing === undefined) closing = setTimeout(close, CLOSE_AFTER_MS);
  };
  const card = (target: EventTarget) => (target as Element).closest<HTMLElement>("[data-card]");

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => state,
    close,
    stay,
    closeSoon,
    /** For the element around the tiles; `popups`: a card opens over them. */
    handlers: (popups: boolean) => ({
      // Movement, not "over": what scrolls under a resting mouse opens nothing
      onPointerMove(e: React.PointerEvent) {
        if (e.pointerType !== "mouse") return;
        const anchor = card(e.target);
        const id = anchor?.dataset.card;
        if (!anchor || id === undefined) return popups ? closeSoon() : undefined;
        set({ over: id });
        if (!popups) return;
        if (state.open?.id === id) {
          forget();
          return stay();
        }
        if (opening?.id === id) return;
        forget();
        opening = {
          id,
          timer: setTimeout(() => {
            opening = undefined;
            stay();
            set({ open: { id, anchor } });
          }, OPEN_AFTER_MS),
        };
      },
      onPointerLeave(e: React.PointerEvent) {
        if (e.pointerType !== "mouse") return;
        if (!keep) set({ over: undefined });
        closeSoon();
      },
      onPointerDown: forget,
      onFocus(e: React.FocusEvent) {
        const anchor = card(e.target);
        const id = anchor?.dataset.card;
        // Not the focus a tap or click leaves behind
        if (!anchor || id === undefined || !e.target.matches(":focus-visible")) return;
        set({ over: id });
        if (popups) {
          forget();
          stay();
          set({ open: { id, anchor } });
        }
      },
      onBlur(e: React.FocusEvent) {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        if (!keep) set({ over: undefined });
        close();
      },
    }),
  };
}

export type HoverStore = ReturnType<typeof createHover>;

/** `keep`: what the mouse was on stays chosen when it leaves, as for a preview beside a table. */
export function useHoverStore(keep = false): HoverStore {
  const store = useMemo(() => createHover(keep), [keep]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") store.close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      store.close();
    };
  }, [store]);
  return store;
}

export const useHover = <T>(store: HoverStore, pick: (state: Hover) => T): T =>
  useSyncExternalStore(
    store.subscribe,
    () => pick(store.snapshot()),
    () => pick({}),
  );
