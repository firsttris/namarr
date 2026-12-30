/** The soft colours behind the top of the page, from the picture of one title. It takes no room and no clicks. */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export function LibraryGlow({ src }: { src: string | undefined }) {
  // The one before stays underneath while the next fades in
  const [pictures, setPictures] = useState<string[]>([]);
  useEffect(() => {
    if (!src) return;
    let wanted = true;
    const image = new Image();
    image.onload = () => {
      if (wanted) setPictures((shown) => (shown.at(-1) === src ? shown : [...shown.filter((s) => s !== src).slice(-1), src]));
    };
    image.src = src;
    return () => {
      wanted = false;
    };
  }, [src]);
  // In the page's main area, behind the head as well (styles.css)
  const main = typeof document === "undefined" ? null : document.getElementById("main");
  if (!main || !pictures.length) return null;
  return createPortal(
    <div aria-hidden="true" className="library-glow">
      {pictures.map((picture) => (
        <div key={picture} className="library-glow-picture" style={{ backgroundImage: `url(${JSON.stringify(picture)})` }} />
      ))}
      <div className="library-glow-veil" />
    </div>,
    main,
  );
}
