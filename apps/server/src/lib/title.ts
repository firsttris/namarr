import { useEffect } from "react";

/** The browser tab says which page it holds. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · namarr`;
  }, [title]);
}
