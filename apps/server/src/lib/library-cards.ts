/** The browser's side of `library-cards.server`: asked per tile on screen, sent in batches, kept for a while. */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { getAlbumCardsFn, getTitleCardsFn } from "~/functions/library-cards.functions";
import { batched } from "~/lib/batched";

const titleCard = batched((ids) => getTitleCardsFn({ data: { ids } }));
const albumCard = batched((ids) => getAlbumCardsFn({ data: { ids } }));

/** Under the overview's key: what reads the library again reads these again, too. */
function useCard<T>(kind: string, load: (id: number) => Promise<T | null>, id: number | undefined, wanted: boolean) {
  return useQuery({
    queryKey: ["library", "overview", "card", kind, id],
    queryFn: () => load(id!),
    enabled: wanted && id !== undefined,
    staleTime: 5 * 60_000,
  }).data;
}

export const useTitleCard = (id: number | undefined, wanted = true) => useCard("title", titleCard, id, wanted);
export const useAlbumCard = (id: number | undefined, wanted = true) => useCard("album", albumCard, id, wanted);

/** One observer for all tiles of a page. */
const watched = new WeakMap<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;
const observe = (element: Element, report: (visible: boolean) => void) => {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) watched.get(e.target)?.(e.isIntersecting);
    },
    {
      rootMargin: "300px",
    },
  );
  watched.set(element, report);
  observer.observe(element);
  return () => observer!.unobserve(element);
};

/** True once the element has stayed near the screen for a moment: what only flies past asks for nothing. */
export function useOnScreen(): [(element: Element | null) => void, boolean] {
  const [element, setElement] = useState<Element | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!element || seen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = observe(element, (visible) => {
      clearTimeout(timer);
      if (visible) timer = setTimeout(() => setSeen(true), 120);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [element, seen]);
  return [useCallback((next: Element | null) => setElement(next), []), seen];
}

/** Whether the window matches; false while the server draws. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    useCallback(
      (changed: () => void) => {
        const list = window.matchMedia(query);
        list.addEventListener("change", changed);
        return () => list.removeEventListener("change", changed);
      },
      [query],
    ),
    () => window.matchMedia(query).matches,
    () => false,
  );
}
