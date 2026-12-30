/** A button that opens a menu of actions, as WAI-ARIA describes it. */
import { useEffect, useId, useRef, useState } from "react";

export type MenuItem = { label: string; onSelect: () => void; disabled?: boolean };
/** `"line"`: between two groups. False and the like are left out, so that items can be listed with their conditions. */
export type MenuEntry = MenuItem | "line" | false | null | undefined;

/** Room for the navigation at the bottom of a phone. */
const PHONE_BAR = 72;
const EDGE = 8;

export function Menu(props: { label: string; ariaLabel?: string; items: MenuEntry[]; className: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const start = useRef<"first" | "last">("first");
  const [open, setOpen] = useState(false);
  // No line at either end, and never two in a row
  const entries = props.items
    .filter((x): x is MenuItem | "line" => Boolean(x))
    .filter((x, i, all) => x !== "line" || (i > 0 && all[i - 1] !== "line" && i < all.length - 1));

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
  const focusAt = (i: number) => {
    const all = items();
    all[(i + all.length) % all.length]?.focus();
  };

  /** Below the button, else above it, else as low as it goes; never over an edge, and scrolling only if nothing fits. */
  const place = (event?: Event) => {
    const box = menu.current;
    const from = button.current?.getBoundingClientRect();
    // Its own scrolling moves nothing, and placing it anew would scroll back to the top
    if (!box || !from || event?.target === box) return;
    box.style.maxHeight = "";
    const width = box.offsetWidth;
    const height = box.scrollHeight + 2;
    const { clientWidth, clientHeight } = document.documentElement;
    const phone = window.matchMedia("(width < 40rem), ((height < 31rem) and (width < 64rem))").matches;
    const bottom = clientHeight - (phone ? PHONE_BAR : 0) - EDGE;
    const top =
      height <= bottom - from.bottom - EDGE
        ? from.bottom + EDGE
        : height <= from.top - 2 * EDGE
          ? from.top - EDGE - height
          : Math.max(EDGE, bottom - height);
    const left = from.left + width > clientWidth - EDGE ? from.right - width : from.left;
    box.style.left = `${Math.max(EDGE, Math.min(left, clientWidth - width - EDGE))}px`;
    box.style.top = `${top}px`;
    box.style.maxHeight = `${bottom - top}px`;
  };

  // The menu stays with its button while the page moves under it
  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` reads the refs only
  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  const close = () => {
    button.current?.focus();
    menu.current?.hidePopover();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-label={props.ariaLabel}
        className={props.className}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          start.current = e.key === "ArrowDown" ? "first" : "last";
          if (open) focusAt(start.current === "first" ? 0 : -1);
          else menu.current?.showPopover();
        }}
      >
        {props.label} <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={props.ariaLabel ?? props.label}
        onToggle={(e) => {
          const opened = e.newState === "open";
          setOpen(opened);
          if (!opened) return;
          place();
          focusAt(start.current === "first" ? 0 : -1);
          start.current = "first";
        }}
        onKeyDown={(e) => {
          const at = items().indexOf(document.activeElement as HTMLElement);
          const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? -1 : null;
          if (to !== null) {
            e.preventDefault();
            focusAt(to);
          } else if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
          // From the button on, as if the menu had not been there
          else if (e.key === "Tab") close();
        }}
        className="fixed inset-auto m-0 w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-btn-line bg-panel p-1.5 text-left text-ink shadow-2xl"
      >
        {entries.map((item, i) =>
          item === "line" ? (
            <hr key={`line ${i}`} className="mx-1 my-1.5 border-0 border-t border-line" />
          ) : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              // Not `disabled`: the arrows would skip it, and nobody would learn that it is there
              aria-disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                // First back to the button, so that a dialog or a panel gives the focus back to it
                close();
                item.onSelect();
              }}
              className="flex min-h-10 w-full cursor-pointer items-center rounded-lg border-0 bg-transparent px-3 py-1.5 text-left text-sm text-ink hover:bg-hover hover:text-strong focus:bg-hover focus:text-strong aria-disabled:opacity-60 pointer-coarse:min-h-11"
            >
              {item.label}
            </button>
          ),
        )}
      </div>
    </>
  );
}
