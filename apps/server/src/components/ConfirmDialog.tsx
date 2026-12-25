import { useBlocker } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import * as m from "~/paraglide/messages";
import { Button, inputClass } from "./ui";

export type ConfirmOptions = {
  title: string;
  /** What will happen, in a sentence or a short list. */
  body?: ReactNode;
  /** The confirming button names the action ("4 Dateien verschieben"), not "OK". */
  confirm: string;
  /** Asks for a text instead (a name): the dialog's field, prefilled with `initial`. */
  input?: { label: string; initial?: string };
};

type Pending = ConfirmOptions & { resolve: (value: string | null) => void };

/**
 * A themed confirmation on <dialog showModal> instead of the browser's confirm() and prompt():
 * focus stays inside, Escape cancels, and focus returns to the button that opened it.
 *
 * `ask(options)` resolves with null when cancelled, else with the typed text ("" without a field).
 */
export function useConfirm(): [(options: ConfirmOptions) => Promise<string | null>, ReactNode] {
  const [pending, setPending] = useState<Pending | null>(null);
  const ask = useCallback(
    (options: ConfirmOptions) =>
      new Promise<string | null>((resolve) => {
        setPending({ ...options, resolve });
      }),
    [],
  );
  const element = pending ? (
    <ConfirmDialog
      key={pending.title}
      options={pending}
      onDone={(value) => {
        pending.resolve(value);
        setPending(null);
      }}
    />
  ) : null;
  return [ask, element];
}

function ConfirmDialog({ options, onDone }: { options: ConfirmOptions; onDone: (value: string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const [value, setValue] = useState(options.input?.initial ?? "");
  const id = useId();
  const answered = useRef(false);

  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  const finish = (result: string | null) => {
    if (answered.current) return;
    answered.current = true;
    dialog.current?.close();
    onDone(result);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      aria-describedby={options.body ? `${id}-b` : undefined}
      onClose={() => finish(null)}
      className="m-auto w-[min(480px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <form
        className="flex flex-col gap-4 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (options.input && !value.trim()) return;
          finish(options.input ? value.trim() : "");
        }}
      >
        <h2 id={`${id}-h`} className="m-0 text-lg font-semibold">
          {options.title}
        </h2>
        {options.body && (
          <div id={`${id}-b`} className="text-sm text-muted">
            {options.body}
          </div>
        )}
        {options.input && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-in`} className="text-[13px] font-medium text-muted">
              {options.input.label}
            </label>
            <input id={`${id}-in`} autoFocus className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} required />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => finish(null)}>{m.common_cancel()}</Button>
          <Button type="submit" variant="accent" autoFocus={!options.input} disabled={Boolean(options.input) && !value.trim()}>
            {options.confirm}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** Whether the unsaved changes may go; `leaving`: the page too, not only what is open in it. */
export const askDiscard = async (ask: (options: ConfirmOptions) => Promise<string | null>, leaving = false): Promise<boolean> =>
  (await ask({
    title: m.unsaved_title(),
    body: leaving ? m.unsaved_body() : m.unsaved_replaceBody(),
    confirm: leaving ? m.unsaved_leave() : m.unsaved_discard(),
  })) !== null;

/**
 * Asks before leaving a page with unsaved changes: in the app through the dialog, when the tab
 * closes or reloads through the browser's own question. Moving within the page (tabs) is free, unless
 * `within`: there another address of the page shows something else in the same form.
 */
export function useLeaveGuard(dirty: boolean, ask: (options: ConfirmOptions) => Promise<string | null>, within = false) {
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      const leaving = current.pathname !== next.pathname;
      if (!dirty || (!leaving && !within)) return false;
      return !(await askDiscard(ask, leaving));
    },
    enableBeforeUnload: () => dirty,
  });
}
