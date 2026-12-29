/**
 * What "Clean up" keeps for the way to a title page and back: the ticks, and which film stood where on the screen.
 * Only in memory, and dropped as soon as the way leads anywhere else, so that no tick turns up unnoticed later.
 */
import type { AnyRouter } from "@tanstack/react-router";

export type Parked = {
  /** Versions of films, and seasons. */
  ticks: ReadonlyMap<number, string>;
  seasons: ReadonlyMap<string, string>;
  /** The series that were folded or unfolded. */
  toggled: ReadonlySet<number>;
  /** The film or series that was clicked. */
  film: number;
  top: number;
};

let parked: Parked | undefined;
let stop: (() => void) | undefined;

export function forget(): void {
  parked = undefined;
  stop?.();
  stop = undefined;
}

export const peek = () => parked;

export function park(next: Parked, router: AnyRouter): void {
  forget();
  parked = next;
  stop = router.subscribe("onBeforeNavigate", ({ toLocation }) => {
    const { pathname, search } = toLocation;
    const title = /\/library\/\d+$/.test(pathname);
    if (title || (pathname.endsWith("/library") && (search as { tab?: string }).tab === "cleanup")) return;
    forget();
  });
}
