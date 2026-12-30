/**
 * The head of a film or series: the backdrop over the whole width, on it the way back, the poster and what the title is.
 * The page's own colour lies over the picture to the left and below the text, so that it reads on any artwork.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cx, tileStyle } from "~/components/ui";
import * as m from "~/paraglide/messages";

export function TitleHead(props: {
  title: string;
  tagline?: string;
  poster: string | null;
  backdrop?: string;
  /** The way back. */
  back: ReactNode;
  /** Year, certification and so on. */
  facts: ReactNode;
  ratings: ReactNode;
  /** Between the ratings and the description. */
  progress?: ReactNode;
  overview?: string;
  /** The buttons, and what they have to say. */
  children: ReactNode;
}) {
  const { title, backdrop } = props;
  return (
    <header
      style={backdrop ? undefined : tileStyle(title)}
      className={cx(
        "relative isolate -mx-4 -mt-5 flex flex-col justify-end overflow-hidden sm:-mx-6 lg:-mx-10 lg:-mt-7",
        // Without a picture only as high as what is in it, in the colour of its poster tile
        backdrop
          ? "sm:min-h-[680px]"
          : "bg-[linear-gradient(135deg,color-mix(in_srgb,light-dark(var(--tile-light),var(--tile-dark))_70%,transparent),transparent_75%)]",
      )}
    >
      {backdrop && (
        <>
          <img
            src={backdrop}
            alt=""
            className="absolute inset-x-0 top-0 -z-20 h-full w-full object-cover object-[60%_30%] max-sm:h-[340px] max-sm:object-[74%_40%]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,color-mix(in_srgb,var(--color-bg)_80%,transparent),color-mix(in_srgb,var(--color-bg)_50%,transparent)_34%,transparent_66%)] max-sm:h-[341px] max-sm:bg-[linear-gradient(to_bottom,transparent_90px,color-mix(in_srgb,var(--color-bg)_80%,transparent)_250px,var(--color-bg))]"
          />
        </>
      )}
      {/* Above the text block, whose padding reaches up to here */}
      <div className="absolute top-3.5 left-4 z-10 sm:top-4.5 sm:left-6 lg:left-11">{props.back}</div>
      <div className={cx("relative px-4 pb-6 sm:px-6 sm:pb-9 lg:px-11", backdrop ? "pt-[210px] sm:pt-24" : "pt-[72px] sm:pt-20")}>
        {backdrop && (
          // Fades in above the text, and lets a little more through where no text reaches, to the right
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-bg/88 max-sm:hidden [mask-composite:intersect] [mask-image:linear-gradient(to_bottom,transparent,#000_96px),linear-gradient(to_right,#000_85%,rgb(0_0_0/0.72))]"
          />
        )}
        <div
          className={cx(
            "grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-9",
            backdrop ? "items-end" : "items-start",
          )}
        >
          {props.poster ? (
            <img
              src={props.poster.replace("/t/p/w185/", "/t/p/w500/")}
              alt=""
              className="aspect-[2/3] w-28 rounded-xl border border-line-2 object-cover shadow-2xl sm:w-full"
            />
          ) : (
            <div
              aria-hidden="true"
              style={tileStyle(title)}
              className="poster-tile flex aspect-[2/3] w-28 items-center justify-center rounded-xl font-mono text-3xl font-bold shadow-2xl sm:w-full sm:text-5xl"
            >
              {title.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="flex min-w-0 flex-col">
            <h1 className="m-0 text-[34px] leading-[1.08] font-semibold tracking-[-0.025em] break-words hyphens-auto text-strong lg:text-[54px] lg:leading-[1.05]">
              {title}
            </h1>
            {props.tagline && <p className="m-0 mt-2 text-[15px] text-ink sm:text-[17px]">{props.tagline}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink sm:gap-x-4 sm:text-[15px]">
              {props.facts}
            </div>
            <div className="mt-5 empty:hidden">{props.ratings}</div>
            {props.progress}
            {props.overview && <Description key={props.overview} text={props.overview} />}
            <div className="mt-5 flex min-w-0 flex-col gap-3">{props.children}</div>
          </div>
        </div>
      </div>
    </header>
  );
}

/** Two lines of it, and the rest on request. */
function Description({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = paragraph.current;
    if (!el) return;
    const measure = () => setLong((was) => (el.classList.contains("line-clamp-3") ? el.scrollHeight > el.clientHeight + 1 : was));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="mt-3.5 flex max-w-[68ch] flex-wrap items-end gap-x-2">
      <p ref={paragraph} className={cx("m-0 min-w-0 text-[15px] leading-relaxed text-ink", !all && "line-clamp-3 sm:line-clamp-3")}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-sm font-medium text-accent hover:underline pointer-coarse:min-h-11"
        >
          {all ? m.library_readLess() : m.library_readMore()}
        </button>
      )}
    </div>
  );
}
