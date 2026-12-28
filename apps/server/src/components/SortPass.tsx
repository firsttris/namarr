/**
 * The pass: one film at a time, keep, can go or later, by button, arrow key or swipe. Every choice is saved at once, so
 * it can be left and taken up again.
 */
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { nameOf } from "~/components/LibraryGone";
import { SortNotes } from "~/components/SortNotes";
import { Button, cx, ErrorNote, Progress, tileStyle } from "~/components/ui";
import { getPlot } from "~/functions/sortout.functions";
import { useChoices } from "~/lib/sortout-choices";
import { sizeText, useReasonText } from "~/lib/sortout-text";
import * as m from "~/paraglide/messages";
import type { SortItem, SortOverview } from "~/server/sortout.server";

/** A swipe this far to the side chooses. */
const SWIPE_PX = 80;
/** A second click or tap this soon was meant for the film that just left. */
const AGAIN_MS = 300;

type Step = { key: string; previous: SortItem["choice"]; name: string };

export function SortPass({ data, films, onClose }: { data: SortOverview; films: SortItem[]; onClose: () => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { choose, undo, error } = useChoices();
  const reasonText = useReasonText();
  const [drag, setDrag] = useState(0);
  const start = useRef<{ x: number; y: number }>(undefined);
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.focus();
  }, []);

  // First what has no choice, in the order of the list; then what was put off, the longest ago first
  const deck = [...films.filter((i) => !i.choice), ...films.filter((i) => i.choice === "later").sort((a, b) => a.chosenAt! - b.chosenAt!)];
  // The film shown stays until it is decided or gone, however the list is sorted anew meanwhile
  const [held, setHeld] = useState<string>();
  const awaited = useRef<string>(undefined);
  const film = deck.find((i) => i.key === held) ?? deck[0];
  if (awaited.current && deck.some((i) => i.key === awaited.current)) awaited.current = undefined;
  if (!awaited.current && film && film.key !== held) setHeld(film.key);
  /** The choices of this pass, which can be taken back. */
  const [steps, setSteps] = useState<Step[]>([]);
  const [undone, setUndone] = useState("");
  const decidedAt = useRef(0);
  const done = films.filter((i) => i.choice === "keep" || i.choice === "go").length;
  const freed = data.items.filter((i) => i.choice === "go").reduce((n, i) => n + i.size, 0);
  const plot = useQuery({
    queryKey: ["plot", film?.titleId],
    queryFn: () => getPlot({ data: { titleId: film!.titleId } }),
    enabled: Boolean(film),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const decide = (choice: "keep" | "go" | "later") => {
    if (!film || Date.now() - decidedAt.current < AGAIN_MS) return;
    decidedAt.current = Date.now();
    setSteps([...steps, { key: film.key, previous: film.choice, name: nameOf(film) }]);
    setUndone("");
    setHeld(deck.find((i) => i.key !== film.key)?.key);
    choose.mutate({ key: film.key, choice, mark: film.mark });
  };
  const back = () => {
    const step = steps.at(-1);
    if (!step) return;
    setSteps(steps.slice(0, -1));
    setUndone(step.name);
    awaited.current = step.key;
    setHeld(step.key);
    undo.mutate(step);
  };
  // The buttons of a film are gone with the last one; the keys still have to arrive
  useEffect(() => {
    if (!film) dialog.current?.focus();
  }, [film]);
  const keys = (e: KeyboardEvent) => {
    // A held key would choose film after film unseen, on a button too
    if (e.repeat) {
      if (e.key === "Enter" || e.key === " ") e.preventDefault();
      return;
    }
    const action =
      e.key === "ArrowLeft"
        ? () => decide("go")
        : e.key === "ArrowRight"
          ? () => decide("keep")
          : e.key === "ArrowDown"
            ? () => decide("later")
            : e.key === "Backspace"
              ? back
              : undefined;
    if (!action || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    action();
  };
  const swipe = {
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      start.current = { x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: PointerEvent) => {
      if (start.current) setDrag(e.clientX - start.current.x);
    },
    onPointerUp: (e: PointerEvent) => {
      const from = start.current;
      start.current = undefined;
      setDrag(0);
      if (!from) return;
      const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
      if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > 1.5 * Math.abs(dy)) decide(dx < 0 ? "go" : "keep");
    },
    onPointerCancel: () => {
      start.current = undefined;
      setDrag(0);
    },
  };

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      onKeyDown={keys}
      className="m-auto max-h-[calc(100dvh-16px)] w-[min(640px,calc(100vw-16px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-row px-4 py-3 sm:px-5">
        <h2 id={`${id}-h`} className="m-0 flex-grow text-base font-semibold">
          {m.sort_passTitle()}
        </h2>
        <Button size="sm" onClick={() => dialog.current?.close()}>
          {m.sort_passStop()}
        </Button>
        <div className="flex w-full items-center gap-3 text-xs text-muted">
          <Progress value={films.length ? done / films.length : 0} label={m.sort_passTitle()} />
          <span role="status">{m.sort_progress({ done, total: films.length, size: sizeText(freed) })}</span>
        </div>
      </div>
      <div className="flex min-h-0 flex-col overflow-x-hidden overflow-y-auto">
        <ErrorNote error={error} />
        {film ? (
          <article
            key={film.key}
            {...swipe}
            style={{ transform: drag ? `translateX(${drag}px)` : undefined }}
            className="flex touch-pan-y flex-col gap-4 px-4 py-4 select-none motion-reduce:!transform-none sm:flex-row sm:px-5"
          >
            <div className="mx-auto aspect-[2/3] w-32 flex-shrink-0 overflow-hidden rounded-lg bg-panel-2 sm:mx-0 sm:w-44">
              {film.poster ? (
                <img
                  src={film.poster.replace("/t/p/w185/", "/t/p/w342/")}
                  alt=""
                  draggable={false}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div
                  style={tileStyle(film.title)}
                  aria-hidden="true"
                  className="poster-tile flex h-full w-full items-center justify-center p-2 text-center text-xs"
                >
                  <span className="line-clamp-6 [overflow-wrap:anywhere]">{film.title}</span>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2 text-sm">
              <h3 aria-live="polite" className="m-0 text-lg font-semibold text-strong [overflow-wrap:anywhere]">
                {nameOf(film)}
              </h3>
              <p className="m-0 text-[13px] text-muted">
                {[
                  film.genres.join(", "),
                  film.rating === undefined ? "" : reasonText.rating(film.rating, film.votes!),
                  reasonText.critics(film),
                  sizeText(film.size),
                  film.unsure || film.undated ? "" : reasonText.watch(film),
                  reasonText.plays(film),
                  film.addedUnknown ? m.sort_addedUnknown() : "",
                  film.part ? m.sort_part(film.part) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <span className="flex flex-col">
                <SortNotes item={film} />
              </span>
              <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={m.sort_reasons()}>
                {film.reasons.map((r) => (
                  <li key={r.kind} className="rounded-md bg-chip px-2 py-1 text-xs text-chip-ink">
                    {reasonText.one(r).join(" · ")}
                  </li>
                ))}
              </ul>
              <p className="m-0 text-[13px] leading-relaxed text-ink">{plot.data ?? (plot.isPending ? "" : m.sort_noPlot())}</p>
            </div>
          </article>
        ) : (
          <p className="m-0 px-5 py-6 text-sm text-muted">{m.sort_passDone()}</p>
        )}
      </div>
      <div className="flex flex-col gap-2 border-t border-row px-4 py-3 sm:px-5">
        <div className="grid grid-cols-3 gap-2">
          <Button size="lg" className={cx("px-2", "border-danger/50 text-danger")} disabled={!film} onClick={() => decide("go")}>
            {m.sort_go()}
          </Button>
          <Button size="lg" className="px-2" disabled={!film} onClick={() => decide("later")}>
            {m.sort_later()}
          </Button>
          <Button size="lg" variant="accent" className="px-2" disabled={!film} onClick={() => decide("keep")}>
            {m.gone_keep()}
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <Button size="sm" aria-disabled={!steps.length} className="aria-disabled:opacity-50" onClick={back}>
            {m.sort_undoStep()}
          </Button>
          <span role="status">{undone && m.sort_undone({ name: undone })}</span>
          <span className="pointer-coarse:hidden">{m.sort_passKeys()}</span>
          <span className="hidden pointer-coarse:inline">{m.sort_passSwipe()}</span>
        </div>
      </div>
    </dialog>
  );
}
